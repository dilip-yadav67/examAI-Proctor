require('dotenv').config();
const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const pdfParse = require('pdf-parse');

const store = require('./lib/store');
const { generateSection, gradeSubjective, mode, MODEL } = require('./lib/generator');
const { runTests, runtimes } = require('./lib/runner');

const app = express();
const PORT = process.env.PORT || 3000;
const MAX_VIOLATIONS = Number(process.env.MAX_VIOLATIONS || 5);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

app.use(express.json({ limit: '2mb' }));
const DIST = path.join(__dirname, 'dist');
app.use(express.static(DIST));
app.use('/vendor/face-api', express.static(path.join(__dirname, 'node_modules/@vladmandic/face-api')));

/* Teacher endpoints are protected: ADMIN_KEY header if configured, otherwise localhost only.
   This keeps answers/hidden tests away from students who know the exam link. */
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
function teacherOnly(req, res, next) {
  const key = process.env.ADMIN_KEY;
  if (key) {
    if (req.get('x-admin-key') === key) return next();
    return res.status(401).json({ error: 'Admin key required' });
  }
  if (LOOPBACK.has(req.socket.remoteAddress)) return next();
  return res.status(403).json({ error: 'Teacher actions are only allowed from the server machine (or set ADMIN_KEY).' });
}

