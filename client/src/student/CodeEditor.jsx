import { useMemo } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { python } from '@codemirror/lang-python';
import { javascript } from '@codemirror/lang-javascript';
import { oneDark } from '@codemirror/theme-one-dark';

// Loaded lazily so the editor bundle is only fetched when a coding question is opened.
export default function CodeEditor({ lang, value, onChange }) {
  const extensions = useMemo(() => [lang === 'python' ? python() : javascript()], [lang]);
  return (
    <CodeMirror
      value={value}
      height="280px"
      theme={oneDark}
      extensions={extensions}
      onChange={onChange}
      basicSetup={{ lineNumbers: true, foldGutter: false, highlightActiveLine: true, autocompletion: false }}
    />
  );
}
