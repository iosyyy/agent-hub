// Theme follows the system until the user picks one; the pick is kept in this browser.
import { pref, setPref } from './store.js';

const ORDER = ['auto', 'light', 'dark'];
const LABEL = { auto: '跟随系统', light: '浅色', dark: '深色' };
let theme = pref('theme', 'auto');

export function applyTheme(btn) {
  if (theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  if (btn) {
    btn.title = `明暗：${LABEL[theme]}（点一下切换）`;
    btn.setAttribute('aria-label', btn.title);
    btn.dataset.mode = theme;
  }
}

export function cycleTheme(btn) {
  theme = ORDER[(ORDER.indexOf(theme) + 1) % ORDER.length];
  setPref('theme', theme);
  applyTheme(btn);
}

export const themeLabel = () => LABEL[theme];
