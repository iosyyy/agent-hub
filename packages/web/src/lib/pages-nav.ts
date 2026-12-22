// Navigation entries of the Setup check and Usage pages (label, href, icon), for whoever draws the sidebar and the
// settings page: `icon.symbol` is the Material Symbols name (material3), `icon.glyph` the board-v2 character.
import { t } from '@/i18n';

export type PageNav = {
  href: string;
  label: string;
  icon: { symbol: string; glyph: string; color: string };
  /** True when `path` (usePathname) is this page. */
  active: (path: string) => boolean;
};

export const USAGE_NAV: PageNav = {
  href: '/usage',
  get label() {
    return t('Usage');
  },
  icon: { symbol: 'bar_chart', glyph: '▥', color: 'transparent' },
  active: (path) => path === '/usage' || path === '/spend',
};

export const SETUP_NAV: PageNav = {
  href: '/setup',
  get label() {
    return t('Setup check');
  },
  icon: { symbol: 'fact_check', glyph: '✓', color: 'transparent' },
  active: (path) => path === '/setup',
};

export const EXTRA_NAV: readonly PageNav[] = [USAGE_NAV, SETUP_NAV];
