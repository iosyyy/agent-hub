'use client';

import {
  Button,
  Chip,
  ChipSet,
  Dialog,
  Select,
  TextArea,
  TextField,
  useSkin,
  useToast,
} from '@agent-hub/ui';
import type { Board, Category, CreateIssueBody, Priority } from '@shared/types';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';

import { ImageStrip, useImages } from '@/features/issues/images';
import { RunFields, useRunFields } from '@/features/issues/run-fields';
import { t } from '@/i18n';
import { createIssue, createProject, patchIssueMeta } from '@/lib/api';
import { PRIORITIES, projectById, projectName } from '@/lib/board';
import { CATEGORIES } from '@/lib/hierarchy';
import { errorMessage, FIXTURE_REFUSED } from '@/lib/mutations';
import { forgetBoardEtag } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { titleText } from '@/views/bits';

import type { NewPrefill } from './shell-context';

const NEW_PROJECT = '__new__';

/** The draft's "New task" dialog (screen 6, extended in design/*-board-actions.html screen 10). */
export function NewTaskDialog({
  open,
  onClose,
  board,
  fixture,
  prefill,
}: {
  open: boolean;
  onClose: () => void;
  board: Board | undefined;
  fixture: boolean;
  prefill: NewPrefill;
}) {
  const skin = useSkin();
  const toast = useToast();
  const qc = useQueryClient();
  const openIssue = useUrlState((s) => s.openIssue);
  const caps = board?.capabilities;
  // Mounted fresh on each opening (AppShell keys it), so the prefill is just the initial state.
  const preParent = prefill.parent_id
    ? board?.issues.find((i) => i.id === prefill.parent_id)
    : undefined;
  const [title, setTitle] = useState(prefill.title ?? '');
  const [body, setBody] = useState('');
  const [project, setProject] = useState(prefill.project_id ?? preParent?.project_id ?? '');
  const [newProject, setNewProject] = useState('');
  const [repo, setRepo] = useState(''); // '' = what the requirement implies, else the first local repo
  const [prio, setPrio] = useState('');
  const [cat, setCat] = useState<string>(prefill.category ?? '');
  const [parent, setParent] = useState(prefill.parent_id ?? '');
  const [tags, setTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const run = useRunFields(caps, { todo: true });
  const images = useImages(fixture);

  const projects = (board?.projects ?? []).filter((p) => !p.archived);
  const repos = useMemo(() => caps?.repos ?? [], [caps]);
  const guessRepo = useMemo(() => {
    const p = projectById(board, project);
    return repos.find((r) => r.path && p?.repos?.includes(r.short))?.name ?? '';
  }, [board, project, repos]);
  const firstLocal = repos.find((r) => r.path)?.name ?? '';
  const parents = (board?.issues ?? []).filter((i) => !i.archived).slice(0, 200);

  const reset = () => {
    setTitle('');
    setBody('');
    setPrio('');
    setTags([]);
    setNewProject('');
    images.clear();
  };

  const submit = async (then: 'todo' | 'dispatch') => {
    if (fixture) return toast.show(FIXTURE_REFUSED(), 'error');
    if (images.uploading)
      return toast.show(t('Images are still uploading; submit in a moment'), 'error');
    if (project === NEW_PROJECT && !newProject.trim())
      return toast.show(t('The new requirement needs a name'), 'error');
    const req: CreateIssueBody = {
      title: title.trim(),
      body,
      then,
      repo: repo || guessRepo || firstLocal || undefined,
      ...(cat ? { category: cat as Category } : {}),
    };
    if (then === 'dispatch') {
      const d = run.value();
      if ('error' in d) return toast.show(d.error, 'error');
      Object.assign(req, d.body, images.paths.length ? { images: images.paths } : {});
    }
    setBusy(true);
    try {
      let pid: string | null = project && project !== NEW_PROJECT ? project : null;
      if (project === NEW_PROJECT)
        pid = (await createProject({ title: newProject.trim() })).project_id;
      const r = await createIssue({ ...req, project_id: pid });
      const meta = {
        ...(prio ? { priority: prio as Priority } : {}),
        ...(tags.length ? { tags } : {}),
        ...(parent ? { parent_id: parent } : {}),
      };
      if (Object.keys(meta).length) {
        try {
          await patchIssueMeta(r.issue_id, meta);
        } catch (e) {
          toast.show(
            errorMessage(
              e,
              t('The task was created, but its priority / tags / parent were not saved'),
            ),
            'error',
          );
        }
      }
      toast.show(
        then === 'dispatch'
          ? r.run?.state === 'queued'
            ? t('Created; the dispatch is queued')
            : t('Created and dispatched')
          : t('Task created'),
        'ok',
      );
      forgetBoardEtag();
      await qc.invalidateQueries({ queryKey: ['board'] });
      onClose();
      reset();
      openIssue(r.issue_id);
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const m3 = skin === 'material3';
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('New task')}
      className="newtask"
      actions={
        <>
          <Button variant={m3 ? 'text' : 'secondary'} onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button onClick={() => submit('todo')} disabled={busy}>
            {t('Create only')}
          </Button>
          <Button
            variant="primary"
            onClick={() => submit('dispatch')}
            disabled={busy || !caps?.dispatch}
            title={
              caps?.dispatch
                ? undefined
                : t('No repo or runner found on this machine; dispatching is not possible for now')
            }
          >
            {t('Create and dispatch')}
          </Button>
        </>
      }
    >
      <div onPaste={images.onPaste} style={{ display: 'contents' }}>
        <TextField
          label={t('Title')}
          value={title}
          onChange={setTitle}
          placeholder={t(
            'One sentence on what to do; leave empty and the agent that takes it names it',
          )}
        />
        {m3 ? (
          <>
            <TextArea
              label={t('Task description (handed to the agent as written)')}
              value={body}
              onChange={setBody}
              rows={3}
              placeholder={t('Background, acceptance criteria, screenshots or reports to attach')}
            />
            <ImageStrip images={images} />
          </>
        ) : (
          <div className="f">
            <label htmlFor="nt-body">
              {t('Task description (handed to the agent as written)')}
            </label>
            <textarea
              id="nt-body"
              value={body}
              rows={3}
              placeholder={t('Background, acceptance criteria, screenshots or reports to attach')}
              onChange={(e) => setBody(e.target.value)}
            />
            <ImageStrip images={images} />
          </div>
        )}
        <div className="two">
          <Select
            label={t('Requirement')}
            value={project}
            onChange={setProject}
            options={[
              { value: '', label: t('Unsorted') },
              ...projects.map((p) => ({ value: p.id, label: projectName(p) })),
              { value: NEW_PROJECT, label: t('+ New requirement…') },
            ]}
          />
          <Select
            label={t('Repo')}
            value={repo}
            onChange={setRepo}
            options={[
              {
                value: '',
                label: guessRepo
                  ? t('{guessRepo} (from the requirement)', { guessRepo })
                  : firstLocal
                    ? t('{firstLocal} (default)', { firstLocal })
                    : t('(no local repo)'),
              },
              ...repos.map((r) => ({
                value: r.name,
                label: r.path ? r.name : t('{name} (not found on this machine)', { name: r.name }),
                disabled: !r.path,
              })),
            ]}
          />
        </div>
        {project === NEW_PROJECT ? (
          <TextField
            label={t('New requirement name')}
            value={newProject}
            onChange={setNewProject}
            placeholder={t('e.g. Catalog narrow-screen fix')}
          />
        ) : null}
        <div className="two">
          <Select
            label={t('Type')}
            value={cat}
            onChange={setCat}
            options={[
              { value: '', label: t('Let the agent choose') },
              ...CATEGORIES.map(([id, , long]) => ({ value: id, label: long })),
            ]}
          />
          <Select
            label={t('Priority')}
            value={prio}
            onChange={setPrio}
            options={[
              { value: '', label: t('Not set') },
              ...PRIORITIES.map(([id, l, g]) => ({ value: id, label: m3 ? l : `${g} ${l}` })),
            ]}
          />
        </div>
        <Select
          label={t('Parent task')}
          value={parent}
          onChange={setParent}
          options={[
            { value: '', label: t('None') },
            ...parents.map((i) => ({
              value: i.id,
              label: `${i.key ? i.key + ' ' : ''}${titleText(i.title)}`,
            })),
          ]}
        />
        {board?.tags?.length ? (
          <div className={m3 ? undefined : 'f'}>
            {m3 ? <div className="flabel">{t('Tags')}</div> : <label>{t('Tags')}</label>}
            <div className="vals">
              <ChipSet label={t('Tags')}>
                {board.tags.map((tv) => (
                  <Chip
                    key={tv.id}
                    label={tv.name}
                    selected={tags.includes(tv.id)}
                    onClick={() =>
                      setTags((xs) =>
                        xs.includes(tv.id) ? xs.filter((x) => x !== tv.id) : [...xs, tv.id],
                      )
                    }
                  />
                ))}
              </ChipSet>
            </div>
          </div>
        ) : null}
        <RunFields run={run} board={board} />
      </div>
    </Dialog>
  );
}
