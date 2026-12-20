import { anyDialogOpen } from './AppShell';

describe('shell Esc: any dialog open', () => {
  afterEach(() => document.body.replaceChildren());
  it('sees a board-v2 modal, an open md-dialog, and ignores popovers and closed dialogs', () => {
    expect(anyDialogOpen()).toBe(false);
    document.body.innerHTML = '<div class="pal pop" role="dialog"></div><md-dialog></md-dialog>';
    expect(anyDialogOpen()).toBe(false);
    document.body.innerHTML = '<div class="dlg" role="dialog" aria-modal="true"></div>';
    expect(anyDialogOpen()).toBe(true);
    document.body.innerHTML = '<md-dialog open></md-dialog>';
    expect(anyDialogOpen()).toBe(true);
  });
});
