import { useState } from 'react';
import { api } from '../api.js';
import { EventLog, Proctor } from '../proctor.js';
import { Logo } from '../ui.jsx';

const ls = (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };

export default function Entry({ exam, onStarted }) {
  const [name, setName] = useState(() => ls('examai.name'));
  const [roll, setRoll] = useState(() => ls('examai.roll'));
  const [checks, setChecks] = useState(null); // null | 'requesting' | [[ok,label],...]
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = (e) => {
    e.preventDefault();
    const proctor = new Proctor();
    const log = new EventLog();
    proctor.onEvent = (type, detail, repeat) => log.add(type, detail, repeat);
    // Fullscreen needs a user gesture, so it has to be requested synchronously inside this click handler.
    proctor.enterFullscreen();
    setBusy(true); setErr(''); setChecks('requesting');

    (async () => {
      const r = await proctor.start();
      setChecks([[r.camera, 'Camera'], [r.mic, 'Microphone'], [r.face, 'On-device face AI'], [!!document.fullscreenElement, 'Fullscreen']]);
      if (!r.camera) {
        proctor.stop();
        setErr('Camera access is required for this proctored exam. Allow the camera in your browser (lock icon in the address bar) and try again.');
        setBusy(false);
        return;
      }
      try {
        const { attempt, resumed } = await api(`/api/exams/${exam.id}/attempts`, { method: 'POST', body: { name: name.trim(), roll: roll.trim() } });
        try { localStorage.setItem('examai.name', name.trim()); localStorage.setItem('examai.roll', roll.trim()); } catch {}
        onStarted({ proctor, log, attempt, resumed });
      } catch (ex) {
        proctor.stop();
        setErr(ex.message);
        setBusy(false);
      }
    })();
  };

  return (
    <div className="center">
      <div className="card entry">
        <Logo />
        <h2>{exam.title}{exam.course ? ` — ${exam.course}` : ''}</h2>
        <div className="muted">{exam.duration} minutes · {exam.questions.length} questions · {exam.sections.map((s) => `${s.name} (${s.count})`).join(' · ')}</div>
        <ul className="rules">
          <li>📷 Webcam and microphone stay <b>on</b>. Video/audio is analysed <b>on your device</b> and never uploaded — only event records are sent.</li>
          <li>🖥 The exam runs in <b>fullscreen</b>. Switching tabs/windows, leaving fullscreen or copy-paste is logged.</li>
          <li>⚠ <b>{exam.maxViolations}</b> serious violations will auto-submit your exam.</li>
          <li>💾 Answers autosave. If the network drops, they stay on your device and sync when it returns.</li>
        </ul>
        <form className="form" onSubmit={submit}>
          <div className="grid2">
            <label>Full name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} /></label>
            <label>Roll number<input value={roll} onChange={(e) => setRoll(e.target.value)} required maxLength={40} /></label>
          </div>
          {checks && (
            <ul className="checks">
              {checks === 'requesting'
                ? <li className="run">Requesting camera &amp; microphone…</li>
                : checks.map(([ok, label]) => <li key={label} className={ok ? 'good' : 'bad'}>{ok ? '✔' : '✖'} {label}</li>)}
            </ul>
          )}
          <button className="btn primary big" type="submit" disabled={busy}>Allow camera &amp; start exam</button>
          {err && <div className="err">{err}</div>}
        </form>
      </div>
    </div>
  );
}
