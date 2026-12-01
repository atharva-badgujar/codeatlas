import { createContext, useCallback, useContext, useEffect, useState } from 'react';

export const ThemeContext = createContext('light');
export const useTheme = () => useContext(ThemeContext);

const KEY = 'codeatlas-theme';
const read = () => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null; // storage can be blocked; the system preference still works
  }
};
const systemDark = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;

/** Follows the system theme until the person picks one; the choice is remembered. */
export function useThemeState() {
  const [pref, setPref] = useState(read);
  const [system, setSystem] = useState(() => (systemDark() ? 'dark' : 'light'));

  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => setSystem(mq.matches ? 'dark' : 'light');
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);

  const resolved = pref ?? system;
  useEffect(() => {
    const root = document.documentElement;
    if (pref) root.dataset.theme = pref;
    else delete root.dataset.theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved === 'dark' ? '#0d1218' : '#f6f7f9');
  }, [pref, resolved]);

  const toggle = useCallback(() => {
    const next = resolved === 'dark' ? 'light' : 'dark';
    setPref(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      /* not remembered, still applied */
    }
  }, [resolved]);
  return { resolved, toggle };
}
