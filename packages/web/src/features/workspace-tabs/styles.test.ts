// The workspace CSS is the drafts' CSS: the build copies the <style id="ws-css"> block of each draft verbatim.
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../../../..');
const block = (draft: string) => {
  const html = readFileSync(path.join(root, 'design', draft), 'utf8');
  const m = html.match(/<style id="ws-css">\n([\s\S]*?)<\/style>/);
  if (!m) throw new Error(`no ws-css block in ${draft}`);
  return m[1]!;
};
const inner = (file: string, opener: string) => {
  const css = readFileSync(path.join(import.meta.dirname, file), 'utf8');
  const i = css.indexOf(opener);
  expect(i).toBeGreaterThan(0);
  expect(css.slice(0, i)).toContain('/* prettier-ignore */');
  return css.slice(i + opener.length, css.lastIndexOf('}'));
};

describe('workspace CSS follows the drafts', () => {
  it('board-v2: workspace-v2.css = design/v2-workspace.html ws-css, scoped to the skin', () => {
    expect(inner('workspace-v2.css', ":root[data-skin='board-v2']{\n")).toBe(
      block('v2-workspace.html'),
    );
  });

  it('material3: workspace-m3.css = design/m3-workspace.html ws-css', () => {
    const body = inner('workspace-m3.css', '@media all{\n');
    expect(body).toBe(block('m3-workspace.html'));
    for (const line of body
      .split('\n')
      .filter((l) => l.includes('{') && !l.startsWith('@') && !l.startsWith('/*'))) {
      expect(line.startsWith('[data-skin=material3]') || line.startsWith('@')).toBe(true);
    }
  });
});
