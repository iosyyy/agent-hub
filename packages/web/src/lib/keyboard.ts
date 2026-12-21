import { lazyRows, t } from '@/i18n';
// Keyboard shortcuts as a pure function of (state, key event) -> (action, next state), so they can be unit tested
// without a DOM. The page frame (features/keyboard) feeds window keydown events in and performs the actions.

export type KeyAction =
  | 'palette'
  | 'help'
  | 'new'
  | 'filter'
  | 'escape'
  | 'next'
  | 'prev'
  | 'open'
  | 'left'
  | 'right'
  | 'go-board'
  | 'go-list'
  | 'go-prs'
  | 'go-timeline'
  | 'go-inbox';

export type KeyState = { g: number };
export const KEY_IDLE: KeyState = { g: 0 };
/** How long a pressed G waits for its second key. */
export const CHORD_MS = 1200;

export type KeyInput = {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  /** The event happens while typing in a field (input, textarea, select, contenteditable, md-* text field). */
  typing?: boolean;
  /** Something modal is open (dialog, palette, popover): only Esc and ⌘K are ours. */
  modal?: boolean;
  now: number;
};

const GO: Record<string, KeyAction> = {
  b: 'go-board',
  l: 'go-list',
  p: 'go-prs',
  t: 'go-timeline',
  i: 'go-inbox',
};

export function resolveKey(
  state: KeyState,
  e: KeyInput,
): { action: KeyAction | null; state: KeyState } {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if ((e.metaKey || e.ctrlKey) && k === 'k' && !e.altKey)
    return { action: 'palette', state: KEY_IDLE };
  if (e.key === 'Escape') return { action: 'escape', state: KEY_IDLE };
  if (e.typing || e.modal || e.metaKey || e.ctrlKey || e.altKey)
    return { action: null, state: KEY_IDLE };
  if (state.g && e.now - state.g <= CHORD_MS) {
    return { action: GO[k] ?? null, state: KEY_IDLE };
  }
  if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight'))
    return { action: e.key === 'ArrowLeft' ? 'left' : 'right', state: KEY_IDLE };
  if (e.key === '?' || (e.shiftKey && k === '/')) return { action: 'help', state: KEY_IDLE };
  switch (k) {
    case 'g':
      return { action: null, state: { g: e.now } };
    case 'c':
      return { action: 'new', state: KEY_IDLE };
    case '/':
      return { action: 'filter', state: KEY_IDLE };
    case 'j':
      return { action: 'next', state: KEY_IDLE };
    case 'k':
      return { action: 'prev', state: KEY_IDLE };
    case 'Enter':
      return { action: 'open', state: KEY_IDLE };
    default:
      return { action: null, state: KEY_IDLE };
  }
}

/** True while the user types into something (shortcuts must not fire). */
export function isTypingTarget(tv: EventTarget | null): boolean {
  const el = tv as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable) return true;
  return (
    /^MD-(OUTLINED|FILLED)-(TEXT-FIELD|SELECT)$/.test(el.tagName) ||
    el.tagName === 'MD-SELECT-OPTION'
  );
}

/** The next / previous focusable card (or list row) in DOM order, wrapping at neither end. */
export function stepFocus<T>(items: T[], current: T | null, dir: 1 | -1): T | null {
  if (!items.length) return null;
  const n = current === null ? -1 : items.indexOf(current);
  if (n < 0) return dir === 1 ? items[0]! : items[items.length - 1]!;
  return items[Math.max(0, Math.min(items.length - 1, n + dir))]!;
}

export const SHORTCUTS: Array<{ group: string; rows: ReadonlyArray<[string, string[]]> }> = [
  {
    get group() {
      return t('Global');
    },
    rows: lazyRows<[string, string[]]>([
      [() => t('Command palette / search'), ['⌘', 'K']],
      [() => t('Filter the board'), ['/']],
      [() => t('New task'), ['C']],
      [() => t('This list of shortcuts'), ['?']],
      [() => t('Close the panel or dialog'), ['Esc']],
    ]),
  },
  {
    get group() {
      return t('Go to (press G first)');
    },
    rows: lazyRows<[string, string[]]>([
      [() => t('Board'), ['G', 'B']],
      [() => t('List'), ['G', 'L']],
      [() => t('PRs & CI'), ['G', 'P']],
      [() => t('Timeline'), ['G', 'T']],
      [() => t('Unsorted'), ['G', 'I']],
    ]),
  },
  {
    get group() {
      return t('Cards');
    },
    rows: lazyRows<[string, string[]]>([
      [() => t('Next / previous'), ['J', 'K']],
      [() => t('Open the selected card'), ['↵']],
      [() => t('Move one column left / right'), ['⇧', '← / →']],
    ]),
  },
  {
    get group() {
      return t('Drag and drop');
    },
    rows: lazyRows<[string, string[]]>([
      [() => t('Drag a card to another column = place it there by hand'), () => [t('drag')]],
      [() => t('Back to automatic: "Follow automatic" in the side panel'), ['—']],
    ]),
  },
];
