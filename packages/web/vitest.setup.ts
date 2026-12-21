import '@testing-library/jest-dom/vitest';

import { setLang } from './src/i18n';

// The suites run in English (the default ui.lang); src/i18n/*.test.ts* switch to Chinese and back themselves.
setLang('en', false);
