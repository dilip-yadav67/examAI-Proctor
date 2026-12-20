import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n.jsx';
import { EVENT_DEFS, levelOf } from '../proctor.js';
import { Logo, Rich, clock, initials, useUI } from '../ui.jsx';

const CodeEditor = lazy(() => import('./CodeEditor.jsx'));
const LANG_LABEL = { python: 'Python 3', javascript: 'JavaScript' };
const KEYS = 'ABCD';
const draftKey = (id) => `examai.draft.${id}`;
const blank = () => ({ value: null, marked: false, visited: false });

// what the server needs (the per-language `codes` cache stays on the device)
const clean = (answers) => Object.fromEntries(Object.entries(answers).map(([k, a]) => [k, { value: a.value, language: a.language, marked: a.marked, visited: a.visited }]));

function initAnswers(attempt, qs) {
  let answers = { ...(attempt.answers || {}) };
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(attempt.id)) || 'null');
    if (d && d.answers) answers = { ...answers, ...d.answers };
  } catch {}
  qs.filter((q) => q.type === 'coding').forEach((q) => {
    const a = answers[q.id];
    if (a && a.language && typeof a.value === 'string' && !a.codes) answers[q.id] = { ...a, codes: { [a.language]: a.value } };
  });
  return answers;
}

function isAnswered(q, a) {
  if (!a || a.value === null || a.value === undefined) return false;
  if (q.type === 'mcq') return a.value !== '';
  if (q.type === 'coding') return typeof a.value === 'string' && a.value.trim() !== '' && a.value.trim() !== (q.starter[a.language || 'python'] || '').trim();
  return String(a.value).trim() !== '';
}

