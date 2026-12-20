// Browser-side AI proctoring.
//  - Face presence / multiple faces / head turn  -> face-api.js (TinyFaceDetector + 68 landmarks), runs fully on-device
//  - Camera covered                              -> frame luminance
//  - Sustained noise                             -> Web Audio RMS
//  - Tab switch, focus loss, fullscreen exit, copy/paste, devtools shortcuts -> DOM events
// No video or audio ever leaves the browser; only event records (type, time, severity) are sent to the server.

export const EVENT_DEFS = {
  no_face: { label: 'Face not visible', severity: 'med', weight: 8 },
  multiple_faces: { label: 'Multiple faces in frame', severity: 'high', weight: 20 },
  looking_away: { label: 'Looking away from screen', severity: 'low', weight: 4 },
  camera_covered: { label: 'Camera covered / too dark', severity: 'high', weight: 15 },
  noise: { label: 'Sustained loud noise', severity: 'low', weight: 4 },
  tab_switch: { label: 'Switched tab / minimised window', severity: 'high', weight: 15 },
  window_blur: { label: 'Window lost focus', severity: 'med', weight: 6 },
  fullscreen_exit: { label: 'Exited fullscreen', severity: 'high', weight: 10 },
  clipboard: { label: 'Copy / paste attempt', severity: 'low', weight: 5 },
  shortcut: { label: 'Blocked keyboard shortcut', severity: 'low', weight: 3 },
  face_ai_unavailable: { label: 'Face AI model unavailable', severity: 'low', weight: 0 },
};

/** Keeps the event list, rolling suspicion score and the queue that is synced to the server. */
export class EventLog {
  constructor() { this.events = []; this.queue = []; this.peak = 0; }
  add(type, detail = '', repeat = false) {
    const def = EVENT_DEFS[type];
    if (!def) return null;
    const evt = { type, detail, severity: repeat && def.severity === 'high' ? 'med' : def.severity, weight: def.weight, t: Date.now() };
    this.events.push(evt);
    this.queue.push(evt);
    this.peak = Math.max(this.peak, this.score());
    return evt;
  }
  // Each event fades with a 5-minute time constant so one early slip does not haunt the whole exam.
  score(now = Date.now()) {
    const s = this.events.reduce((sum, e) => sum + e.weight * Math.exp(-(now - e.t) / 300000), 0);
    return Math.min(100, Math.round(s));
  }
  get violations() { return this.events.filter((e) => e.severity === 'high').length; }
  drain() { const q = this.queue; this.queue = []; return q; }
  requeue(q) { this.queue = q.concat(this.queue); }
}

export const levelOf = (score) => (score < 20 ? { name: 'Normal', cls: 'ok' } : score < 50 ? { name: 'Elevated', cls: 'warn' } : { name: 'High', cls: 'bad' });

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

export class Proctor {
  constructor() {
    // The <video> is created here and later mounted into the React proctor panel.
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.onEvent = () => {};
    this.onState = () => {};
    this.onFaces = null;
    this.state = { cam: false, mic: false, face: 'na', noisy: false, tab: 'ok', model: false, faces: 0 };
    this.timers = [];
    this.listeners = [];
    this.stream = null;
    this.running = false;
  }

  emit(type, detail, repeat) { this.onEvent(type, detail, repeat); }
  set(patch) { Object.assign(this.state, patch); this.onState(this.state); }

