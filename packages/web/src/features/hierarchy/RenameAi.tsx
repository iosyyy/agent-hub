'use client';

import './rename-ai.css';

import { Button, Dialog, TextField, useSkin, useToast } from '@agent-hub/ui';
import type { Project } from '@shared/types';
import { type MouseEvent, useRef, useState } from 'react';

import { useShell } from '@/components/shell-context';
import { t } from '@/i18n';
import { patchProject, suggestProjectName } from '@/lib/api';
import { projectName, projectUnnamed } from '@/lib/board';
import { errorMessage, FIXTURE_REFUSED, useAction } from '@/lib/mutations';

/** A requirement nobody named: its name is a conversation's title, often the first sentence of a prompt. */
export const renameFlagged = (p: Pick<Project, 'title' | 'title_source'>) =>
  p.title_source === 'auto' && !projectUnnamed(p as Project);

type Stage =
  { state: 'asking' } | { state: 'proposal'; name: string; edit: boolean; value: string };

/**
 * "Rename with AI" for one requirement. `start()` (the user's click) asks the inbox AI for a short name; the dialog
 * shows the proposal next to the current name with Accept / Edit / Cancel. Nothing is saved before Accept or Save.
 */
export function useRenameAi(p: Project | undefined, fixture: boolean) {
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  const act = useAction(fixture);
  const [stage, setStage] = useState<Stage | null>(null);
  const asked = useRef(0); // the request the dialog waits for; a reply to an older (cancelled) one is dropped
  const close = () => {
    asked.current += 1;
    setStage(null);
  };
  const start = () => {
    if (!p) return;
    if (fixture) return toast.show(FIXTURE_REFUSED(), 'error');
    const token = (asked.current += 1);
    setStage({ state: 'asking' });
    suggestProjectName(p.id).then(
      (r) => {
        if (asked.current !== token) return;
        const name = (r.name ?? '').trim();
        if (name) return setStage({ state: 'proposal', name, edit: false, value: name });
        setStage(null);
        toast.show(t("Couldn't get a name"), 'error');
      },
      (e: unknown) => {
        if (asked.current !== token) return;
        setStage(null);
        toast.show(errorMessage(e, t("Couldn't get a name")), 'error');
      },
    );
  };
  const save = (name: string) => {
    const title = name.trim();
    if (!p || !title) return;
    close();
    void act(() => patchProject(p.id, { title }), {
      ok: t('Renamed to "{name}"', { name: title }),
    });
  };
  const cancel = (
    <Button variant={m3 ? 'text' : 'secondary'} onClick={close}>
      {t('Cancel')}
    </Button>
  );
  const dialog =
    p && stage ? (
      <Dialog
        open
        onClose={close}
        title={t('Rename with AI')}
        className="renai"
        actions={
          stage.state === 'asking' ? (
            cancel
          ) : stage.edit ? (
            <>
              {cancel}
              <Button
                variant="primary"
                disabled={!stage.value.trim()}
                onClick={() => save(stage.value)}
              >
                {t('Save')}
              </Button>
            </>
          ) : (
            <>
              {cancel}
              <Button onClick={() => setStage({ ...stage, edit: true })}>{t('Edit')}</Button>
              <Button variant="primary" onClick={() => save(stage.name)}>
                {t('Accept')}
              </Button>
            </>
          )
        }
      >
        <div className="renai-row">
          <span className="renai-k">{t('Current name')}</span>
          <span className="renai-old">{projectName(p)}</span>
        </div>
        {stage.state === 'asking' ? (
          <div className="renai-wait" role="status">
            {t('Asking the AI for a name…')}
          </div>
        ) : stage.edit ? (
          <TextField
            label={t('New name')}
            value={stage.value}
            onChange={(value) => setStage({ ...stage, value })}
          />
        ) : (
          <div className="renai-row">
            <span className="renai-k">{t('Suggested name')}</span>
            <b className="renai-new" data-renai-name>
              {stage.name}
            </b>
          </div>
        )}
      </Dialog>
    ) : null;
  return { start, dialog, busy: stage?.state === 'asking' };
}

/**
 * The requirement's "⋯" menu button (requirement page header, sidebar card): Rename with AI, plus what the page adds
 * (renaming by hand, pin, archive). A requirement whose name is still a conversation's title carries a dot (`flag`).
 */
export function ReqMenuButton({
  p,
  onRename,
  onRenameByHand,
  more = [],
  className,
}: {
  p: Project;
  onRename: () => void;
  onRenameByHand?: () => void;
  more?: { value: string; label: string; run: () => void }[];
  className?: string;
}) {
  const { pick } = useShell();
  const flagged = renameFlagged(p);
  const label = t('More actions');
  return (
    <button
      type="button"
      className={['reqmenu', flagged ? 'flag' : '', className ?? ''].filter(Boolean).join(' ')}
      aria-label={label}
      aria-haspopup="dialog"
      title={flagged ? t('Named after a conversation. Rename with AI') : label}
      data-req-menu={p.id}
      onClick={(e: MouseEvent<HTMLElement>) => {
        e.preventDefault();
        e.stopPropagation();
        pick({
          anchor: e.currentTarget,
          title: label,
          search: false,
          groups: [
            {
              items: [
                ...(onRenameByHand ? [{ value: 'rename', label: t('Rename') }] : []),
                { value: 'rename-ai', label: t('Rename with AI') },
                ...more.map(({ value, label: text }) => ({ value, label: text })),
              ],
            },
          ],
          onPick: (v) => {
            if (v === 'rename') onRenameByHand?.();
            else if (v === 'rename-ai') onRename();
            else more.find((x) => x.value === v)?.run();
          },
        });
      }}
    >
      ⋯
    </button>
  );
}

/** The button with its own dialog (the sidebar card). */
export function ReqMenu({ p, fixture }: { p: Project; fixture: boolean }) {
  const ai = useRenameAi(p, fixture);
  return (
    <>
      <ReqMenuButton p={p} onRename={ai.start} />
      {ai.dialog}
    </>
  );
}
