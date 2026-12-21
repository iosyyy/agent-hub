import { fireEvent, screen } from '@testing-library/react';

import { renderUi, stubApi } from '../workspace-tabs/test-utils';
import { checkPreview, PreviewTab } from './PreviewTab';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const APP = 'http://127.0.0.1:18800';
const dev = (preview_url: string | null, url: string | null = null) => ({
  state: 'running',
  port: 18930,
  url,
  preview_url,
  error: null,
});

describe('checkPreview', () => {
  it('accepts only an absolute http URL on 127.0.0.1 / localhost with a port, on another origin than the app', () => {
    expect(checkPreview(dev('http://127.0.0.1:18826/'), APP)).toEqual({
      src: 'http://127.0.0.1:18826/',
    });
    expect(checkPreview(dev(null, 'http://localhost:5173'), APP)).toEqual({
      src: 'http://localhost:5173/',
    });
    for (const bad of [
      'https://evil.example/',
      'http://192.168.1.5:3000/',
      'http://127.0.0.1/',
      '/preview/',
      'javascript:alert(1)',
      'http://127.0.0.1:18800/x',
      'https://127.0.0.1:18830/',
    ]) {
      const r = checkPreview(dev(bad), APP);
      expect(r.src, bad).toBe('');
      expect(r.why, bad).toBeTruthy();
    }
    expect(checkPreview(dev('http://127.0.0.1:18800/x'), APP).why).toContain('shares the board origin');
  });
});

describe('PreviewTab', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('frames an accepted preview in a sandbox and switches device widths', async () => {
    stubApi({
      'GET /api/v2/workspaces/w_r_hub12a/dev': { dev: dev('http://127.0.0.1:18826/') },
      'GET /api/v2/repos/agent-hub': { name: 'agent-hub' },
    });
    const { container } = renderUi(<PreviewTab issueId="i" workspaceId="w_r_hub12a" />);
    const frame = (await screen.findByTitle('dev preview')) as HTMLIFrameElement;
    expect(frame).toHaveAttribute('src', 'http://127.0.0.1:18826/');
    expect(frame).toHaveAttribute(
      'sandbox',
      'allow-scripts allow-forms allow-popups allow-same-origin',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Phone 390' }));
    expect(frame.style.width).toBe('390px');
    expect(container.querySelector('a.btn')).toHaveAttribute('href', 'http://127.0.0.1:18826/');
  });

  it('shows a note instead of a frame for a URL it does not trust', async () => {
    stubApi({
      'GET /api/v2/workspaces/w_r_hub12a/dev': { dev: dev('https://evil.example/') },
      'GET /api/v2/repos/agent-hub': { name: 'agent-hub' },
    });
    const { container } = renderUi(<PreviewTab issueId="i" workspaceId="w_r_hub12a" />);
    await screen.findByText(/no preview here/);
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('a.btn')).toBeNull();
  });
});
