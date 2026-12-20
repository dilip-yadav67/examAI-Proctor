import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { EVENT_DEFS, levelOf } from '../proctor.js';
import { Logo, Rich, fmtDate, useUI } from '../ui.jsx';

const sectionLabel = (k, n) => ({
  mcq: `Generating ${n} MCQs`,
  coding: `Generating ${n} coding problem${n > 1 ? 's' : ''} + auto-verifying test cases`,
  subjective: `Generating ${n} subjective question${n > 1 ? 's' : ''} with rubric`,
}[k]);

export default function TeacherApp() {
  const [health, setHealth] = useState(null);
  const [created, setCreated] = useState(null); // exam shown in the "ready" card
  const [reload, setReload] = useState(0);

  useEffect(() => { api('/api/health').then(setHealth).catch(() => {}); }, []);

  return (
    <section className="view">
      <header className="topbar">
        <Logo />
        <div className="top-right">
          {health && (
            <>
              <span className={`pill ${health.mode === 'claude' ? 'ok' : 'warn'}`}>
                {health.mode === 'claude' ? `● AI: Claude · ${health.model}` : '● GEMINI_API_KEY missing — add it to .env and restart'}
              </span>
              <span className={`pill ${health.runtimes.python ? 'ok' : 'warn'}`}>Python {health.runtimes.python ? '✓' : '✗'} · JavaScript ✓</span>
            </>
          )}
        </div>
      </header>
      <main className="setup">
        <div className="hero">
          <h1>Please upload your syllabus.<br /><span className="grad">Exam Ready in seconds.</span></h1>
          <p>Generates MCQs, coding problems, and subjective questions from PDFs using AI. Test cases for coding problems are automatically validated against a reference solution, and exams are conducted with AI-powered proctoring"</p>
        </div>
        <GenerateForm keyMissing={health && health.mode !== 'claude'} onReady={(id) => { setCreated(id); setReload((n) => n + 1); }} />
        {created && <ReadyCard id={created} />}
        <ExamList reload={reload} />
      </main>
    </section>
  );
}

