import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';

// ---------- small helpers ----------
export const pad = (n) => String(n).padStart(2, '0');
export const clock = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
};
export const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
export const fmtDate = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

/** Renders AI/student text safely: `code` spans and line breaks, no innerHTML. */
export function Rich({ text }) {
  const lines = String(text ?? '').split('\n');
  return lines.map((line, i) => (
    <span key={i}>
      {line.split(/(`[^`]+`)/g).map((part, j) => (part.startsWith('`') && part.endsWith('`') && part.length > 2 ? <code key={j}>{part.slice(1, -1)}</code> : part))}
      {i < lines.length - 1 && <br />}
    </span>
  ));
}

export function Logo() {
  return (
    <div className="brand">
      <svg className="logo" viewBox="0 0 40 40">
        <circle cx="20" cy="20" r="17" fill="none" stroke="#7c8cff" strokeWidth="2" />
        <circle cx="20" cy="20" r="11" fill="none" stroke="#7c8cff" strokeWidth="1.2" strokeDasharray="3 3" />
        <text x="20" y="24.5" textAnchor="middle" fontSize="12" fontWeight="700" fill="#cfd6ff" fontFamily="Inter,Arial">AI</text>
      </svg>
      <span>ExamAI<br />Portal</span>
    </div>
  );
}

// ---------- toasts + modal ----------
const UICtx = createContext(null);
export const useUI = () => useContext(UICtx);

export function UIProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const [modal, setModal] = useState(null);
  const idRef = useRef(0);

  const toast = useCallback((msg, kind = 'info', ms = 4500) => {
    const id = ++idRef.current;
    setToasts((t) => [...t, { id, msg, kind, out: false }]);
    setTimeout(() => setToasts((t) => t.map((x) => (x.id === id ? { ...x, out: true } : x))), ms);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ms + 400);
  }, []);

  /** showModal({title, body, actions:[{label, value, cls}]}) -> Promise<value> */
  const showModal = useCallback((cfg) => new Promise((resolve) => setModal({ ...cfg, resolve })), []);
  const closeModal = useCallback(() => setModal(null), []);

  const value = useMemo(() => ({ toast, showModal, closeModal }), [toast, showModal, closeModal]);
  return (
    <UICtx.Provider value={value}>
      {children}
      {modal && (
        <div className="modal-backdrop">
          <div className="modal card">
            <h3>{modal.title}</h3>
            <div className="modal-body">{modal.body}</div>
            <div className="modal-actions">
              {modal.actions.map((a) => (
                <button key={a.label} className={`btn ${a.cls || ''}`} onClick={() => { setModal(null); modal.resolve(a.value); }}>{a.label}</button>
              ))}
            </div>
          </div>
        </div>
      )}
      <div id="toasts">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind} ${t.out ? 'out' : ''}`}>{t.msg}</div>)}</div>
    </UICtx.Provider>
  );
}
