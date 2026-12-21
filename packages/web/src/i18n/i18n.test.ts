// The dictionary and the language switch: every Chinese entry keeps its key's placeholders and is used by the code,
// no Chinese literal is left in src/ outside the dictionary (tests and fixtures excepted), English is the default.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';

import { getLang, lazyRows, type MsgKey, normLang, setLang, t, tn } from './index';
import { zh } from './zh';

const SRC = join(import.meta.dirname, '..');
const HAN = /[\u4e00-\u9fff]/;
const PH = /\{(\w+)\}/g;

function files(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else out.push(p);
  }
  return out;
}

const all = files(SRC);
const isTestOrFixture = (p: string) =>
  /\.test\.tsx?$/.test(p) ||
  /test-fixture|test-utils/.test(p) ||
  relative(SRC, p).startsWith('fixtures');

/** String literals, template text and JSX text with Chinese in a TS / TSX file (comments are not literals). */
function chineseLiterals(path: string): string[] {
  const src = readFileSync(path, 'utf8');
  const sf = ts.createSourceFile(
    path,
    src,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (
      (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isJsxText(n)) &&
      HAN.test(n.text)
    )
      out.push(n.text.trim());
    if (ts.isTemplateExpression(n))
      [n.head, ...n.templateSpans.map((s) => s.literal)].forEach(
        (p) => HAN.test(p.text) && out.push(p.text),
      );
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe('dictionary', () => {
  it('keeps the placeholders of every English key and has no empty or English-only entries', () => {
    for (const [en, cn] of Object.entries(zh)) {
      expect([...cn.matchAll(PH)].map((m) => m[1]).sort(), en).toEqual(
        [...en.matchAll(PH)].map((m) => m[1]).sort(),
      );
      expect(HAN.test(en), en).toBe(false);
      expect(cn.length, en).toBeGreaterThan(0);
    }
  });

  it('has no unused entries', () => {
    const code = all
      .filter((p) => /\.(ts|tsx)$/.test(p) && !p.endsWith('zh.ts') && !isTestOrFixture(p))
      .map((p) => readFileSync(p, 'utf8'))
      .join('\n');
    const single = (k: string) => `'${k.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
    const double = (k: string) => JSON.stringify(k);
    const unused = Object.keys(zh).filter((k) => !code.includes(single(k)) && !code.includes(double(k)));
    expect(unused).toEqual([]);
  });

  it('leaves no Chinese literal in src outside the dictionary (tests and fixtures excepted)', () => {
    const left: string[] = [];
    for (const p of all) {
      const rel = relative(SRC, p);
      if (rel.startsWith('i18n') || isTestOrFixture(p)) continue;
      if (/\.(ts|tsx)$/.test(p))
        for (const s of chineseLiterals(p)) left.push(`${rel}: ${s.slice(0, 40)}`);
      if (p.endsWith('.css')) {
        for (const m of readFileSync(p, 'utf8').matchAll(/content\s*:\s*(['"])(.*?)\1/g))
          if (HAN.test(m[2]!)) left.push(`${rel}: content ${m[2]}`);
      }
    }
    expect(left).toEqual([]);
  });
});

describe('language', () => {
  afterEach(() => setLang('zh', false)); // the other suites run in Chinese (vitest.setup.ts)

  it('is English by default and switches to Chinese', () => {
    setLang('en', false);
    expect(getLang()).toBe('en');
    expect(t('Doc not found')).toBe('Doc not found');
    expect(t('Open {v0}', { v0: 'HUB-1' })).toBe('Open HUB-1');
    setLang('zh', false);
    expect(t('Open {v0}', { v0: 'HUB-1' })).toBe('打开 HUB-1');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(document.documentElement.dataset.lang).toBe('zh');
  });

  it('normalises config values', () => {
    expect(normLang('zh')).toBe('zh');
    expect(normLang('zh-CN')).toBe('zh');
    expect(normLang('en')).toBe('en');
    expect(normLang(undefined)).toBe('en');
    expect(normLang('fr')).toBe('en');
  });

  it('picks the English plural form, one form in Chinese', () => {
    setLang('en', false);
    expect(tn(1, '{n} links' as MsgKey, '{n} links' as MsgKey)).toBe('1 links');
    setLang('zh', false);
    expect(tn(3, '{n} links' as MsgKey, '{n} links' as MsgKey)).toBe('3 条');
  });

  it('module-level tables follow the language (lazyRows)', () => {
    const rows = lazyRows<readonly [string, string]>([['todo', () => t('To do')]]);
    setLang('en', false);
    expect(rows[0]![1]).toBe('To do');
    setLang('zh', false);
    const [id, label] = rows[0]!;
    expect([id, label]).toEqual(['todo', '待办']);
  });
});
