'use client';

import { Button, IconButton, TextArea, useSkin, useToast } from '@agent-hub/ui';
import { type ClipboardEvent, type KeyboardEvent, type ReactNode, useRef, useState } from 'react';

import { errMsg } from '../workspace-tabs/http';
import { uploadImage } from './queries';

export type Attachment = { path: string; url: string; name: string };

/** The composer's text and attached images (uploaded through POST /api/v2/uploads as they are added). */
export function useComposer() {
  const toast = useToast();
  const [text, setText] = useState('');
  const [atts, setAtts] = useState<Attachment[]>([]);
  const addFiles = async (files: File[]) => {
    for (const f of files) {
      try {
        const r = await uploadImage(f);
        setAtts((xs) => [...xs, { path: r.path, url: r.url, name: f.name }]);
      } catch (e) {
        toast.show(errMsg(e), 'error');
      }
    }
  };
  const clear = () => {
    setText('');
    setAtts([]);
  };
  return { text, setText, atts, setAtts, addFiles, clear };
}

export type ComposerState = ReturnType<typeof useComposer>;

/**
 * The message box at the bottom of a chat: attached images, the text, then the image and send buttons (⌘↵ sends,
 * pasted images attach). `extra` (a stop button) sits before them.
 */
export function Composer({
  c,
  onSend,
  canSend,
  sendLabel,
  placeholder,
  extra,
  hint,
}: {
  c: ComposerState;
  onSend: () => void;
  canSend: boolean;
  sendLabel: string;
  placeholder: string;
  extra?: ReactNode;
  hint?: ReactNode;
}) {
  const m3 = useSkin() === 'material3';
  const file = useRef<HTMLInputElement>(null);
  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const imgs = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
    if (!imgs.length) return;
    e.preventDefault();
    void c.addFiles(imgs);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (canSend) onSend();
    }
  };
  return (
    <div className="composer" onPaste={onPaste} onKeyDown={onKey}>
      {hint ? <div className="to">{hint}</div> : null}
      {c.atts.length ? (
        <div className="atts">
          {c.atts.map((a) => (
            <span className="att" key={a.path}>
              {/* eslint-disable-next-line @next/next/no-img-element -- local upload, served by the hub */}
              <img src={a.url} alt={a.name} />
              <button
                type="button"
                aria-label="去掉这张图"
                onClick={() => c.setAtts((xs) => xs.filter((x) => x !== a))}
              >
                ✕
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {m3 ? (
        <TextArea value={c.text} onChange={c.setText} rows={2} placeholder={placeholder} ariaLabel="消息" />
      ) : (
        <TextArea value={c.text} onChange={c.setText} placeholder={placeholder} ariaLabel="消息" />
      )}
      <div className="act">
        <IconButton icon="image" glyph="🖼" label="添加图片" onClick={() => file.current?.click()} />
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          multiple
          hidden
          onChange={(e) => {
            void c.addFiles([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        <span className="grow" />
        {extra}
        {m3 ? (
          <IconButton icon="send" label={sendLabel} filled onClick={onSend} disabled={!canSend} />
        ) : (
          <Button variant="primary" onClick={onSend} disabled={!canSend}>
            {sendLabel}
          </Button>
        )}
      </div>
    </div>
  );
}
