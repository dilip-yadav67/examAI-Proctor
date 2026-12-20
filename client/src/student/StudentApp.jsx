import { useEffect, useState } from 'react';
import { api } from '../api.js';
import Entry from './Entry.jsx';
import ExamPage from './ExamPage.jsx';
import Result from './Result.jsx';

export default function StudentApp({ examId }) {
  const [exam, setExam] = useState(null);
  const [error, setError] = useState('');
  const [stage, setStage] = useState({ name: 'entry' });

  useEffect(() => {
    api(`/api/exams/${examId}/public`).then(setExam).catch((e) => setError(e.message));
  }, [examId]);

  if (error) return <div className="center"><div className="card entry"><h2>Exam unavailable</h2><p className="err">{error}</p></div></div>;
  if (!exam) return <div className="center"><div className="spinner" /></div>;

  if (stage.name === 'entry') return <Entry exam={exam} onStarted={(s) => setStage({ name: 'exam', ...s })} />;
  if (stage.name === 'exam') {
    return (
      <ExamPage
        key={stage.attempt.id}
        exam={exam}
        attempt={stage.attempt}
        resumed={stage.resumed}
        proctor={stage.proctor}
        log={stage.log}
        onFinish={(r, ctx) => setStage({ name: 'result', r, ctx })}
      />
    );
  }
  return <Result r={stage.r} ctx={stage.ctx} />;
}
