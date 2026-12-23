'use client';

import './new-task.css';

import { Button, Dialog, IconButton, useToast } from '@agent-hub/ui';
import { Picker, type PickerGroup, type PickerItem } from '@agent-hub/ui/components/Picker';
import type { Board, Category, CreateIssueBody, Priority } from '@shared/types';
import { useQueryClient } from '@tanstack/react-query';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { CategoryIcon } from '@/features/hierarchy/bits';
import { AttachButton, Thumbs, useImages } from '@/features/issues/images';
import {
  agoText,
  blockedText,
  BUDGET_LABEL,
  budgetPlaceholder,
  MODE_LABEL,
  parseBudget,
  profileUse,
  ReworkSwitch,
  useRunFields,
} from '@/features/issues/run-fields';
import { t } from '@/i18n';
import { createIssue, createProject, patchIssueMeta } from '@/lib/api';
import { PRIORITIES, projectById, projectName, spaceCrumb } from '@/lib/board';
import { CATEGORIES } from '@/lib/hierarchy';
import { errorMessage, FIXTURE_REFUSED } from '@/lib/mutations';
import { forgetBoardEtag } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { PrioChip, titleText } from '@/views/bits';

import type { NewPrefill } from './shell-context';

const NEW_PROJECT = '__new__';
const NONE = '\u2014';

type ChipId =
  | 'project'
  | 'project-name'
  | 'repo'
  | 'type'
  | 'priority'
  | 'profile'
  | 'budget'
  | 'parent'
  | 'tags'
  | 'mode';

/** ⌘ on a Mac, Ctrl elsewhere: the hint on "Create and dispatch". */
const isMac = () =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** One property of the new task: its name and the chosen value; a click opens its picker next to it. */
function PropChip({
  id,
  label,
  value,
  open,
  onOpen,
}: {
  id: ChipId;
  label: string;
  value: ReactNode;
  open: boolean;
  onOpen: (id: ChipId, anchor: HTMLElement) => void;
}) {
  return (
    <button
      type="button"
      className="nt-chip"
      data-chip={id}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={(e) => onOpen(id, e.currentTarget)}
    >
      <span className="nt-k">{label}</span>
      <b>{value}</b>
    </button>
  );
}

