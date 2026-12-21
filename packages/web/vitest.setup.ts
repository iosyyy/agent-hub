import '@testing-library/jest-dom/vitest';

import { setLang } from './src/i18n';

// The component suites were written against the Chinese UI; they run with ui.lang = zh. src/i18n/*.test.ts* cover
// English (the default) and switch languages themselves.
setLang('zh', false);
