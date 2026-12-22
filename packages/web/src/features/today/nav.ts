// What the sidebar needs to list the Today page, and where the page links out to.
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

/** "See details" under today's spend: the Spend page. */
export const COST_HREF = '/spend';
