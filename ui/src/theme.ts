// Dark or light. index.html sets it before the first paint; this only changes it.

import { useSyncExternalStore } from 'react';

export type Theme = 'dark' | 'light';

const listeners = new Set<() => void>();
const read = (): Theme => (document.documentElement.dataset['theme'] === 'light' ? 'light' : 'dark');

function change(theme: Theme): void {
  document.documentElement.dataset['theme'] = theme;
  try {
    localStorage.setItem('mats.theme', theme);
  } catch {
    // The choice then lasts until the page closes.
  }
  listeners.forEach((tell) => tell());
}

export function useTheme(): [Theme, (theme: Theme) => void] {
  const theme = useSyncExternalStore((tell) => {
    listeners.add(tell);
    return () => listeners.delete(tell);
  }, read);
  return [theme, change];
}
