import { createContext, useContext, useEffect, useMemo, useState } from 'react';

const STR = {
  en: {
    previous: 'Previous Question', clear: 'Clear Response', mark: 'Mark for Review', unmark: 'Marked for Review', saveNext: 'Save & Next Question',
    finish: 'Finish Exam', problem: 'Problem Statement', exIn: 'Example Input', exOut: 'Output', workspace: 'Coding Workspace', console: 'Console',
    run: 'Run Test Cases', submitCode: 'Submit Code', proctoring: 'AI Proctoring Active', palette: 'Question Navigation Palette', access: 'Accessibility',
    fontSize: 'Font Size', language: 'Language', tts: 'Text-to-Speech', answered: 'Answered', marked: 'Marked for Review', next: 'Adaptive Next Recommendation',
    notVisited: 'Not Visited', yourAnswer: 'Your answer', typeHere: 'Type your answer here…', words: 'words', question: 'Question', of: 'of', points: 'Marks',
  },
  hi: {
    previous: 'पिछला प्रश्न', clear: 'उत्तर मिटाएँ', mark: 'रिव्यू के लिए चिह्नित करें', unmark: 'रिव्यू के लिए चिह्नित', saveNext: 'सेव करें और अगला',
    finish: 'परीक्षा समाप्त करें', problem: 'समस्या विवरण', exIn: 'उदाहरण इनपुट', exOut: 'आउटपुट', workspace: 'कोडिंग वर्कस्पेस', console: 'कंसोल',
    run: 'टेस्ट केस चलाएँ', submitCode: 'कोड सबमिट करें', proctoring: 'AI प्रॉक्टरिंग चालू', palette: 'प्रश्न नेविगेशन पैलेट', access: 'सुगम्यता',
    fontSize: 'फ़ॉन्ट आकार', language: 'भाषा', tts: 'बोलकर सुनाएँ', answered: 'उत्तर दिया', marked: 'रिव्यू के लिए चिह्नित', next: 'अगला सुझाया गया प्रश्न',
    notVisited: 'देखा नहीं', yourAnswer: 'आपका उत्तर', typeHere: 'अपना उत्तर यहाँ लिखें…', words: 'शब्द', question: 'प्रश्न', of: 'में से', points: 'अंक',
  },
};

const Ctx = createContext(null);

export function I18nProvider({ children }) {
  const [lang, setLang] = useState('en');
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  const value = useMemo(() => ({ lang, setLang, t: (k) => STR[lang][k] || STR.en[k] || k }), [lang]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useI18n = () => useContext(Ctx);
