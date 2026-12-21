// Images in chat messages: thumbnails (at most ~360 px wide, rounded) that open full size in a lightbox; Esc, a
// click on the backdrop or the close button closes it.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { t } from '@/i18n';

export function ChatImage({ src, alt }: { src: string; alt?: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [open]);
  const label = alt || t('Image');
  return (
    <>
      <button type="button" className="chat-img" onClick={() => setOpen(true)} aria-label={t('Open {v0} full size', { v0: label })}>
        {/* eslint-disable-next-line @next/next/no-img-element -- data URLs and this origin's uploads */}
        <img src={src} alt={label} loading="lazy" />
      </button>
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div className="chat-lightbox" role="dialog" aria-modal="true" aria-label={label} onClick={() => setOpen(false)}>
              {/* eslint-disable-next-line @next/next/no-img-element -- the same image, full size */}
              <img src={src} alt={label} onClick={(e) => e.stopPropagation()} />
              <button type="button" className="chat-lightbox-x" aria-label={t('Close (Esc)')} onClick={() => setOpen(false)}>
                ✕
              </button>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

export function ChatImages({ images }: { images?: string[] }) {
  if (!images?.length) return null;
  return (
    <div className="chat-imgs">
      {images.map((u, n) => (
        <ChatImage key={`${n}:${u.slice(0, 48)}`} src={u} alt={t('Image {v0}', { v0: n + 1 })} />
      ))}
    </div>
  );
}
