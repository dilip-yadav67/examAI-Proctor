import { EVENT_DEFS, levelOf } from '../proctor.js';
import { Logo, Rich } from '../ui.jsx';

export default function Result({ r, ctx }) {
  const { result, proctoring } = r;
  const pct = result.max ? Math.round((result.total / result.max) * 100) : 0;
  const lv = levelOf(proctoring.peakSuspicion);
  const why = { violations: 'Auto-submitted: too many proctoring violations', timeout: 'Time is up — submitted automatically', manual: 'Exam submitted' }[ctx.reason] || 'Exam submitted';

  return (
    <section className="view">
      <header className="topbar"><Logo /></header>
      <main className="setup">
        <div className="card result-hero">
          <div className="ring" style={{ '--p': pct }}><div><b>{result.total}</b><small>/ {result.max}</small></div></div>
          <div>
            <h2>{why}</h2>
            <p className="muted">{ctx.student.name} ({ctx.student.roll}) · {pct}%{result.pendingReview ? ' · some answers are pending teacher review' : ''}</p>
            <div className="bars">
              {result.sections.map((s) => (
                <div className="bar" key={s.letter}><span>Sec {s.letter}: {s.name}</span><div><i style={{ width: `${s.max ? (s.score / s.max) * 100 : 0}%` }} /></div><b>{s.score}/{s.max}</b></div>
              ))}
            </div>
          </div>
        </div>

        <div className="card">
          <h3>Proctoring summary</h3>
          <p>Peak suspicion: <span className={`badge ${lv.cls}`}>{proctoring.peakSuspicion}% — {lv.name}</span> &nbsp; Serious violations: <b>{proctoring.violations}</b> &nbsp; Events logged: <b>{proctoring.total}</b></p>
          {Object.keys(proctoring.counts).length ? (
            <ul className="kv">{Object.entries(proctoring.counts).map(([k, n]) => <li key={k}><span>{(EVENT_DEFS[k] || {}).label || k}</span><b>{n}</b></li>)}</ul>
          ) : <p className="muted">No suspicious activity recorded.</p>}
          <p className="muted small">Proctoring flags are signals for a human reviewer, not a verdict.</p>
        </div>

        <div className="card">
          <h3>Answer review</h3>
          {result.perQuestion.map((q) => <ReviewRow key={q.id} q={q} />)}
        </div>
        <div className="center-row"><a className="btn ghost" href="/">Back to home</a></div>
      </main>
    </section>
  );
}

function ReviewRow({ q }) {
  const cls = q.pending ? 'warn' : q.score >= q.max ? 'good' : q.score > 0 ? 'warn' : 'bad';
  return (
    <details className="rv">
      <summary><span className={`badge ${cls}`}>{q.pending ? 'Pending review' : `${q.score}/${q.max}`}</span> {q.id} · {q.type}</summary>
      <div className="rv-body">
        {q.type === 'mcq' && (
          <>
            <p><Rich text={q.text} /></p>
            <ol type="A" className="rv-opts">
              {q.options.map((o, i) => (
                <li key={i} className={i === q.correct ? 'good' : i === q.chosen ? 'bad' : ''}>
                  {o}{i === q.correct ? ' ✔ correct' : ''}{i === q.chosen && i !== q.correct ? ' ✖ your answer' : ''}
                </li>
              ))}
            </ol>
            {!q.answered && <p className="muted">Not answered.</p>}
            <p className="muted small">{q.explanation}</p>
          </>
        )}
        {q.type === 'coding' && (
          <>
            <p><b>{q.title}</b> — {q.passed}/{q.total} test cases passed</p>
            {q.error && <p className="bad small">{q.error}</p>}
            {q.code ? <pre>{q.code}</pre> : <p className="muted">No code submitted.</p>}
          </>
        )}
        {q.type === 'subjective' && (
          <>
            <p><Rich text={q.text} /></p>
            <p className="rv-ans">{q.answer ? <Rich text={q.answer} /> : <span className="muted">No answer submitted.</span>}</p>
            <p><b>Feedback:</b> {q.feedback}</p>
            {(q.matched || []).length > 0 && <p className="good small">Covered: {q.matched.join('; ')}</p>}
            {(q.missed || []).length > 0 && <p className="bad small">Missing: {q.missed.join('; ')}</p>}
            <details><summary>Model answer</summary><p className="muted"><Rich text={q.modelAnswer} /></p></details>
          </>
        )}
      </div>
    </details>
  );
}
