// What the sidebar needs to list the Today page, and where the page links out to. The sidebar itself (and the
// landing page) is wired by whoever owns components/Sidebar.tsx: `icon(TODAY_NAV.symbol, TODAY_NAV.glyph)`.
import { t } from '@/i18n';

export const TODAY_NAV = {
  href: '/today',
  /** Material Symbols name (material3). */
  symbol: 'today',
  /** The board-v2 glyph. */
  glyph: '◷',
  get label(): string {
    return t('Today');
  },
};

/** "See details" under today's spend: the Cost page. */
export const COST_HREF = '/cost';