  async start() {
    const result = { camera: false, mic: false, face: false };
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: 'user' }, audio: true });
    } catch {
      try { this.stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } }); } catch {}
    }
    if (this.stream) {
      result.camera = this.stream.getVideoTracks().length > 0;
      result.mic = this.stream.getAudioTracks().length > 0;
      this.video.srcObject = this.stream;
      this.video.muted = true;
      await this.video.play().catch(() => {});
    }
    this.set({ cam: result.camera, mic: result.mic });
    if (!result.camera) return result;

    this.running = true;
    this.watchPage();
    this.watchLuminance();
    if (result.mic) this.watchAudio();
    try {
      await loadScript('/vendor/face-api/dist/face-api.js');
      const base = '/vendor/face-api/model';
      await Promise.all([window.faceapi.nets.tinyFaceDetector.loadFromUri(base), window.faceapi.nets.faceLandmark68TinyNet.loadFromUri(base)]);
      this.set({ model: true });
      result.face = true;
      this.watchFaces();
    } catch (e) {
      console.warn('Face model failed to load', e);
      this.emit('face_ai_unavailable', String(e.message || e));
    }
    return result;
  }

  stop() {
    this.running = false;
    this.timers.forEach(clearInterval);
    this.listeners.forEach(([t, ev, fn, opts]) => t.removeEventListener(ev, fn, opts));
    this.timers = []; this.listeners = [];
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    if (this.audioCtx) this.audioCtx.close().catch(() => {});
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }

  on(target, ev, fn, opts) { target.addEventListener(ev, fn, opts); this.listeners.push([target, ev, fn, opts]); }

  enterFullscreen() {
    const el = document.documentElement;
    if (el.requestFullscreen && !document.fullscreenElement) return el.requestFullscreen().catch(() => {});
    return Promise.resolve();
  }

  /* ------------------------------ page-level -------------------------------- */
  watchPage() {
    let hiddenAt = 0;
    this.on(document, 'visibilitychange', () => {
      if (document.hidden) { hiddenAt = Date.now(); this.set({ tab: 'warn' }); this.emit('tab_switch', 'Tab hidden'); }
      else { this.set({ tab: 'ok' }); }
    });
    this.on(window, 'blur', () => {
      setTimeout(() => {
        if (!this.running || document.hidden || Date.now() - hiddenAt < 1500) return; // already counted as a tab switch
        if (!document.hasFocus()) this.emit('window_blur', 'Focus moved to another window');
      }, 400);
    });
    this.on(document, 'fullscreenchange', () => {
      if (!document.fullscreenElement && this.running) this.emit('fullscreen_exit', '');
    });
    // capture phase + stopPropagation so the code editor (CodeMirror) cannot paste before we block it
    const block = (e) => { e.preventDefault(); e.stopPropagation(); this.emit('clipboard', e.type); };
    ['copy', 'cut', 'paste'].forEach((ev) => this.on(document, ev, block, true));
    this.on(document, 'contextmenu', (e) => e.preventDefault(), true);
    this.on(document, 'dragstart', (e) => e.preventDefault());
    this.on(document, 'keydown', (e) => {
      const k = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      const hit = k === 'f12' || k === 'printscreen' || (ctrl && e.shiftKey && ['i', 'j', 'c'].includes(k)) || (ctrl && ['u', 'p', 's'].includes(k));
      if (hit) { e.preventDefault(); this.emit('shortcut', e.key); }
    });
    this.on(window, 'beforeunload', (e) => { if (this.running) { e.preventDefault(); e.returnValue = ''; } });
  }

  /* ------------------------------ camera ----------------------------------- */
  watchLuminance() {
    const c = document.createElement('canvas');
    c.width = 32; c.height = 24;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    let darkFor = 0, flagged = false;
    this.timers.push(setInterval(() => {
      if (this.video.readyState < 2) return;
      ctx.drawImage(this.video, 0, 0, 32, 24);
      const d = ctx.getImageData(0, 0, 32, 24).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const lum = sum / (d.length / 4);
      if (lum < 18) {
        darkFor += 1;
        if (darkFor >= 3 && !flagged) { flagged = true; this.emit('camera_covered', `luminance ${lum.toFixed(0)}`); }
      } else { darkFor = 0; flagged = false; }
    }, 1000));
  }

  watchFaces() {
    const faceapi = window.faceapi;
    const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });
    let busy = false;
    let none = 0, multi = 0, away = 0;       // seconds of the current condition
    let lastNone = 0, lastMulti = 0, lastAway = 0; // last emission time for re-arming
    const TICK = 700;

    this.timers.push(setInterval(async () => {
      if (busy || !this.running || this.video.readyState < 2 || document.hidden) return;
      busy = true;
      try {
        const dets = await faceapi.detectAllFaces(this.video, opts).withFaceLandmarks(true);
        const n = dets.length;
        const now = Date.now();
        let faceState = 'ok';

        if (n === 0) { none += TICK; multi = 0; away = 0; faceState = 'none'; }
        else if (n > 1) { multi += TICK; none = 0; away = 0; faceState = 'multi'; }
        else {
          none = 0; multi = 0;
          const lm = dets[0].landmarks;
          const jaw = lm.getJawOutline();
          const nose = lm.getNose()[3];
          const width = jaw[16].x - jaw[0].x || 1;
          const yaw = (nose.x - (jaw[0].x + jaw[16].x) / 2) / width; // 0 = facing the camera
          if (Math.abs(yaw) > 0.17) { away += TICK; faceState = 'away'; } else away = 0;
        }

        // "repeat" = same episode still going on -> counted with lower severity so one long glitch cannot auto-submit the exam
        if (none >= 3000 && now - lastNone > 12000) { this.emit('no_face', '', lastNone > 0); lastNone = now; }
        if (multi >= 1500 && now - lastMulti > 12000) { this.emit('multiple_faces', `${n} faces`, lastMulti > 0); lastMulti = now; }
        if (away >= 2500 && now - lastAway > 10000) { this.emit('looking_away', 'Head turned'); lastAway = now; }
        if (n === 1) { lastNone = 0; lastMulti = 0; } // episode over

        if (this.onFaces) this.onFaces(dets, this.video.videoWidth, this.video.videoHeight, faceState);
        this.set({ face: faceState, faces: n });
      } catch (e) { if (!this.warned) { this.warned = true; console.warn('Face detection frame failed:', e); } }
      busy = false;
    }, TICK));
  }

  /* ------------------------------ audio ------------------------------------ */
  watchAudio() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new Ctx();
      const src = this.audioCtx.createMediaStreamSource(new MediaStream(this.stream.getAudioTracks()));
      const an = this.audioCtx.createAnalyser();
      an.fftSize = 1024;
      src.connect(an);
      const buf = new Float32Array(an.fftSize);
      let loud = 0, last = 0;
      this.timers.push(setInterval(() => {
        an.getFloatTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += v * v;
        const rms = Math.sqrt(sum / buf.length);
        if (rms > 0.08) { loud += 0.25; } else { loud = Math.max(0, loud - 0.25); }
        const noisy = loud >= 1;
        if (noisy !== this.state.noisy) this.set({ noisy });
        if (loud >= 3 && Date.now() - last > 10000) { this.emit('noise', `rms ${rms.toFixed(2)}`); last = Date.now(); }
      }, 250));
    } catch (e) { console.warn('Audio monitor unavailable', e); this.set({ mic: false }); }
  }
}
