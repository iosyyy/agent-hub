'use client';

import { Button, IconButton, useSkin, useToast } from '@agent-hub/ui';
import { type ClipboardEvent, useCallback, useEffect, useRef, useState } from 'react';

import { t } from '@/i18n';
import { IMAGE_TYPES, MAX_IMAGE_BYTES, uploadImage } from '@/lib/api';
import { errorMessage, FIXTURE_REFUSED } from '@/lib/mutations';

export type Img = { key: number; name: string; preview: string; path: string; uploading: boolean };

function toBase64(f: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(new Error(t('Couldn\'t read file')));
    r.readAsDataURL(f);
  });
}

/** Why a file cannot be attached, or '' when it can (png / jpg / gif / webp, ≤ 10 MB). */
export function imageProblem(f: { type: string; size: number; name: string }): string {
  if (!IMAGE_TYPES.includes(f.type))
    return t('{v0} is not a png / jpg / gif / webp image', { v0: f.name || t('this file') });
  if (f.size > MAX_IMAGE_BYTES) return t('{v0} is over 10 MB', { v0: f.name || t('this image') });
  return '';
}

/**
 * Images attached to a task or a message: each one is uploaded at once (POST /api/v2/uploads) and its server path
 * is what the run receives (`images: [path]`). Paste a screenshot or pick files.
 */
export function useImages(fixture: boolean) {
  const toast = useToast();
  const [imgs, setImgs] = useState<Img[]>([]);
  const seq = useRef(0);
  const live = useRef(imgs);
  useEffect(() => {
    live.current = imgs;
  });
  useEffect(() => () => live.current.forEach((i) => URL.revokeObjectURL(i.preview)), []);

  const add = useCallback(
    async (files: File[]) => {
      for (const f of files) {
        const bad = imageProblem(f);
        if (bad) {
          toast.show(bad, 'error');
          continue;
        }
        if (fixture) {
          toast.show(FIXTURE_REFUSED(), 'error');
          return;
        }
        const key = ++seq.current;
        const preview = URL.createObjectURL(f);
        setImgs((xs) => [
          ...xs,
          {
            key,
            name: f.name || t('screenshot-{key}.png', { key }),
            preview,
            path: '',
            uploading: true,
          },
        ]);
        try {
          const r = await uploadImage({
            name: f.name || `paste-${key}.png`,
            mime: f.type,
            data_base64: await toBase64(f),
          });
          setImgs((xs) =>
            xs.map((x) => (x.key === key ? { ...x, path: r.path, uploading: false } : x)),
          );
        } catch (e) {
          toast.show(errorMessage(e, t('Image upload failed')), 'error');
          URL.revokeObjectURL(preview);
          setImgs((xs) => xs.filter((x) => x.key !== key));
        }
      }
    },
    [fixture, toast],
  );
  const remove = useCallback((key: number) => {
    setImgs((xs) => {
      const x = xs.find((i) => i.key === key);
      if (x) URL.revokeObjectURL(x.preview);
      return xs.filter((i) => i.key !== key);
    });
  }, []);
  const clear = useCallback(() => {
    setImgs((xs) => {
      xs.forEach((i) => URL.revokeObjectURL(i.preview));
      return [];
    });
  }, []);
  const onPaste = useCallback(
    (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.items ?? [])]
        .filter((i) => i.kind === 'file')
        .map((i) => i.getAsFile())
        .filter((f): f is File => !!f);
      if (!files.length) return;
      e.preventDefault();
      void add(files);
    },
    [add],
  );
  return {
    imgs,
    add,
    remove,
    clear,
    onPaste,
    uploading: imgs.some((i) => i.uploading),
    paths: imgs.filter((i) => i.path).map((i) => i.path),
  };
}

/** Thumbnails with a remove button. */
export function Thumbs({ images }: { images: ReturnType<typeof useImages> }) {
  if (!images.imgs.length) return null;
  return (
    <div className="thumbs">
      {images.imgs.map((i) => (
        <div
          key={i.key}
          className={i.uploading ? 'thumb up' : 'thumb'}
          title={i.name}
          data-uploading={t('Uploading')}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- a local object URL preview */}
          <img src={i.preview} alt={i.name} />
          <button
            type="button"
            title={t('Remove image')}
            aria-label={t('Remove {name}', { name: i.name })}
            onClick={() => images.remove(i.key)}
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

/** "Attach images" (a hidden file input) with a hint next to it. `plain`: an icon and the label as quiet text (a
 *  dialog footer); on a phone the icon alone (material3 swaps to its icon button, board-v2 hides the label's text). */
export function AttachButton({
  images,
  hint,
  compact,
  plain,
}: {
  images: ReturnType<typeof useImages>;
  hint: string;
  compact?: boolean;
  plain?: boolean;
}) {
  const m3 = useSkin() === 'material3';
  const file = useRef<HTMLInputElement>(null);
  const label = <span className="att-t">{t('Attached images')}</span>;
  return (
    <span className={plain ? 'imgbtn att-plain' : 'imgbtn'}>
      {m3 && compact ? (
        <IconButton icon="image" label={t('Add an image')} onClick={() => file.current?.click()} />
      ) : m3 && plain ? (
        <>
          <Button
            variant="text"
            icon="image"
            className="att-wide"
            onClick={() => file.current?.click()}
          >
            {t('Attached images')}
          </Button>
          <IconButton
            icon="image"
            className="att-narrow"
            label={t('Attached images')}
            onClick={() => file.current?.click()}
          />
        </>
      ) : m3 ? (
        <Button variant="text" icon="image" onClick={() => file.current?.click()}>
          {t('Attached images')}
        </Button>
      ) : plain ? (
        <button type="button" className="linkbtn" onClick={() => file.current?.click()}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <rect
              x="1.75"
              y="2.75"
              width="12.5"
              height="10.5"
              rx="2"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            />
            <circle cx="5.5" cy="6.2" r="1.2" fill="currentColor" />
            <path
              d="M2.5 11.5 6 8.5l2.5 2 2.2-2.6 2.8 3.1"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinejoin="round"
            />
          </svg>
          {label}
        </button>
      ) : (
        <Button className="sm" onClick={() => file.current?.click()}>
          {t('Attached images')}
        </Button>
      )}
      {hint}
      <input
        ref={file}
        type="file"
        accept={IMAGE_TYPES.join(',')}
        multiple
        hidden
        onChange={(e) => {
          void images.add([...(e.target.files ?? [])]);
          e.target.value = '';
        }}
      />
    </span>
  );
}

/** Thumbnails, then the "Attach images" button. */
export function ImageStrip({
  images,
  hint = t('Paste screenshots here (≤ 10 MB)'),
}: {
  images: ReturnType<typeof useImages>;
  hint?: string;
}) {
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <Thumbs images={images} />
      <AttachButton images={images} hint={hint} />
    </div>
  );
}
