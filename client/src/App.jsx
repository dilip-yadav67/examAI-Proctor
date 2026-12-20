import TeacherApp from './teacher/TeacherApp.jsx';
import StudentApp from './student/StudentApp.jsx';

// /            -> teacher dashboard (create exams, see results)
// /?exam=<id>  -> student exam link
export default function App() {
  const examId = new URLSearchParams(window.location.search).get('exam');
  return examId ? <StudentApp examId={examId} /> : <TeacherApp />;
}
