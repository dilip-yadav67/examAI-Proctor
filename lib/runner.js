// Runs student code against test cases in a child process.
//
// Hidden expected outputs NEVER enter the child process: the harness only gets
// the inputs, writes what the function returned, and the server compares.
//
// NOTE: a child process with a timeout is NOT a real sandbox. Fine for a
// localhost college project; for production run this inside Docker/gVisor or
// use a judge service such as Judge0 / Piston.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pythonCmd = null;
for (const cmd of ['python3', 'python']) {
  try {
    const r = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
    if (r.status === 0 && /Python 3/.test(r.stdout + r.stderr)) {
      pythonCmd = cmd;
      break;
    }
  } catch {}
}
const runtimes = { python: !!pythonCmd, javascript: true };

const camel = (s) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());

function jsHarness(code, fnName, inputs) {
  return `const __fs = require('fs'); const __R = process.env.RESULT_FILE;
${code}
;(async () => {
  const __inputs = JSON.parse(${JSON.stringify(JSON.stringify(inputs))});
  let __fn;
  try { __fn = eval(${JSON.stringify(camel(fnName))}); if (typeof __fn !== 'function') throw 0; }
  catch (e) { __fs.appendFileSync(__R, JSON.stringify({ fatal: 'Function ${camel(fnName)}() not found. Keep the given function name.' }) + '\\n'); return; }
  for (const __args of __inputs) {
    const __t0 = process.hrtime.bigint();
    try {
      const __out = await __fn(...__args);
      const __ms = Number(process.hrtime.bigint() - __t0) / 1e6;
      __fs.appendFileSync(__R, JSON.stringify({ got: __out === undefined ? null : __out, ms: __ms }) + '\\n');
    } catch (e) {
      __fs.appendFileSync(__R, JSON.stringify({ error: String(e && e.message || e), ms: 0 }) + '\\n');
    }
  }
  __fs.appendFileSync(__R, JSON.stringify({ done: true, memMB: process.memoryUsage().rss / 1048576 }) + '\\n');
})();
`;
}

function pyHarness(code, fnName, inputs) {
  return `import json as __json, os as __os, time as __time, sys as __sys
__R = __os.environ['RESULT_FILE']
def __w(o):
    with open(__R, 'a') as f:
        f.write(__json.dumps(o, default=lambda x: sorted(x) if isinstance(x, (set, frozenset)) else list(x)) + '\\n')
${code}

def __main():
    __inputs = __json.loads(${JSON.stringify(JSON.stringify(inputs))})
    __fn = globals().get(${JSON.stringify(fnName)})
    if not callable(__fn):
        __w({'fatal': 'Function ${fnName}() not found. Keep the given function name.'})
        return
    for __args in __inputs:
        __t0 = __time.perf_counter()
        try:
            __out = __fn(*__args)
            __w({'got': __out, 'ms': (__time.perf_counter() - __t0) * 1000})
        except BaseException as e:
            __w({'error': type(e).__name__ + ': ' + str(e), 'ms': 0})
    mem = None
    try:
        import resource
        r = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        mem = r / 1048576 if __sys.platform == 'darwin' else r / 1024
    except Exception:
        pass
    __w({'done': True, 'memMB': mem})
__main()
`;
}

// Deep equality with float tolerance; "unordered" sorts arrays recursively.
function norm(v, unordered) {
  if (Array.isArray(v)) {
    const arr = v.map((x) => norm(x, unordered));
    return unordered ? arr.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)) : arr;
  }
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm(v[k], unordered)]));
  }
  return v;
}
function same(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
  }
  return a === b;
}
const equal = (got, want, mode) => same(norm(got, mode === 'unordered'), norm(want, mode === 'unordered'));

/**
 * @param {{language:'python'|'javascript', code:string, fnName:string, tests:{input:any[], output:any}[], compare?:string, timeoutMs?:number}} o
 * @returns {Promise<{ok:boolean, error?:string, results:any[], stdout:string, memMB:number|null}>}
 */
async function runTests({ language, code, fnName, tests, compare = 'exact', timeoutMs = 5000 }) {
  if (language === 'python' && !pythonCmd) {
    return { ok: false, error: 'Python 3 is not installed on the server.', results: [], stdout: '', memMB: null };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'examai-'));
  const resultFile = path.join(dir, 'result.jsonl');
  const inputs = tests.map((t) => t.input);
  const isPy = language === 'python';
  const src = path.join(dir, isPy ? 'main.py' : 'main.js');
  fs.writeFileSync(src, isPy ? pyHarness(code, fnName, inputs) : jsHarness(code, fnName, inputs));
  fs.writeFileSync(resultFile, '');

  const cmd = isPy ? pythonCmd : process.execPath;
  const args = isPy ? [src] : [src];
  const env = { RESULT_FILE: resultFile, PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, TEMP: dir, TMP: dir, PYTHONIOENCODING: 'utf-8' };

  let stdout = '', stderr = '', timedOut = false;
  await new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    const cap = (s, d) => (s.length < 8000 ? s + d.toString() : s);
    child.stdout.on('data', (d) => (stdout = cap(stdout, d)));
    child.stderr.on('data', (d) => (stderr = cap(stderr, d)));
    child.on('close', () => { clearTimeout(timer); resolve(); });
    child.on('error', (e) => { stderr += String(e); clearTimeout(timer); resolve(); });
  });

  const lines = fs.readFileSync(resultFile, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  fs.rmSync(dir, { recursive: true, force: true });

  const fatal = lines.find((l) => l.fatal);
  if (fatal) return { ok: false, error: fatal.fatal, results: [], stdout, memMB: null };
  const done = lines.find((l) => l.done);
  const perTest = lines.filter((l) => !l.done);

  if (!perTest.length && !timedOut) {
    // Syntax error or crash before any test ran
    const msg = stderr.trim().split('\n').slice(-4).join('\n') || 'Program crashed before running tests.';
    return { ok: false, error: msg.replace(/\/tmp\/examai-[^/]+\//g, ''), results: [], stdout, memMB: null };
  }

  const results = tests.map((t, i) => {
    const r = perTest[i];
    if (!r) return { passed: false, status: 'TLE', error: 'Time limit exceeded', ms: timeoutMs };
    if (r.error) return { passed: false, status: 'RE', error: r.error, ms: r.ms };
    const passed = equal(r.got, t.output, compare);
    return { passed, status: passed ? 'AC' : 'WA', got: r.got, ms: r.ms };
  });
  return { ok: true, results, stdout: stdout.slice(0, 2000), memMB: done && done.memMB != null ? Math.round(done.memMB * 10) / 10 : null, timedOut };
}

module.exports = { runTests, runtimes, camel, equal };
