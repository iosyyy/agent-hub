// Markdown for chat messages: headings, bold / italic / strikethrough, inline code, fenced code blocks, links,
// lists (nested by indent), tables, blockquotes, rules and images, rendered as React elements. Raw HTML is never
// interpreted (it shows as text), links open in a new tab with rel="noopener noreferrer" and only http(s) / mailto /
// in-page targets become links; images load only from data URLs and this origin. A partial text (streaming) renders
// as far as it goes: an unclosed code fence is a code block up to the end.
import { Fragment, memo, type ReactNode } from 'react';

import { ChatImage } from './ChatImages';

type Block =
  | { k: 'p'; text: string }
  | { k: 'h'; level: number; text: string }
  | { k: 'code'; lang: string; text: string }
  | { k: 'quote'; blocks: Block[] }
  | { k: 'list'; ordered: boolean; start: number; items: Block[][] }
  | { k: 'table'; head: string[]; align: Array<'left' | 'right' | 'center' | undefined>; rows: string[][] }
  | { k: 'hr' };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

const indentOf = (s: string) => s.match(/^\s*/)![0].replace(/\t/g, '    ').length;
const cells = (row: string) =>
  row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));

function startsBlock(line: string, next: string | undefined): boolean {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    HR.test(line) ||
    QUOTE.test(line) ||
    ITEM.test(line) ||
    (line.includes('|') && next !== undefined && TABLE_SEP.test(next))
  );
}

export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = line.match(FENCE);
    if (fence) {
      const mark = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(mark)) body.push(lines[i++]!);
      i++; // the closing fence (or past the end while streaming)
      out.push({ k: 'code', lang: fence[2] ?? '', text: body.join('\n') });
      continue;
    }
    const h = line.match(HEADING);
    if (h) {
      out.push({ k: 'h', level: h[1]!.length, text: h[2]! });
      i++;
      continue;
    }
    if (HR.test(line)) {
      out.push({ k: 'hr' });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && lines[i]!.trim() && QUOTE.test(lines[i]!)) body.push(lines[i++]!.replace(QUOTE, ''));
      out.push({ k: 'quote', blocks: parseBlocks(body.join('\n')) });
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!)) {
      const head = cells(line);
      const align = cells(lines[i + 1]!).map((c) =>
        c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : undefined,
      );
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) rows.push(cells(lines[i++]!));
      out.push({ k: 'table', head, align, rows });
      continue;
    }
    const item = line.match(ITEM);
    if (item) {
      const base = indentOf(item[1]!);
      const ordered = /\d/.test(item[2]!);
      const items: Block[][] = [];
      while (i < lines.length) {
        const m = lines[i]!.match(ITEM);
        if (!m || indentOf(m[1]!) !== base || /\d/.test(m[2]!) !== ordered) break;
        const body = [m[3]!];
        i++;
        // continuation: indented deeper than the marker (nested lists included), blank lines between them
        while (i < lines.length) {
          const l = lines[i]!;
          if (!l.trim()) {
            const nxt = lines[i + 1];
            if (nxt !== undefined && nxt.trim() && indentOf(nxt) > base) {
              body.push('');
              i++;
              continue;
            }
            break;
          }
          if (indentOf(l) > base) {
            body.push(l.slice(Math.min(indentOf(l), base + 2)));
            i++;
            continue;
          }
          break;
        }
        items.push(parseBlocks(body.join('\n')));
      }
      out.push({ k: 'list', ordered, start: ordered ? parseInt(item[2]!, 10) || 1 : 1, items });
      continue;
    }
    const para: string[] = [line];
    i++;
    while (i < lines.length && lines[i]!.trim() && !startsBlock(lines[i]!, lines[i + 1])) para.push(lines[i++]!);
    out.push({ k: 'p', text: para.join('\n') });
  }
  return out;
}