export default function ExamPage({ exam, attempt, resumed, proctor, log, onFinish }) {
  const { t, lang, setLang } = useI18n();
  const ui = useUI();
  const qs = exam.questions;

  const [idx, setIdx] = useState(0);
  const [answers, setAnswers] = useState(() => initAnswers(attempt, qs));
  const [consoles, setConsoles] = useState({});
  const [syncState, setSyncState] = useState('ok');
  const [left, setLeft] = useState(() => new Date(attempt.endsAt).getTime() - attempt.serverNow);
  const [pstate, setPstate] = useState({ ...proctor.state });
  const [fsNeeded, setFsNeeded] = useState(() => !document.fullscreenElement && !!document.documentElement.requestFullscreen);
  const [submitMsg, setSubmitMsg] = useState('');
  const [scale, setScale] = useState(1);

  const answersRef = useRef(answers);
  const versionRef = useRef(0);
  const dirtyRef = useRef(false);
  const syncingRef = useRef(false);
  const syncStateRef = useRef('ok');
  const submittingRef = useRef(false);
  const offsetRef = useRef(attempt.serverNow - Date.now());
  const endsAt = useMemo(() => new Date(attempt.endsAt).getTime(), [attempt.endsAt]);
  const submitRef = useRef(null);

  const q = qs[idx];
  const a = answers[q.id] || blank();

  /* ------------------------------ state helpers ------------------------------ */
  const setSync = (s) => { syncStateRef.current = s; setSyncState(s); };

  const patch = useCallback((qid, p, { silent = false } = {}) => {
    const next = { ...answersRef.current, [qid]: { ...(answersRef.current[qid] || blank()), ...p } };
    answersRef.current = next;
    setAnswers(next);
    if (silent) return;
    versionRef.current++;
    dirtyRef.current = true;
    try { localStorage.setItem(draftKey(attempt.id), JSON.stringify({ answers: next, savedAt: Date.now() })); } catch {}
    if (syncStateRef.current !== 'offline') setSync('pending');
  }, [attempt.id]);

  useEffect(() => { // mark current question as visited (does not count as a user edit)
    if (!(answersRef.current[q.id] || {}).visited) patch(q.id, { visited: true }, { silent: true });
  }, [q.id, patch]);

  const goto = (i) => { if (i >= 0 && i < qs.length) { setIdx(i); versionRef.current++; dirtyRef.current = true; } };

  /* ------------------------------ sync & submit ------------------------------ */
  const sync = useCallback(async () => {
    if (syncingRef.current || submittingRef.current) return;
    const events = log.drain();
    if (!dirtyRef.current && !events.length && syncStateRef.current !== 'offline') return;
    syncingRef.current = true;
    const v = versionRef.current;
    setSync('syncing');
    try {
      const r = await api(`/api/attempts/${attempt.id}/sync`, { method: 'POST', body: { answers: clean(answersRef.current), events, peak: log.peak } });
      if (versionRef.current === v) dirtyRef.current = false;
      offsetRef.current = r.serverNow - Date.now();
      setSync(dirtyRef.current ? 'pending' : 'ok');
    } catch {
      log.requeue(events);
      setSync('offline');
    }
    syncingRef.current = false;
  }, [attempt.id, log]);

  const submit = useCallback(async (reason) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    ui.closeModal();
    setSubmitMsg(reason === 'violations' ? 'Too many violations — submitting your exam…' : reason === 'timeout' ? 'Time is up — submitting your exam…' : 'Submitting and grading your exam…');
    const events = log.drain();
    try {
      const r = await api(`/api/attempts/${attempt.id}/submit`, { method: 'POST', body: { answers: clean(answersRef.current), events, peak: log.peak, reason } });
      try { localStorage.removeItem(draftKey(attempt.id)); } catch {}
      proctor.stop();
      if ('speechSynthesis' in window) speechSynthesis.cancel();
      onFinish(r, { reason, student: attempt.student });
    } catch (e) {
      log.requeue(events);
      submittingRef.current = false;
      setSubmitMsg(`Submit failed: ${e.message}. Retrying in 5s…`);
      setTimeout(() => {
        setSubmitMsg('');
        if (reason !== 'manual') submitRef.current(reason);
        else ui.toast('Submit failed. Check your connection and press Finish Exam again.', 'bad');
      }, 5000);
    }
  }, [attempt, log, proctor, onFinish, ui]);
  submitRef.current = submit;

  /* ------------------------------ timers & proctor wiring -------------------- */
  useEffect(() => {
    const tick = setInterval(() => {
      if (submittingRef.current) return;
      const l = endsAt - (Date.now() + offsetRef.current);
      setLeft(l);
      if (l <= 0) submitRef.current('timeout');
    }, 500);
    const syncer = setInterval(sync, 8000);
    return () => { clearInterval(tick); clearInterval(syncer); };
  }, [endsAt, sync]);

  useEffect(() => {
    proctor.onState = (s) => setPstate({ ...s });
    proctor.onEvent = (type, detail, repeat) => {
      const e = log.add(type, detail, repeat);
      if (!e || submittingRef.current) return;
      const label = EVENT_DEFS[type].label;
      if (e.severity === 'high') {
        const v = log.violations;
        ui.toast(`⚠ Violation ${v}/${exam.maxViolations}: ${label}. The exam is auto-submitted at ${exam.maxViolations}.`, 'bad', 6000);
        if (v >= exam.maxViolations) { submitRef.current('violations'); return; }
      } else if (e.severity === 'med') ui.toast(`⚠ ${label}`, 'warn', 3500);
      if (type === 'fullscreen_exit') setFsNeeded(true);
      setPstate({ ...proctor.state });
    };
    const onFs = () => { if (document.fullscreenElement) setFsNeeded(false); };
    document.addEventListener('fullscreenchange', onFs);
    if (resumed) ui.toast('Resumed your attempt — timer continued from where it was.', 'info');
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      proctor.onEvent = (type, detail, repeat) => log.add(type, detail, repeat);
      proctor.onState = () => {};
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { document.documentElement.style.setProperty('--qscale', scale); }, [scale]);
  useEffect(() => () => { proctor.stop(); document.documentElement.style.removeProperty('--qscale'); }, [proctor]);

  /* ------------------------------ derived ------------------------------------ */
  const answeredOf = (qq) => isAnswered(qq, answers[qq.id]);
  const rec = (() => {
    const open = (x) => x !== q && !answeredOf(x);
    const after = qs.slice(idx + 1);
    return qs.indexOf(after.find((x) => x.section === q.section && open(x)) || after.find(open) || qs.find(open));
  })();
  const qText = (x) => (lang === 'hi' && x.text_hi ? x.text_hi : x.text);

  /* ------------------------------ actions ------------------------------------ */
  const clear = () => {
    if (q.type === 'coding') {
      const l = a.language || 'python';
      patch(q.id, { value: null, codes: { ...(a.codes || {}), [l]: q.starter[l] } });
      setConsoles((c) => ({ ...c, [q.id]: null }));
    } else patch(q.id, { value: null });
  };
  const saveNext = () => {
    sync();
    if (idx === qs.length - 1) ui.toast('This is the last question. Press “Finish Exam” when you are ready.', 'info');
    else goto(idx + 1);
  };
  const confirmFinish = async () => {
    const done = qs.filter(answeredOf).length;
    const marked = qs.filter((x) => (answers[x.id] || {}).marked).length;
    const ok = await ui.showModal({
      title: 'Submit exam?',
      body: (<><ul className="sum-list"><li><b>{done}</b> answered</li><li><b>{qs.length - done}</b> not answered</li><li><b>{marked}</b> marked for review</li></ul><p className="muted">You cannot change answers after submitting.</p></>),
      actions: [{ label: 'Keep working', value: false, cls: 'ghost' }, { label: 'Submit now', value: true, cls: 'danger' }],
    });
    if (ok) submit('manual');
  };
  const speak = () => {
    if (!('speechSynthesis' in window)) return ui.toast('Text-to-speech is not supported in this browser', 'warn');
    if (speechSynthesis.speaking) { speechSynthesis.cancel(); return; }
    let txt = qText(q).replace(/`/g, '');
    if (q.type === 'mcq') txt += '. ' + q.options.map((o, i) => `Option ${KEYS[i]}: ${o}`).join('. ');
    const u = new SpeechSynthesisUtterance(txt);
    u.lang = lang === 'hi' ? 'hi-IN' : 'en-IN';
    speechSynthesis.speak(u);
  };

  const runCode = async (all) => {
    const l = a.language || (exam.runtimes.python ? 'python' : 'javascript');
    const code = (a.codes || {})[l] ?? q.starter[l];
    setConsoles((c) => ({ ...c, [q.id]: { running: true } }));
    try {
      const r = await api(`/api/exams/${exam.id}/run`, { method: 'POST', body: { qid: q.id, language: l, code, all } });
      setConsoles((c) => ({ ...c, [q.id]: { ...r, all } }));
    } catch (e) {
      setConsoles((c) => ({ ...c, [q.id]: { ok: false, error: e.message } }));
    }
    if (all) { sync(); ui.toast('Code saved & submitted for this question', 'good', 2500); }
  };

  /* ------------------------------ render ------------------------------------- */
  const syncText = { ok: '⟳ Synced (Local & Cloud)', pending: '⟳ Saved locally…', syncing: '⟳ Syncing…', offline: '⚠ Offline — saved locally' }[syncState];

  return (
    <section className="view" id="view-exam">
      <header className="exam-top">
        <Logo />
        <div className="vr" />
        <div className="exam-title">
          <h1>{exam.title}{exam.course ? ` — ${exam.course}` : ''}</h1>
          <div className="pills">
            {exam.sections.map((s) => {
              const sq = qs.filter((x) => x.section === s.letter);
              const active = q.section === s.letter;
              return (
                <button key={s.letter} className={`pill ${active ? 'active' : ''}`} onClick={() => goto(qs.findIndex((x) => x.section === s.letter))}>
                  Sec {s.letter}: {s.name} ({sq.filter(answeredOf).length}/{sq.length}){active ? ' • Active' : ''}
                </button>
              );
            })}
          </div>
        </div>
        <div className="timer"><span id="x-timer">{clock(left)}</span><i className={`tdot ${left < 5 * 60000 ? 'urgent' : ''}`} /></div>
        <div className={`pill sync ${syncState}`}>{syncText}</div>
        <div className="vr" />
        <div className="user"><div className="avatar">{initials(attempt.student.name)}</div><div><b>{attempt.student.name}</b><small>({attempt.student.roll})</small></div></div>
        <button className="btn danger" onClick={confirmFinish}>{t('finish')}</button>
      </header>

      <div className="exam-body">
        <main className="exam-main">
          <div className="scroll" key={q.id}>
            <div className="card qmeta">
              <b>{t('question')} {idx + 1}</b> {t('of')} {qs.length} &nbsp;•&nbsp; Adaptive: {q.difficulty} &nbsp;•&nbsp; Bloom's Taxonomy: {q.bloom} &nbsp;•&nbsp; {t('points')}: {q.marks}{lang === 'hi' ? '' : ' Marks'}
            </div>
            <div id="x-qbody">
              {q.type === 'mcq' && <Mcq q={q} a={a} text={qText(q)} t={t} onPick={(i) => patch(q.id, { value: i })} />}
              {q.type === 'subjective' && <Subjective q={q} a={a} text={qText(q)} t={t} onChange={(v) => patch(q.id, { value: v })} />}
              {q.type === 'coding' && <Coding q={q} a={a} text={qText(q)} t={t} runtimes={exam.runtimes} result={consoles[q.id]} patch={patch} onRun={runCode} />}
            </div>
          </div>
          <footer className="qfoot">
            <button className="btn ghost" disabled={idx === 0} onClick={() => goto(idx - 1)}>← {t('previous')}</button>
            <span className="spacer" />
            <button className="btn ghost" onClick={clear}>{t('clear')}</button>
            <button className={`btn ghost ${a.marked ? 'on' : ''}`} id="x-mark" onClick={() => patch(q.id, { marked: !a.marked })}><span className="star">★</span> {a.marked ? t('unmark') : t('mark')}</button>
            <button className="btn primary" onClick={saveNext}>{t('saveNext')} →</button>
          </footer>
        </main>

        <aside className="exam-side">
          <ProctorPanel proctor={proctor} state={pstate} score={log.score()} t={t} />
          <div className="card palette">
            <h3>{t('palette')}</h3>
            <div className="pgrid">
              {qs.map((x, i) => {
                const ax = answers[x.id];
                const cls = ['pq'];
                if (i === idx) cls.push('current');
                if (ax && ax.marked) cls.push('marked');
                else if (isAnswered(x, ax)) cls.push('answered');
                else if (i === rec) cls.push('rec');
                else if (ax && ax.visited) cls.push('visited');
                return <button key={x.id} className={cls.join(' ')} aria-label={`Question ${i + 1}`} onClick={() => goto(i)}>{i + 1}</button>;
              })}
            </div>
            <div className="legend">
              <span><i className="lg answered" />{t('answered')}</span>
              <span><i className="lg marked" />{t('marked')}</span>
              <span><i className="lg rec" />{t('next')}</span>
              <span><i className="lg" />{t('notVisited')}</span>
            </div>
          </div>
          <div className="card access">
            <h3>{t('access')}</h3>
            <div className="acc-row">
              <div><small className="muted">{t('fontSize')}</small>
                <div className="seg">{[['A-', 0.9], ['A', 1], ['A+', 1.18]].map(([l, s]) => <button key={l} className={scale === s ? 'on' : ''} onClick={() => setScale(s)}>{l}</button>)}</div></div>
              <div><small className="muted">{t('language')}</small>
                <div className="seg"><button className={lang === 'en' ? 'on' : ''} onClick={() => setLang('en')}>EN</button><button className={lang === 'hi' ? 'on' : ''} onClick={() => setLang('hi')}>HI</button></div></div>
              <button className="btn ghost small" onClick={speak}>🔊 {t('tts')}</button>
            </div>
          </div>
        </aside>
      </div>

      {fsNeeded && (
        <div className="overlay"><div className="card"><h2>Return to fullscreen</h2><p className="muted">The exam must stay in fullscreen. Your timer is still running.</p>
          <button className="btn primary big" onClick={() => proctor.enterFullscreen()}>Enter fullscreen &amp; continue</button></div></div>
      )}
      {submitMsg && <div className="overlay"><div className="card"><div className="spinner" /><p>{submitMsg}</p></div></div>}
    </section>
  );
}

/* ============================ question types ============================ */
function Mcq({ q, a, text, t, onPick }) {
  return (
    <div className="card pcard">
      <h3>{t('problem')}</h3>
      <p className="qtext"><Rich text={text} /></p>
      <div className="options">
        {q.options.map((o, i) => (
          <label key={i} className={`opt ${a.value === i ? 'sel' : ''}`}>
            <input type="radio" name={`opt-${q.id}`} checked={a.value === i} onChange={() => onPick(i)} />
            <span className="key">{KEYS[i]}</span><span className="otext">{o}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

function Subjective({ q, a, text, t, onChange }) {
  const v = a.value || '';
  const n = v.trim() ? v.trim().split(/\s+/).length : 0;
  return (
    <>
      <div className="card pcard"><h3>{t('problem')}</h3><p className="qtext"><Rich text={text} /></p></div>
      <div className="card pcard">
        <div className="ws-head"><h3>{t('yourAnswer')}</h3><span id="wc" className={`muted ${n > q.word_limit ? 'bad' : ''}`}>{n} / {q.word_limit} {t('words')}</span></div>
        <textarea className="subj" value={v} placeholder={t('typeHere')} spellCheck onChange={(e) => onChange(e.target.value)} />
      </div>
    </>
  );
}

function Coding({ q, a, text, t, runtimes, result, patch, onRun }) {
  const lang = a.language || (runtimes.python ? 'python' : 'javascript');
  const code = (a.codes || {})[lang] ?? q.starter[lang];
  const ex = q.examples[0];

  const onChange = (v) => patch(q.id, { value: v, language: lang, codes: { ...(a.codes || {}), [lang]: v } });
  const switchLang = (nl) => {
    const nc = (a.codes || {})[nl] ?? q.starter[nl];
    patch(q.id, { language: nl, value: nc, codes: { ...(a.codes || {}), [lang]: code, [nl]: nc } });
  };

  return (
    <>
      <div className="card pcard">
        <h3>{t('problem')}</h3>
        <p className="qtext"><b>{q.title}</b><br /><Rich text={text} /></p>
        {ex && (
          <div className="examples">
            <div className="ex"><h4>{t('exIn')}</h4><pre>{q.params.map((p, i) => `${p} = ${JSON.stringify(ex.input[i])}`).join('\n')}</pre></div>
            <div className="ex"><h4>{t('exOut')}</h4><pre>{JSON.stringify(ex.output)}</pre></div>
          </div>
        )}
        <p className="muted small">{q.examples.length} sample + {q.hiddenCount} hidden test cases</p>
      </div>
      <div className="card pcard ws">
        <div className="ws-head">
          <h3>{t('workspace')}</h3>
          <select value={lang} onChange={(e) => switchLang(e.target.value)}>
            {['python', 'javascript'].map((l) => <option key={l} value={l} disabled={!runtimes[l]}>{LANG_LABEL[l]}{runtimes[l] ? '' : ' (unavailable)'}</option>)}
          </select>
        </div>
        <div className="cm-host">
          <Suspense fallback={<div className="muted" style={{ padding: 16 }}>Loading editor…</div>}>
            <CodeEditor key={`${q.id}-${lang}`} lang={lang} value={code} onChange={onChange} />
          </Suspense>
        </div>
        <div className="ws-actions">
          <button className="btn ghost" disabled={result && result.running} onClick={() => onRun(false)}><span className="play">▶</span> {t('run')}</button>
          <button className="btn primary" disabled={result && result.running} onClick={() => onRun(true)}><span>✔</span> {t('submitCode')}</button>
        </div>
      </div>
      <div className="card console"><b>{t('console')}</b><ConsoleView r={result} /></div>
    </>
  );
}

function ConsoleView({ r }) {
  if (!r) return <div id="console"><span className="muted">Run your code to see results.</span></div>;
  if (r.running) return <div id="console"><span className="muted">Running…</span></div>;
  if (!r.ok) return <div id="console"><div className="bad">✖ {r.error}</div>{r.stdout && <pre className="stdout">{r.stdout}</pre>}</div>;
  const total = r.results.reduce((s, x) => s + x.ms, 0);
  const fails = r.results.filter((x) => !x.passed && !x.hidden).slice(0, 2);
  return (
    <div id="console">
      {r.all && <div className={`sum ${r.passed === r.total ? 'good' : 'warn'}`}>{r.passed}/{r.total} test cases passed (including hidden)</div>}
      <div className="results">
        {r.results.map((x, i) => (
          <span key={x.n}>
            {i > 0 && <i> | </i>}
            {x.passed
              ? <span className="good">✔ Test Case {x.n}{x.hidden ? ' (hidden)' : ''} Passed ({(x.ms / 1000).toFixed(2)}s)</span>
              : <span className="bad">✖ Test Case {x.n}{x.hidden ? ' (hidden)' : ''} {x.status === 'TLE' ? 'Time Limit Exceeded' : x.status === 'RE' ? 'Runtime Error' : 'Wrong Answer'}</span>}
          </span>
        ))}
        <i> | </i>Runtime: {Math.round(total)}ms{r.memMB != null && <><i> | </i>Memory: {r.memMB}MB</>}
      </div>
      {fails.map((x) => (
        <div className="fail" key={x.n}>
          <div>Test {x.n} · input: <code>{JSON.stringify(x.input)}</code></div>
          <div>expected: <code>{JSON.stringify(x.expected)}</code></div>
          <div>{x.error ? <>error: <code>{x.error}</code></> : <>got: <code>{JSON.stringify(x.got)}</code></>}</div>
        </div>
      ))}
      {r.stdout && <pre className="stdout">{r.stdout}</pre>}
    </div>
  );
}

/* ============================ proctoring panel ========================== */
function ProctorPanel({ proctor, state, score, t }) {
  const boxRef = useRef(null);
  const canvasRef = useRef(null);

  useEffect(() => {
    const box = boxRef.current;
    box.insertBefore(proctor.video, box.firstChild);
    proctor.video.play().catch(() => {});
    proctor.onFaces = (dets, w, h, st) => {
      const c = canvasRef.current;
      if (!c) return;
      if (c.width !== w) { c.width = w; c.height = h; }
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, w, h);
      const col = st === 'ok' ? '#22c55e' : st === 'away' ? '#f59e0b' : '#ef4444';
      dets.forEach((d) => {
        const b = d.detection.box;
        ctx.strokeStyle = col; ctx.lineWidth = 3; ctx.beginPath(); ctx.roundRect(b.x, b.y, b.width, b.height, 10); ctx.stroke();
        ctx.fillStyle = col;
        d.landmarks.positions.forEach((p) => { ctx.beginPath(); ctx.arc(p.x, p.y, 1.6, 0, Math.PI * 2); ctx.fill(); });
      });
    };
    return () => { proctor.onFaces = null; };
  }, [proctor]);

  const lv = levelOf(score);
  const faceTxt = !state.model ? 'Face AI unavailable' : { ok: 'Face Detected', none: 'No face detected', multi: 'Multiple faces!', away: 'Looking away', na: 'Starting…' }[state.face];
  const faceCls = !state.model ? 'warn' : state.face === 'ok' ? 'ok' : state.face === 'away' || state.face === 'na' ? 'warn' : 'bad';
  const tabOk = state.tab === 'ok' && !!document.fullscreenElement;

  return (
    <div className="card proctor">
      <div className="p-head"><i className={`dot ${faceCls}`} /><b>{t('proctoring')}</b></div>
      <div className="p-sub"><span className={faceCls}>{faceTxt}</span><span className="sep">|</span><span className={lv.cls}>Suspicion: {score}% ({lv.name})</span></div>
      <div className="video-box" ref={boxRef}>
        <canvas ref={canvasRef} />
        <span className="live"><i />Live</span>
      </div>
      <div className="badges">
        <span className={`badge ${state.cam ? 'ok' : 'bad'}`}>Webcam: {state.cam ? 'ON' : 'OFF'}</span>
        <span className={`badge ${!state.mic || state.noisy ? 'warn' : 'ok'}`}>Audio: {!state.mic ? 'OFF' : state.noisy ? 'NOISY' : 'OK'}</span>
        <span className={`badge ${tabOk ? 'ok' : 'warn'}`}>Tab Lock: {tabOk ? 'ACTIVE' : 'WARNING'}</span>
      </div>
    </div>
  );
}
