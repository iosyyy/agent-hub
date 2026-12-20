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

const GO: Record<string, KeyAction> = { b: 'go-board', l: 'go-list', p: 'go-prs', t: 'go-timeline', i: 'go-inbox' };

export function resolveKey(state: KeyState, e: KeyInput): { action: KeyAction | null; state: KeyState } {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if ((e.metaKey || e.ctrlKey) && k === 'k' && !e.altKey) return { action: 'palette', state: KEY_IDLE };
  if (e.key === 'Escape') return { action: 'escape', state: KEY_IDLE };
  if (e.typing || e.modal || e.metaKey || e.ctrlKey || e.altKey) return { action: null, state: KEY_IDLE };
  if (state.g && e.now - state.g <= CHORD_MS) {
    return { action: GO[k] ?? null, state: KEY_IDLE };
  }
  if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return { action: e.key === 'ArrowLeft' ? 'left' : 'right', state: KEY_IDLE };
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
export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable) return true;
  return /^MD-(OUTLINED|FILLED)-(TEXT-FIELD|SELECT)$/.test(el.tagName) || el.tagName === 'MD-SELECT-OPTION';
}

/** The next / previous focusable card (or list row) in DOM order, wrapping at neither end. */
export function stepFocus<T>(items: T[], current: T | null, dir: 1 | -1): T | null {
  if (!items.length) return null;
  const n = current === null ? -1 : items.indexOf(current);
  if (n < 0) return dir === 1 ? items[0]! : items[items.length - 1]!;
  return items[Math.max(0, Math.min(items.length - 1, n + dir))]!;
}

export const SHORTCUTS: Array<{ group: string; rows: Array<[string, string[]]> }> = [
  {
    group: '全局',
    rows: [
      ['命令面板 / 搜索', ['⌘', 'K']],
      ['筛选看板', ['/']],
      ['新建任务', ['C']],
      ['这份快捷键', ['?']],
      ['关闭面板或弹窗', ['Esc']],
    ],
  },
  {
    group: '跳转（先按 G）',
    rows: [
      ['看板', ['G', 'B']],
      ['列表', ['G', 'L']],
      ['PR 与 CI', ['G', 'P']],
      ['时间线', ['G', 'T']],
      ['未归类', ['G', 'I']],
    ],
  },
  {
    group: '卡片',
    rows: [
      ['下一张 / 上一张', ['J', 'K']],
      ['打开选中的卡片', ['↵']],
      ['移到左边 / 右边一列', ['⇧', '← / →']],
    ],
  },
  {
    group: '拖拽',
    rows: [
      ['把卡片拖到另一列 = 手动放到那一列', ['拖']],
      ['放回自动：侧栏「跟随自动」', ['—']],
    ],
  },
];
