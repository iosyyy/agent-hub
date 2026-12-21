// The top bar's ≡ (Jira's sidebar toggle). Wide screens: fold or unfold the left nav and remember it. Narrow screens
// and the full-width pages (requirement, task) that fold the nav by themselves: slide the nav in over the page.
export const NAV_TOGGLE = 'agent-hub:nav-toggle';
const KEY = 'agent-hub.nav.collapsed';

export function readCollapsed(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function writeCollapsed(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* private mode: the fold lasts for this visit */
  }
}

/** What a click on ≡ does: `overlay` slides the nav in, `fold` flips the remembered fold. */
export function navAction(width: number, pageFolds: boolean): 'overlay' | 'fold' {
  return width <= 760 || pageFolds ? 'overlay' : 'fold';
}