/* --------------------------- generate form --------------------------- */
function GenerateForm({ keyMissing, onReady }) {
  const [file, setFile] = useState(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [steps, setSteps] = useState(null); // [{id,label,state,detail}]
  const [failed, setFailed] = useState(null);
  const formRef = useRef(null);
  const ui = useUI();

  const pickFile = (f) => {
    if (!f) return;
    if (f.type !== 'application/pdf' && !f.name.toLowerCase().endsWith('.pdf')) return ui.toast('Please choose a PDF file', 'bad');
    setFile(f);
  };
  const setStep = (id, patch) => setSteps((s) => s && s.map((x) => (x.id === id ? { ...x, ...patch } : x)));

  const runSection = async (examId, key) => {
    setStep(key, { state: 'run', detail: '' });
    try {
      const r = await api(`/api/exams/${examId}/generate/${key}`, { method: 'POST' });
      setStep(key, { state: 'done', detail: key === 'coding' ? `${r.count} problem(s), ${r.verified} verified by running a reference solution` : `${r.count} questions ready` });
      return true;
    } catch (e) {
      setStep(key, { state: 'err', detail: e.message });
      return false;
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!file || busy) return;
    setErr(''); setBusy(true); setFailed(null);
    const fd = new FormData(formRef.current);
    fd.set('syllabus', file);
    setSteps([{ id: 'read', label: 'Reading syllabus PDF', state: 'run', detail: '' }]);
    try {
      const c = await api('/api/exams', { method: 'POST', form: fd });
      const keys = ['mcq', 'coding', 'subjective'].filter((k) => c.config[k] > 0);
      setSteps([
        { id: 'read', label: 'Reading syllabus PDF', state: 'done', detail: `${c.pages} pages · ${c.chars.toLocaleString()} characters${c.scanned ? ' (scanned — Claude reads the pages visually)' : ''}` },
        ...keys.map((k) => ({ id: k, label: sectionLabel(k, c.config[k]), state: 'run', detail: '' })),
      ]);
      const results = await Promise.all(keys.map((k) => runSection(c.id, k)));
      const bad = keys.filter((_, i) => !results[i]);
      if (bad.length) setFailed({ id: c.id, keys: bad });
      else { setSteps(null); onReady(c.id); }
    } catch (ex) {
      setSteps(null);
      setErr(ex.message);
    }
    setBusy(false);
  };

  const retry = async () => {
    const { id, keys } = failed;
    setBusy(true); setFailed(null);
    const res = await Promise.all(keys.map((k) => runSection(id, k)));
    const bad = keys.filter((_, i) => !res[i]);
    if (bad.length) setFailed({ id, keys: bad });
    else { setSteps(null); onReady(id); }
    setBusy(false);
  };

  return (
    <>
      <form ref={formRef} onSubmit={submit} className="card form">
        <label
          className={`drop ${over ? 'over' : ''} ${file ? 'has' : ''}`}
          onDragEnter={(e) => { e.preventDefault(); setOver(true); }}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={(e) => { e.preventDefault(); setOver(false); }}
          onDrop={(e) => { e.preventDefault(); setOver(false); pickFile(e.dataTransfer.files[0]); }}
        >
          <input type="file" accept="application/pdf,.pdf" hidden onChange={(e) => pickFile(e.target.files[0])} />
          <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M12 17v-6M9.5 13.5 12 11l2.5 2.5" /></svg>
          <div>
            <b>{file ? file.name : 'Drop syllabus PDF here'}</b>
            <div className="muted small">{file ? `${(file.size / 1024).toFixed(0)} KB · click to change` : 'or click to browse · max 20 MB · scanned PDFs are read by Claude too'}</div>
          </div>
        </label>
        <div className="grid2">
          <label>Exam title<input name="title" placeholder="e.g. Mid-Term Examination" required maxLength={120} /></label>
          <label>Course<input name="course" placeholder="Course code and name" maxLength={120} /></label>
        </div>
        <div className="grid5">
          <label>Duration (min)<input name="duration" type="number" min="5" max="300" defaultValue="60" /></label>
          <label>MCQs<input name="mcq" type="number" min="0" max="30" defaultValue="10" /></label>
          <label>Coding<input name="coding" type="number" min="0" max="5" defaultValue="2" /></label>
          <label>Subjective<input name="subjective" type="number" min="0" max="5" defaultValue="1" /></label>
          <label>Difficulty
            <select name="difficulty" defaultValue="adaptive"><option value="adaptive">Adaptive mix</option><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option></select>
          </label>
        </div>
        <button className="btn primary big" type="submit" disabled={!file || busy || keyMissing}>✦ Generate exam with AI</button>
        {keyMissing && <div className="err">AI generation is disabled until GEMINI_API_KEY is set in the server .env file.</div>}
        {err && <div className="err">{err}</div>}
      </form>

      {steps && (
        <div className="card">
          <h3>Generating your exam…</h3>
          <ul className="steps">
            {steps.map((s) => (
              <li key={s.id} className={s.state}><i className="si" /><div><div className="sl">{s.label}</div><div className="sd muted small">{s.detail}</div></div></li>
            ))}
          </ul>
          {failed && <button className="btn ghost" type="button" onClick={retry} style={{ marginTop: 14 }}>Retry failed sections</button>}
        </div>
      )}
    </>
  );
}

/* --------------------------- ready card ------------------------------ */
function ReadyCard({ id }) {
  const [exam, setExam] = useState(null);
  const ui = useUI();
  const link = `${window.location.origin}/?exam=${id}`;
  useEffect(() => { api(`/api/exams/${id}/teacher`).then(setExam).catch((e) => ui.toast(e.message, 'bad')); }, [id]); // eslint-disable-line
  const ref = useRef(null);
  useEffect(() => { if (exam && ref.current) ref.current.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, [exam]);
  if (!exam) return null;
  const n = (k) => (exam.sections[k] || []).length;
  return (
    <div className="card" ref={ref}>
      <div className="done-head"><div className="check">✔</div><div><h3>{exam.title}</h3><div className="muted">{n('mcq')} MCQ · {n('coding')} coding · {n('subjective')} subjective · {exam.duration} min</div></div></div>
      <div className="link-row">
        <input readOnly value={link} />
        <button className="btn ghost" type="button" onClick={() => navigator.clipboard.writeText(link).then(() => ui.toast('Link copied', 'good', 1800))}>Copy link</button>
        <a className="btn primary" href={link}>Open as student →</a>
      </div>
      <p className="muted small">
        {/^(localhost|127\.)/.test(window.location.hostname)
          ? 'Students on other computers cannot open "localhost". Share your LAN address (e.g. http://192.168.x.x:3000/?exam=…) or deploy the server.'
          : 'Share this link with your students.'}
      </p>
      <details className="preview">
        <summary>Teacher preview (answers visible)</summary>
        <Preview exam={exam} />
      </details>
    </div>
  );
}

function Preview({ exam }) {
  return (
    <div>
      {(exam.sections.mcq || []).map((q) => (
        <div className="pv" key={q.id}>
          <b>{q.id}.</b> <Rich text={q.text} /> <span className="tag">{q.difficulty} · {q.bloom}</span>
          <ol type="A">{q.options.map((o, i) => <li key={i} className={i === q.answer ? 'good' : ''}>{o}{i === q.answer ? ' ✔' : ''}</li>)}</ol>
          <div className="muted small">{q.explanation}</div>
        </div>
      ))}
      {(exam.sections.coding || []).map((q) => (
        <div className="pv" key={q.id}>
          <b>{q.id}. {q.title}</b> <span className="tag">{q.difficulty}</span> {q.verified ? <span className="tag good">tests verified</span> : <span className="tag warn">unverified</span>}
          <div><Rich text={q.text} /></div>
          <div className="muted small">{q.tests.length} tests ({q.tests.filter((t) => t.hidden).length} hidden) · fn <code>{q.function_name}({q.params.join(', ')})</code></div>
          <pre>{q.reference_solution}</pre>
        </div>
      ))}
      {(exam.sections.subjective || []).map((q) => (
        <div className="pv" key={q.id}>
          <b>{q.id}.</b> <Rich text={q.text} /> <span className="tag">{q.marks} marks</span>
          <ul>{q.rubric.map((r, i) => <li key={i}>{r.point} <i>({r.marks})</i></li>)}</ul>
          <div className="muted small">Model answer: {q.model_answer}</div>
        </div>
      ))}
    </div>
  );
}

/* --------------------------- exam list ------------------------------- */
function ExamList({ reload }) {
  const [exams, setExams] = useState(null);
  const [error, setError] = useState('');
  const [attempts, setAttempts] = useState(null);
  const ui = useUI();

  const load = useCallback(async () => {
    try { setExams(await api('/api/exams')); setError(''); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load, reload]);

  const showAttempts = async (id) => {
    try { setAttempts({ id, rows: await api(`/api/exams/${id}/attempts`) }); } catch (e) { ui.toast(e.message, 'bad'); }
  };
  const showReport = async (attemptId) => {
    const a = await api(`/api/attempts/${attemptId}/report`);
    const t0 = new Date(a.startedAt).getTime();
    await ui.showModal({
      title: `Proctor log — ${a.student.name}`,
      body: a.events.length ? (
        <div className="log-scroll"><table className="tbl"><tbody>
          {a.events.map((e, i) => (
            <tr key={i}><td>+{Math.round((e.t - t0) / 1000)}s</td>
              <td><span className={`badge ${e.severity === 'high' ? 'bad' : e.severity === 'med' ? 'warn' : 'ok'}`}>{e.severity}</span></td>
              <td>{(EVENT_DEFS[e.type] || {}).label || e.type}</td><td className="muted">{e.detail}</td></tr>
          ))}
        </tbody></table></div>
      ) : <p className="muted">No events recorded. Clean attempt.</p>,
      actions: [{ label: 'Close', value: true, cls: 'primary' }],
    });
  };

  return (
    <div className="card">
      <h3>Your exams</h3>
      {error && <p className="muted">{error}</p>}
      {exams && !exams.length && <p className="muted">No exams yet — upload a syllabus above.</p>}
      {exams && exams.length > 0 && (
        <table className="tbl">
          <thead><tr><th>Exam</th><th>Created</th><th>Questions</th><th>Attempts</th><th /></tr></thead>
          <tbody>
            {exams.map((e) => (
              <tr key={e.id}>
                <td><b>{e.title}</b><div className="muted small">{e.course}</div></td>
                <td>{fmtDate(e.createdAt)}</td>
                <td>{e.counts.mcq} MCQ · {e.counts.coding} code · {e.counts.subjective} subj</td>
                <td>{e.attempts}</td>
                <td className="act"><a className="btn ghost small" href={`/?exam=${e.id}`}>Open</a> <button className="btn ghost small" onClick={() => showAttempts(e.id)}>Results</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {attempts && (
        <div id="attempts-wrap">
          <h4>Attempts</h4>
          {!attempts.rows.length ? <p className="muted">No attempts yet.</p> : (
            <table className="tbl">
              <thead><tr><th>Student</th><th>Status</th><th>Score</th><th>Peak suspicion</th><th>Violations</th><th /></tr></thead>
              <tbody>
                {attempts.rows.map((r) => {
                  const lv = levelOf(r.peakSuspicion);
                  return (
                    <tr key={r.id}>
                      <td><b>{r.student.name}</b><div className="muted small">{r.student.roll}</div></td>
                      <td>{r.status.replace(/_/g, ' ')}</td>
                      <td>{r.score == null ? '—' : `${r.score}/${r.max}`}</td>
                      <td><span className={`badge ${lv.cls}`}>{r.peakSuspicion}% {lv.name}</span></td>
                      <td>{r.violations}</td>
                      <td><button className="btn ghost small" onClick={() => showReport(r.id)}>Proctor log</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
