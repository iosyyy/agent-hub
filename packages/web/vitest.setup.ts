import '@testing-library/jest-dom/vitest';

import { setLang } from './src/i18n';

// The suites run in English (the default ui.lang); src/i18n/*.test.ts* switch to Chinese and back themselves.
setLang('en', false);

// Saved board choices (agent-hub.board.prefs) and other browser storage never leak from one test into the next.
import { beforeEach as _beforeEachStorage } from 'vitest';
_beforeEachStorage(() => {
  try {
    localStorage.clear();
  } catch {
    /* no storage in this environment */
  }
});