/** A one-field popover next to a chip (budget, a new requirement's name): the picker's surface with one input. */
function InputPop({
  anchor,
  title,
  value,
  onChange,
  placeholder,
  inputMode,
  onClose,
}: {
  anchor: HTMLElement;
  title: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  inputMode?: 'decimal' | 'text';
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const h = box.current?.offsetHeight ?? 80;
      const left = Math.max(8, Math.min(window.innerWidth - 300 - 8, r.left));
      const below = r.bottom + 6;
      setPos({ top: below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 6) : below, left });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor]);
  useEffect(() => {
    const tm = setTimeout(() => input.current?.focus(), 0);
    const onDown = (e: MouseEvent) => {
      const el = e.target as Node;
      if (box.current?.contains(el) || anchor.contains(el)) return;
      onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => {
      clearTimeout(tm);
      document.removeEventListener('mousedown', onDown);
    };
  }, [anchor, onClose]);
  return (
    <div
      ref={box}
      className="pal pop nt-inpop"
      role="dialog"
      aria-label={title}
      style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden', top: 0, left: 0 }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' && e.key !== 'Enter') return;
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) return; // the dialog's own shortcut
        e.preventDefault();
        e.stopPropagation();
        onClose();
        anchor.focus();
      }}
    >
      <div className="pop-h">{title}</div>
      <input
        ref={input}
        className="pop-q"
        value={value}
        placeholder={placeholder}
        aria-label={title}
        autoComplete="off"
        inputMode={inputMode}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/**
 * New task (design/r3r4-dialogs.html, R3): the title and the description are the body, every other field is a chip that opens its
 * picker in place, and ⌘↵ / Ctrl+Enter creates and dispatches.
 */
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
  const toast = useToast();
  const qc = useQueryClient();
  const openIssue = useUrlState((s) => s.openIssue);
  const space = useUrlState((s) => s.space);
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
  const [pop, setPop] = useState<{ id: ChipId; anchor: HTMLElement } | null>(null);
  const run = useRunFields(caps, { todo: false });
  const images = useImages(fixture);

  const projects = (board?.projects ?? []).filter((p) => !p.archived);
  const repos = useMemo(() => caps?.repos ?? [], [caps]);
  const guessRepo = useMemo(() => {
    const p = projectById(board, project);
    return repos.find((r) => r.path && p?.repos?.includes(r.short))?.name ?? '';
  }, [board, project, repos]);
  const firstLocal = repos.find((r) => r.path)?.name ?? '';
  const parents = (board?.issues ?? []).filter((i) => !i.archived).slice(0, 200);
  const modes = caps?.permission_modes?.length
    ? caps.permission_modes
    : ['default', 'acceptEdits', 'plan'];
  const canDispatch = !!caps?.dispatch;
  const modeDefault = caps?.default_permission_mode
    ? t('Default ({default_permission_mode})', {
        default_permission_mode: caps.default_permission_mode,
      })
    : t('Set by you');

  const reset = () => {
    setTitle('');
    setBody('');
    setPrio('');
    setTags([]);
    setNewProject('');
    images.clear();
  };

  const submit = async (then: 'todo' | 'dispatch') => {
    if (busy) return;
    if (fixture) return toast.show(FIXTURE_REFUSED(), 'error');
    if (images.uploading) return toast.show(t('Images still uploading'), 'error');
    if (project === NEW_PROJECT && !newProject.trim())
      return toast.show(t('Name the new requirement'), 'error');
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
            errorMessage(e, t('Task created, but priority, tags or parent not saved')),
            'error',
          );
        }
      }
      toast.show(
        then === 'dispatch'
          ? r.run?.state === 'queued'
            ? t('Created, dispatch queued')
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

  // ⌘↵ / Ctrl+Enter anywhere in the dialog: Create and dispatch.
  const dispatchNow = useRef<() => void>(() => undefined);
  useEffect(() => {
    dispatchNow.current = () => {
      if (!canDispatch) return toast.show(t("No repo or agent found; can't dispatch"), 'error');
      void submit('dispatch');
    };
  });
  useEffect(() => {
    if (!open) return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      setPop(null);
      dispatchNow.current();
    };
    document.addEventListener('keydown', on, true);
    return () => document.removeEventListener('keydown', on, true);
  }, [open]);

  const toggle = (id: ChipId, anchor: HTMLElement) =>
    setPop((cur) => (cur?.id === id ? null : { id, anchor }));
  const closePop = useCallback(() => setPop(null), []);
  // the picker closes itself after a pick; a popover that replaced it meanwhile (the new requirement's name) stays
  const closePicker = useCallback(
    () => setPop((cur) => (cur && cur.id !== 'budget' && cur.id !== 'project-name' ? null : cur)),
    [],
  );
  const current = (on: boolean) => (on ? t('current') : '');

  /** The open chip's list: the same values the fields had as selects. */
  const picker = (): {
    title: string;
    groups: PickerGroup[];
    onPick: (v: string) => void;
    search?: boolean;
    placeholder?: string;
    stayOpen?: boolean;
    note?: string;
    extra?: (q: string) => PickerItem[];
  } | null => {
    switch (pop?.id) {
      case 'project':
        return {
          title: t('Requirement'),
          groups: [
            {
              items: [
                { value: '', label: t('Unsorted'), sub: current(project === '') },
                ...projects.map((p) => ({
                  value: p.id,
                  label: projectName(p),
                  sub: current(project === p.id),
                  keywords: p.key,
                })),
              ],
            },
            { items: [{ value: NEW_PROJECT, label: t('+ New requirement…') }] },
          ],
          extra: (q) =>
            q && !projects.some((p) => projectName(p).toLowerCase() === q.toLowerCase())
              ? [{ value: `new:${q}`, label: t('+ New requirement "{q}"', { q }) }]
              : [],
          onPick: (v) => {
            if (v.startsWith('new:')) {
              setNewProject(v.slice(4));
              setProject(NEW_PROJECT);
            } else setProject(v);
          },
        };
      case 'repo':
        return {
          title: t('Repo'),
          search: repos.length > 8,
          groups: [
            {
              items: [
                {
                  value: '',
                  label: guessRepo
                    ? t('{guessRepo} (from the requirement)', { guessRepo })
                    : firstLocal
                      ? t('{firstLocal} (default)', { firstLocal })
                      : t('(no local repo)'),
                  sub: current(repo === ''),
                },
                ...repos.map((r) => ({
                  value: r.name,
                  label: r.path ? r.name : t('{name} (not found)', { name: r.name }),
                  disabled: !r.path,
                  sub: current(repo === r.name),
                })),
              ],
            },
          ],
          onPick: setRepo,
        };
      case 'type':
        return {
          title: t('Type'),
          groups: [
            {
              items: [
                { value: '', label: t('Auto'), sub: current(cat === '') },
                ...CATEGORIES.map(([id, , long]) => ({
                  value: id,
                  label: long,
                  icon: <CategoryIcon cat={id} />,
                  sub: current(cat === id),
                  keywords: id,
                })),
              ],
            },
          ],
          onPick: setCat,
        };
      case 'priority':
        return {
          title: t('Priority'),
          search: false,
          groups: [
            {
              items: [
                ...PRIORITIES.map(([id, l]) => ({
                  value: id as string,
                  label: '',
                  icon: <PrioChip p={id} />,
                  sub: current(prio === id),
                  keywords: l,
                })),
                { value: '', label: t('Not set'), sub: current(prio === '') },
              ],
            },
          ],
          onPick: setPrio,
        };
      case 'profile': {
        const { free } = run;
        const freeNote = free
          ? free.running < free.cap
            ? t('{label} · {running} / {cap} running', {
                label: free.label,
                running: free.running,
                cap: free.cap,
              })
            : t('All busy, queued for {label}', { label: free.label })
          : t('No profile available');
        return {
          title: t('Profile'),
          search: false,
          groups: [
            {
              items: [
                {
                  value: 'free',
                  label: t('Any free'),
                  sub: current(run.who === 'free'),
                  title: freeNote,
                },
                // every configured tier is offered; none is hidden
                ...run.profiles.map((p) => ({
                  value: p.name,
                  label: p.label,
                  sub: p.blocked
                    ? t('Unavailable')
                    : run.who === p.name
                      ? t('current')
                      : `${p.running} / ${p.cap}`,
                  title: p.blocked
                    ? t('Unavailable: {v0} ({v1})', {
                        v0: blockedText(p.blocked.reason),
                        v1: agoText(p.blocked.at),
                      })
                    : `${profileUse(p.name, p.model)}${t(' · {running} / {cap} running{v2}', { running: p.running, cap: p.cap, v2: p.queued ? t(', {queued} queued', { queued: p.queued }) : '' })}`,
                })),
              ],
            },
          ],
          onPick: run.setWho,
        };
      }
      case 'parent':
        return {
          title: t('Parent task'),
          placeholder: t('Search tasks'),
          groups: [
            { items: [{ value: '', label: t('None'), sub: current(parent === '') }] },
            {
              label: t('Tasks'),
              items: parents.map((i) => ({
                value: i.id,
                label: titleText(i.title),
                sub: parent === i.id ? t('current') : i.key || '',
                keywords: i.key,
              })),
            },
          ],
          onPick: setParent,
        };
      case 'tags':
        return {
          title: t('Tags'),
          note: t('multi-select'),
          stayOpen: true,
          groups: [
            {
              items: (board?.tags ?? []).map((tv) => ({
                value: tv.id,
                label: tv.name,
                icon: <i className="swc" style={{ background: tv.color, borderRadius: '50%' }} />,
                checked: tags.includes(tv.id),
              })),
            },
          ],
          onPick: (v) =>
            setTags((xs) => (xs.includes(v) ? xs.filter((x) => x !== v) : [...xs, v])),
        };
      case 'mode':
        return {
          title: t('Permission mode'),
          search: false,
          groups: [
            {
              items: [
                { value: '', label: modeDefault, sub: current(run.mode === '') },
                ...modes.map((m) => ({
                  value: m,
                  label: MODE_LABEL[m] ?? m,
                  sub: current(run.mode === m),
                })),
              ],
            },
          ],
          onPick: run.setMode,
        };
      default:
        return null;
    }
  };

  const pk = picker();
  const parentIssue = parent ? board?.issues.find((i) => i.id === parent) : undefined;
  const budget = parseBudget(run.budget);
  const tagNames = (board?.tags ?? []).filter((tv) => tags.includes(tv.id)).map((tv) => tv.name);
  const chip = (id: ChipId, label: string, value: ReactNode) => (
    <PropChip
      id={id}
      label={label}
      value={value}
      open={pop?.id === id || (id === 'project' && pop?.id === 'project-name')}
      onOpen={toggle}
    />
  );
  const mod = isMac() ? '⌘' : 'Ctrl ';
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('New task')}
      className="newtask"
      header={
        <div className="nt-crumb">
          <span className="nt-space">{spaceCrumb(board, space)}</span>
          <span aria-hidden="true">›</span>
          <h2>{t('New task')}</h2>
          <span className="grow" />
          <IconButton icon="close" glyph="✕" label={t('Close (Esc)')} onClick={onClose} />
        </div>
      }
      actions={
        <>
          <AttachButton images={images} hint="" plain />
          <span className="grow" />
          <Button onClick={() => submit('todo')} disabled={busy}>
            {t('Create only')}
          </Button>
          <Button
            variant="primary"
            onClick={() => submit('dispatch')}
            disabled={busy || !canDispatch}
            title={
              canDispatch
                ? `${t('Runs in a fresh worktree off origin/main and opens a draft PR. ')}${t('Never merges')}`
                : t("No repo or agent found; can't dispatch")
            }
          >
            {t('Create and dispatch')}
            <kbd className="nt-kbd" aria-hidden="true">
              {mod}↵
            </kbd>
          </Button>
        </>
      }
    >
      <div className="nt-main" onPaste={images.onPaste}>
        <input
          className="nt-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t('Task title (empty: the agent names it)')}
          aria-label={t('Title')}
          autoComplete="off"
          // md-dialog focuses the element carrying the attribute (React's autoFocus only calls focus())
          ref={(node) => node?.setAttribute('autofocus', '')}
        />
        <textarea
          className="nt-body"
          value={body}
          rows={3}
          onChange={(e) => setBody(e.target.value)}
          placeholder={t('Description: what to do, what done looks like. Paste screenshots here')}
          aria-label={t('Description')}
        />
        <Thumbs images={images} />
      </div>
      <div className="nt-chips" role="group" aria-label={t('Properties')}>
        {chip(
          'project',
          t('Requirement'),
          project === NEW_PROJECT
            ? newProject.trim() || t('New requirement')
            : project
              ? projectName(projectById(board, project))
              : t('Unsorted'),
        )}
        {chip('repo', t('Repo'), repo || guessRepo || firstLocal || NONE)}
        {chip('type', t('Type'), cat ? (CATEGORIES.find((c) => c[0] === cat)?.[2] ?? cat) : t('Auto'))}
        {chip('priority', t('Priority'), PRIORITIES.find((x) => x[0] === prio)?.[1] ?? NONE)}
        {chip(
          'profile',
          t('Profile'),
          run.who === 'free'
            ? t('Any free')
            : (run.profiles.find((p) => p.name === run.who)?.label ?? run.who),
        )}
        {chip(
          'budget',
          t('Budget'),
          budget === null
            ? budgetPlaceholder(caps?.default_budget_usd)
            : budget === 'bad'
              ? run.budget
              : `$${budget}`,
        )}
        {chip(
          'parent',
          t('Parent task'),
          parentIssue
            ? `${parentIssue.key ? parentIssue.key + ' ' : ''}${titleText(parentIssue.title)}`
            : NONE,
        )}
        {board?.tags?.length ? chip('tags', t('Tags'), tagNames.join(', ') || NONE) : null}
        {chip('mode', t('Permission mode'), run.mode ? (MODE_LABEL[run.mode] ?? run.mode) : modeDefault)}
      </div>
      <ReworkSwitch run={run} />
      {pop && pk ? (
        <Picker
          key={pop.id}
          open
          anchor={pop.anchor}
          title={pk.title}
          note={pk.note}
          groups={pk.groups}
          search={pk.search}
          placeholder={pk.placeholder}
          stayOpen={pk.stayOpen}
          extra={pk.extra}
          onPick={(v) => {
            pk.onPick(v);
            if (pop.id === 'project' && v === NEW_PROJECT)
              return setPop({ id: 'project-name', anchor: pop.anchor });
            if (!pk.stayOpen) pop.anchor.focus();
          }}
          onClose={closePicker}
        />
      ) : null}
      {pop?.id === 'budget' ? (
        <InputPop
          anchor={pop.anchor}
          title={BUDGET_LABEL()}
          value={run.budget}
          onChange={run.setBudget}
          placeholder={budgetPlaceholder(caps?.default_budget_usd)}
          inputMode="decimal"
          onClose={closePop}
        />
      ) : null}
      {pop?.id === 'project-name' ? (
        <InputPop
          anchor={pop.anchor}
          title={t('Requirement name')}
          value={newProject}
          onChange={setNewProject}
          placeholder={t('e.g. Catalog narrow-screen fix')}
          onClose={closePop}
        />
      ) : null}
    </Dialog>
  );
}