const wrap = (fn) => (req, res) => fn(req, res).catch((e) => { console.error(e); res.status(500).json({ error: e.message || 'Server error' }); });
const clamp = (v, lo, hi, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

/* ------------------------------ views ------------------------------------ */
const SECTIONS = [
  { key: 'mcq', letter: 'A', name: 'MCQ' },
  { key: 'coding', letter: 'B', name: 'Coding' },
  { key: 'subjective', letter: 'C', name: 'Subjective' },
];
const allQuestions = (exam) => SECTIONS.flatMap((s) => (exam.sections && exam.sections[s.key]) || []);

function publicQuestion(q) {
  const base = { id: q.id, section: q.section, type: q.type, topic: q.topic, text: q.text, text_hi: q.text_hi, difficulty: q.difficulty, bloom: q.bloom, marks: q.marks };
  if (q.type === 'mcq') return { ...base, options: q.options };
  if (q.type === 'coding') {
    return {
      ...base, title: q.title, function_name: q.function_name, params: q.params, starter: q.starter,
      examples: q.tests.filter((t) => !t.hidden).slice(0, 2).map((t) => ({ input: t.input, output: t.output })),
      hiddenCount: q.tests.filter((t) => t.hidden).length,
    };
  }
  return { ...base, word_limit: q.word_limit };
}

function publicExam(exam) {
  return {
    id: exam.id, title: exam.title, course: exam.course, duration: exam.duration, maxViolations: MAX_VIOLATIONS, runtimes,
    sections: SECTIONS.filter((s) => (exam.sections[s.key] || []).length).map((s) => ({ ...s, count: exam.sections[s.key].length })),
    questions: allQuestions(exam).map(publicQuestion),
  };
}

/* ------------------------------ health ----------------------------------- */
app.get('/api/health', (req, res) => res.json({ mode: mode(), model: mode() === 'claude' ? MODEL : null, runtimes }));

/* ------------------------------ teacher ---------------------------------- */
app.post('/api/exams', teacherOnly, upload.single('syllabus'), wrap(async (req, res) => {
  if (mode() !== 'claude') return res.status(503).json({ error: 'GEMINI_API_KEY (or OPENAI_API_KEY) is not set. Add it to the .env file and restart the server.' });
  if (!req.file) return res.status(400).json({ error: 'Syllabus PDF is required' });
  if (req.file.buffer.slice(0, 5).toString() !== '%PDF-') return res.status(400).json({ error: 'File is not a valid PDF' });

  let parsed;
  try { parsed = await pdfParse(req.file.buffer); } catch { return res.status(422).json({ error: 'Could not read this PDF (corrupt or password-protected).' }); }
  const text = (parsed.text || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const scanned = text.length < 300;

  const b = req.body;
  const config = {
    mcq: clamp(b.mcq, 0, 30, 10),
    coding: clamp(b.coding, 0, 5, 2),
    subjective: clamp(b.subjective, 0, 5, 1),
    difficulty: ['easy', 'medium', 'hard', 'adaptive'].includes(b.difficulty) ? b.difficulty : 'adaptive',
  };
  if (config.mcq + config.coding + config.subjective === 0) return res.status(400).json({ error: 'Choose at least one question' });

  const id = store.newId('exam');
  fs.writeFileSync(store.uploadPath(id), req.file.buffer);
  const exam = store.save('exams', {
    id,
    title: (b.title || 'Untitled exam').slice(0, 120),
    course: (b.course || '').slice(0, 120),
    duration: clamp(b.duration, 5, 300, 60),
    createdAt: new Date().toISOString(),
    config,
    syllabus: { filename: req.file.originalname, pages: parsed.numpages, chars: text.length, scanned, text },
    sections: { mcq: [], coding: [], subjective: [] },
    generation: Object.fromEntries(SECTIONS.map((s) => [s.key, config[s.key] ? 'pending' : 'skipped'])),
  });
  res.json({ id: exam.id, pages: parsed.numpages, chars: text.length, scanned, config, generation: exam.generation });
}));

app.post('/api/exams/:id/generate/:section', teacherOnly, wrap(async (req, res) => {
  const { id, section } = req.params;
  const exam = store.load('exams', id);
  if (!exam || !SECTIONS.some((s) => s.key === section)) return res.status(404).json({ error: 'Not found' });
  try {
    const questions = await generateSection(exam, section);
    store.update('exams', id, (e) => { e.sections[section] = questions; e.generation[section] = questions.length ? 'done' : 'skipped'; });
    res.json({ count: questions.length, verified: questions.filter((q) => q.verified).length });
  } catch (e) {
    store.update('exams', id, (x) => { x.generation[section] = 'error'; });
    throw e;
  }
}));

app.get('/api/exams', teacherOnly, (req, res) => {
  const attempts = store.list('attempts');
  const rows = store.list('exams')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((e) => ({
      id: e.id, title: e.title, course: e.course, createdAt: e.createdAt, duration: e.duration,
      counts: Object.fromEntries(SECTIONS.map((s) => [s.key, (e.sections[s.key] || []).length])),
      attempts: attempts.filter((a) => a.examId === e.id).length,
    }));
  res.json(rows);
});

app.get('/api/exams/:id/teacher', teacherOnly, (req, res) => {
  const exam = store.load('exams', req.params.id);
  if (!exam) return res.status(404).json({ error: 'Not found' });
  const { syllabus, ...rest } = exam;
  res.json({ ...rest, syllabus: { ...syllabus, text: undefined } });
});

app.get('/api/exams/:id/attempts', teacherOnly, (req, res) => {
  const rows = store.list('attempts')
    .filter((a) => a.examId === req.params.id)
    .map((a) => ({
      id: a.id, student: a.student, status: a.status, startedAt: a.startedAt, submittedAt: a.submittedAt,
      score: a.result ? a.result.total : null, max: a.result ? a.result.max : null,
      peakSuspicion: a.peakSuspicion || 0, violations: (a.events || []).filter((e) => e.severity === 'high').length, events: (a.events || []).length,
    }));
  res.json(rows);
});

app.get('/api/attempts/:id/report', teacherOnly, (req, res) => {
  const a = store.load('attempts', req.params.id);
  if (!a) return res.status(404).json({ error: 'Not found' });
  res.json(a);
});

/* ------------------------------ student ---------------------------------- */
app.get('/api/exams/:id/public', (req, res) => {
  const exam = store.load('exams', req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found' });
  if (Object.values(exam.generation).some((s) => s === 'pending' || s === 'running')) return res.status(409).json({ error: 'Exam is still being generated' });
  res.json(publicExam(exam));
});

app.post('/api/exams/:id/attempts', (req, res) => {
  const exam = store.load('exams', req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found' });
  const name = String(req.body.name || '').trim().slice(0, 80);
  const roll = String(req.body.roll || '').trim().slice(0, 40);
  if (!name || !roll) return res.status(400).json({ error: 'Name and roll number are required' });

  const existing = store.list('attempts').find((a) => a.examId === exam.id && a.student.roll.toLowerCase() === roll.toLowerCase());
  if (existing) {
    if (existing.status !== 'in_progress') return res.status(409).json({ error: 'This roll number has already submitted this exam.' });
    return res.json({ attempt: attemptView(existing), resumed: true });
  }
  const now = Date.now();
  const attempt = store.save('attempts', {
    id: store.newId('att'), examId: exam.id, student: { name, roll }, status: 'in_progress',
    startedAt: new Date(now).toISOString(), endsAt: new Date(now + exam.duration * 60000).toISOString(),
    answers: {}, events: [], peakSuspicion: 0,
  });
  res.json({ attempt: attemptView(attempt), resumed: false });
});

const attemptView = (a) => ({ id: a.id, student: a.student, status: a.status, endsAt: a.endsAt, answers: a.answers, serverNow: Date.now(), events: a.events.length });

function mergeAnswers(a, answers) {
  if (!answers || typeof answers !== 'object') return;
  for (const [qid, v] of Object.entries(answers)) {
    if (!/^[ABC]\d{1,2}$/.test(qid) || !v || typeof v !== 'object') continue;
    a.answers[qid] = {
      value: typeof v.value === 'string' || typeof v.value === 'number' ? v.value : null,
      language: ['python', 'javascript'].includes(v.language) ? v.language : undefined,
      marked: !!v.marked, visited: !!v.visited,
    };
    if (typeof a.answers[qid].value === 'string') a.answers[qid].value = a.answers[qid].value.slice(0, 20000);
  }
}
function mergeEvents(a, events, peak) {
  if (Array.isArray(events)) {
    for (const e of events.slice(0, 200)) {
      if (!e || typeof e.type !== 'string') continue;
      a.events.push({ type: e.type.slice(0, 40), severity: ['low', 'med', 'high'].includes(e.severity) ? e.severity : 'low', weight: Number(e.weight) || 0, t: Number(e.t) || Date.now(), detail: String(e.detail || '').slice(0, 120) });
    }
    a.events = a.events.slice(-1000);
  }
  if (Number.isFinite(peak)) a.peakSuspicion = Math.max(a.peakSuspicion || 0, Math.min(100, peak));
}

app.post('/api/attempts/:id/sync', (req, res) => {
  const a = store.update('attempts', req.params.id, (att) => {
    if (att.status !== 'in_progress') return;
    mergeAnswers(att, req.body.answers);
    mergeEvents(att, req.body.events, Number(req.body.peak));
  });
  if (!a) return res.status(404).json({ error: 'Attempt not found' });
  res.json({ status: a.status, serverNow: Date.now(), endsAt: a.endsAt, events: a.events.length });
});

app.post('/api/exams/:id/run', wrap(async (req, res) => {
  const exam = store.load('exams', req.params.id);
  const q = exam && (exam.sections.coding || []).find((x) => x.id === req.body.qid);
  if (!q) return res.status(404).json({ error: 'Question not found' });
  const language = req.body.language;
  const code = String(req.body.code || '');
  if (!['python', 'javascript'].includes(language)) return res.status(400).json({ error: 'Unsupported language' });
  if (!runtimes[language]) return res.status(400).json({ error: `${language} runtime is not available on the server` });
  if (code.length > 20000) return res.status(400).json({ error: 'Code is too long' });

  const tests = req.body.all ? q.tests : q.tests.filter((t) => !t.hidden);
  const out = await runTests({ language, code, fnName: q.function_name, tests, compare: q.compare });
  if (!out.ok) return res.json({ ok: false, error: out.error, stdout: out.stdout });
  const results = out.results.map((r, i) => {
    const t = tests[i];
    const base = { n: i + 1, hidden: t.hidden, passed: r.passed, status: r.status, ms: Math.round(r.ms * 100) / 100, error: t.hidden ? undefined : r.error };
    return t.hidden ? base : { ...base, input: t.input, expected: t.output, got: r.got };
  });
  res.json({ ok: true, results, passed: results.filter((r) => r.passed).length, total: results.length, memMB: out.memMB, stdout: out.stdout });
}));

async function gradeAttempt(exam, attempt) {
  const perQuestion = [];
  for (const q of allQuestions(exam)) {
    const ans = attempt.answers[q.id];
    const val = ans && ans.value;
    const row = { id: q.id, type: q.type, text: q.text, max: q.marks, score: 0, answered: val !== null && val !== undefined && val !== '' };
    if (q.type === 'mcq') {
      row.options = q.options; row.correct = q.answer; row.chosen = row.answered ? Number(val) : null; row.explanation = q.explanation;
      row.score = row.answered && Number(val) === q.answer ? q.marks : 0;
    } else if (q.type === 'coding') {
      row.title = q.title; row.code = row.answered ? String(val) : '';
      if (row.answered && String(val).trim()) {
        const out = await runTests({ language: ans.language || 'python', code: String(val), fnName: q.function_name, tests: q.tests, compare: q.compare });
        const passed = out.ok ? out.results.filter((r) => r.passed).length : 0;
        row.passed = passed; row.total = q.tests.length; row.error = out.ok ? undefined : out.error;
        row.score = Math.round((q.marks * passed) / q.tests.length * 2) / 2;
      } else { row.passed = 0; row.total = q.tests.length; }
    } else {
      row.answer = row.answered ? String(val) : '';
      const g = await gradeSubjective(exam, q, row.answer);
      Object.assign(row, { pending: !!g.pending, score: g.score, feedback: g.feedback, matched: g.matched, missed: g.missed, modelAnswer: q.model_answer });
    }
    perQuestion.push(row);
  }
  const sections = SECTIONS.map((s) => {
    const rows = perQuestion.filter((r) => r.id.startsWith(s.letter));
    return { ...s, score: rows.reduce((t, r) => t + r.score, 0), max: rows.reduce((t, r) => t + r.max, 0) };
  }).filter((s) => s.max);
  return { total: sections.reduce((t, s) => t + s.score, 0), max: sections.reduce((t, s) => t + s.max, 0), sections, perQuestion, pendingReview: perQuestion.some((r) => r.pending) };
}

const submitting = new Set();
app.post('/api/attempts/:id/submit', wrap(async (req, res) => {
  const id = req.params.id;
  const attempt = store.load('attempts', id);
  if (!attempt) return res.status(404).json({ error: 'Attempt not found' });
  if (attempt.status !== 'in_progress') return res.json({ result: attempt.result, status: attempt.status });
  if (submitting.has(id)) return res.status(409).json({ error: 'Already submitting' });
  submitting.add(id);
  try {
    store.update('attempts', id, (a) => { mergeAnswers(a, req.body.answers); mergeEvents(a, req.body.events, Number(req.body.peak)); });
    const fresh = store.load('attempts', id);
    const exam = store.load('exams', fresh.examId);
    const result = await gradeAttempt(exam, fresh);
    const reason = req.body.reason === 'violations' ? 'auto_submitted_violations' : req.body.reason === 'timeout' ? 'auto_submitted_timeout' : 'submitted';
    store.update('attempts', id, (a) => { a.status = reason; a.submittedAt = new Date().toISOString(); a.result = result; });
    const done = store.load('attempts', id);
    res.json({ result, status: done.status, proctoring: proctorSummary(done) });
  } finally {
    submitting.delete(id);
  }
}));

function proctorSummary(a) {
  const counts = {};
  (a.events || []).forEach((e) => { counts[e.type] = (counts[e.type] || 0) + 1; });
  return { peakSuspicion: a.peakSuspicion || 0, counts, total: (a.events || []).length, violations: (a.events || []).filter((e) => e.severity === 'high').length };
}

app.get('/api/attempts/:id/result', (req, res) => {
  const a = store.load('attempts', req.params.id);
  if (!a || !a.result) return res.status(404).json({ error: 'No result yet' });
  res.json({ result: a.result, status: a.status, proctoring: proctorSummary(a), student: a.student });
});

// Single-page app fallback (everything that is not /api or a static file)
app.get(/^\/(?!api\/|vendor\/).*/, (req, res, next) => {
  const index = path.join(DIST, 'index.html');
  if (!fs.existsSync(index)) return res.status(503).send('Frontend not built. Run: npm run build');
  res.sendFile(index);
});

app.listen(PORT, () => {
  console.log(`ExamAI Portal running on http://localhost:${PORT}`);
  console.log(mode() === 'claude' ? `AI: Gemini primary${process.env.OPENAI_API_KEY ? ' + OpenAI backup' : ''} (${MODEL})` : 'WARNING: GEMINI_API_KEY / OPENAI_API_KEY is not set. Exam generation and AI grading are disabled until you add it to .env');
  console.log(`Runtimes: python=${runtimes.python} javascript=${runtimes.javascript}`);
});
