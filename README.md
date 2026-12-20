# ExamAI Portal

Syllabus PDF upload karo → AI turant MCQ, coding aur subjective questions banata hai → students AI-proctored dark exam UI mein exam dete hain → auto grading + proctoring report.

## Run

```bash
npm install                 # dependencies install + React frontend build (dist/) apne aap
cp .env.example .env        # GEMINI_API_KEY daalo (primary) aur OPENAI_API_KEY (backup); key ke bina generation band rehta hai
npm start                   # http://localhost:3000
```

Frontend development ke liye: `npm run dev:server` aur alag terminal mein `npm run dev:client` (hot reload, http://localhost:5173). Production build: `npm run build`.

Python 3 install ho to coding questions Python mein bhi chalte hain (JavaScript hamesha chalta hai).

**Teacher flow:** `http://localhost:3000` → PDF drop → counts/difficulty choose → *Generate*. Link student ko do (`http://<your-LAN-IP>:3000/?exam=…`).
**Student flow:** link → name + roll → camera allow → fullscreen exam. Page reload / network drop par answers bachte hain; same roll number se wapas aane par attempt resume hota hai.

## Kya-kya hai

| Feature | Kaise kaam karta hai |
|---|---|
| Syllabus → questions | PDF text `pdf-parse` se nikalta hai (scanned PDF ho to Claude pages ko directly padhta hai). MCQ / coding / subjective **parallel** generate hote hain, forced tool-call se structured JSON. |
| Coding questions auto-verified | AI har problem ke saath reference solution deta hai. Server use sabhi test cases par chalata hai: galat expected output ko solution ke output se theek karta hai, aur jis problem ke >30% tests mismatch ho use hata deta hai. |
| Code runner | Server-side child process (Python / Node), 5s timeout. Hidden tests ke expected outputs student ke code process tak kabhi nahi pahunchte. |
| AI proctoring | Browser mein on-device: face-api.js (face count, head turn), camera-covered (luminance), noise (Web Audio), tab switch / focus loss / fullscreen exit / copy-paste / devtools shortcuts. **Video/audio upload nahi hota**, sirf event records (type, time, severity). |
| Suspicion score | Har event ka weight, 5-minute time-constant se fade hota hai. `<20` Normal, `20–50` Elevated, `>50` High. |
| Auto-submit | `MAX_VIOLATIONS` (default 5) serious violations ya timer 0 par. |
| Grading | MCQ + coding server par; subjective ko Claude rubric ke against grade karta hai (partial marks + feedback). Agar AI grading fail ho to score invent nahi hota: answer "Pending review" mark hota hai. |
| UI extras | Adaptive-next recommendation, Bloom level tags, EN/HI toggle (Hindi question text AI generate karta hai), font size, text-to-speech, offline-safe autosave. |
| Teacher view | Exams list, attempts table, har attempt ka proctor log. |

Teacher endpoints (answers, hidden tests, results) sirf server machine se chalte hain; remote teacher ke liye `.env` mein `ADMIN_KEY` set karo.

## Structure

```
server.js                    Express API (exams, attempts, run, submit, results) + serves dist/
lib/generator.js             Claude prompts + tool schemas, validation, test-case verification, grading
lib/runner.js                Code execution harness + output comparison
lib/store.js                 JSON-file storage (data/)
client/                      React + Vite frontend
  src/teacher/TeacherApp.jsx   PDF upload, generation progress, exam list, results, proctor log
  src/student/Entry.jsx        Rules, camera/mic/fullscreen checks, start/resume
  src/student/ExamPage.jsx     Exam UI: timer, palette, questions, editor, autosave, submit
  src/student/CodeEditor.jsx   CodeMirror 6 (lazy-loaded)
  src/student/Result.jsx       Score, proctoring summary, answer review
  src/proctor.js               Proctoring signals, event log, suspicion score
  src/i18n.jsx, src/ui.jsx     EN/HI strings, toasts, modal, helpers
```

## Honest limitations (resume / viva mein yeh bol sakte ho)

- **Code runner sandbox nahi hai.** Child process + timeout localhost ya college project ke liye theek hai; production mein Docker/gVisor ya Judge0/Piston use karo.
- **"Face Detected", "Face Verified" nahi.** Identity verification (ID photo se face match) abhi nahi hai — next step: `face-api` recognition model se enrolment photo vs live frame.
- Head-turn sirf left/right (yaw) pakadta hai; neeche phone dekhna (pitch) nahi.
- Proctoring client-side hai, isliye tech-savvy student ise bypass kar sakta hai; server sirf client ke bheje events par bharosa karta hai. Flags reviewer ke liye signal hain, verdict nahi.
- Auth nahi hai (name + roll number). JSON-file storage — production ke liye PostgreSQL + login (JWT/OAuth).
- Adaptive sirf *recommendation + tags* hai; difficulty real-time answers ke hisaab se nahi badalti.

## Next steps jo project ko aur strong banayenge

1. Student login + teacher accounts, PostgreSQL.
2. Question bank: generated questions save/edit/approve karne ka teacher review step.
3. Real adaptive testing (IRT / simple up-down difficulty) — ek-ek question server se serve karo.
4. Plagiarism check on subjective + code similarity (MOSS-style).
5. Docker-based judge for code, WebSocket live monitor for invigilator.