/** A link target that may become a link: web pages, mail, in-page anchors and this origin's paths. */
export function safeHref(u: string): string | null {
  const s = u.trim();
  if (/^(https?:|mailto:)/i.test(s)) return s;
  if (/^(#|\/(?!\/))/.test(s)) return s;
  return null;
}

/** An image source that may load: data URLs of images and this origin's paths (never a third-party host). */
export function safeImg(u: string): string | null {
  const s = u.trim();
  if (/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(s)) return s;
  if (/^\/(?!\/)/.test(s)) return s;
  return null;
}

const INLINE =
  /(`+)([\s\S]*?[^`])\1(?!`)|!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|(\*\*|__)(?=\S)([\s\S]*?\S)\7|(\*|_)(?=\S)([\s\S]*?\S)\9(?![\w*])|~~(?=\S)([\s\S]*?\S)~~|(https?:\/\/[^\s<]*[^\s<.,:;"')\]])|(\n)/;

export function inline(text: string, key = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  let n = 0;
  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) {
      out.push(rest);
      break;
    }
    if (m.index > 0) out.push(rest.slice(0, m.index));
    const k = `${key}.${n++}`;
    if (m[1]) out.push(<code key={k}>{m[2]!.replace(/^ (.*) $/, '$1')}</code>);
    else if (m[4] !== undefined) {
      const src = safeImg(m[4]);
      out.push(src ? <ChatImage key={k} src={src} alt={m[3] ?? ''} /> : `![${m[3]}](${m[4]})`);
    } else if (m[6] !== undefined) {
      const href = safeHref(m[6]);
      out.push(
        href ? (
          <a key={k} href={href} target="_blank" rel="noopener noreferrer">
            {inline(m[5]!, k)}
          </a>
        ) : (
          <Fragment key={k}>{inline(m[5]!, k)}</Fragment>
        ),
      );
    } else if (m[7]) out.push(<strong key={k}>{inline(m[8]!, k)}</strong>);
    else if (m[9]) out.push(<em key={k}>{inline(m[10]!, k)}</em>);
    else if (m[11] !== undefined) out.push(<del key={k}>{inline(m[11], k)}</del>);
    else if (m[12])
      out.push(
        <a key={k} href={m[12]} target="_blank" rel="noopener noreferrer">
          {m[12]}
        </a>,
      );
    else out.push(<br key={k} />);
    rest = rest.slice(m.index + m[0].length);
  }
  return out;
}

function render(blocks: Block[], key: string): ReactNode[] {
  return blocks.map((b, n) => {
    const k = `${key}.${n}`;
    switch (b.k) {
      case 'p':
        return <p key={k}>{inline(b.text, k)}</p>;
      case 'h': {
        const H = `h${Math.min(6, b.level + 2)}` as 'h3';
        return <H key={k}>{inline(b.text, k)}</H>;
      }
      case 'code':
        return (
          <pre key={k} className="md-code" data-lang={b.lang || undefined}>
            <code>{b.text}</code>
          </pre>
        );
      case 'quote':
        return <blockquote key={k}>{render(b.blocks, k)}</blockquote>;
      case 'hr':
        return <hr key={k} />;
      case 'list': {
        const items = b.items.map((it, j) => (
          <li key={`${k}.${j}`}>
            {it.length === 1 && it[0]!.k === 'p' ? inline(it[0]!.text, `${k}.${j}`) : render(it, `${k}.${j}`)}
          </li>
        ));
        return b.ordered ? (
          <ol key={k} start={b.start === 1 ? undefined : b.start}>
            {items}
          </ol>
        ) : (
          <ul key={k}>{items}</ul>
        );
      }
      case 'table':
        return (
          <div key={k} className="md-table">
            <table>
              <thead>
                <tr>
                  {b.head.map((c, j) => (
                    <th key={j} style={b.align[j] ? { textAlign: b.align[j] } : undefined}>
                      {inline(c, `${k}.h${j}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, ri) => (
                  <tr key={ri}>
                    {b.head.map((_, j) => (
                      <td key={j} style={b.align[j] ? { textAlign: b.align[j] } : undefined}>
                        {inline(r[j] ?? '', `${k}.${ri}.${j}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}

/** One message's markdown. Memoised on the text, so a streaming message re-renders alone while it grows. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return <div className="md">{render(parseBlocks(text), 'm')}</div>;
});
