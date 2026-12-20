'use client';

import { Button, Chip, ChipSet, Dialog, Select, TextArea, TextField, useSkin, useToast } from '@agent-hub/ui';
import type { Board, Category, CreateIssueBody, Priority } from '@shared/types';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';

import { ImageStrip, useImages } from '@/features/issues/images';
import { RunFields, useRunFields } from '@/features/issues/run-fields';
import { createIssue, createProject, patchIssueMeta } from '@/lib/api';
import { PRIORITIES, projectById, projectName } from '@/lib/board';
import { CATEGORIES } from '@/lib/hierarchy';
import { errorMessage, FIXTURE_REFUSED } from '@/lib/mutations';
import { forgetBoardEtag } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { titleText } from '@/views/bits';

import type { NewPrefill } from './shell-context';

const NEW_PROJECT = '__new__';

/** The draft's "新建任务" dialog (screen 6, extended in design/*-board-actions.html screen 10). */
export function NewTaskDialog({ open, onClose, board, fixture, prefill }: { open: boolean; onClose: () => void; board: Board | undefined; fixture: boolean; prefill: NewPrefill }) {
  const skin = useSkin();
  const toast = useToast();
  const qc = useQueryClient();
  const openIssue = useUrlState((s) => s.openIssue);
  const caps = board?.capabilities;
  // Mounted fresh on each opening (AppShell keys it), so the prefill is just the initial state.
  const preParent = prefill.parent_id ? board?.issues.find((i) => i.id === prefill.parent_id) : undefined;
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
    if (fixture) return toast.show(FIXTURE_REFUSED, 'error');
    if (images.uploading) return toast.show('图片还在上传，等一下再提交', 'error');
    if (project === NEW_PROJECT && !newProject.trim()) return toast.show('新需求要有名称', 'error');
    const req: CreateIssueBody = { title: title.trim(), body, then, repo: repo || guessRepo || firstLocal || undefined, ...(cat ? { category: cat as Category } : {}) };
    if (then === 'dispatch') {
      const d = run.value();
      if ('error' in d) return toast.show(d.error, 'error');
      Object.assign(req, d.body, images.paths.length ? { images: images.paths } : {});
    }
    setBusy(true);
    try {
      let pid: string | null = project && project !== NEW_PROJECT ? project : null;
      if (project === NEW_PROJECT) pid = (await createProject({ title: newProject.trim() })).project_id;
      const r = await createIssue({ ...req, project_id: pid });
      const meta = { ...(prio ? { priority: prio as Priority } : {}), ...(tags.length ? { tags } : {}), ...(parent ? { parent_id: parent } : {}) };
      if (Object.keys(meta).length) {
        try {
          await patchIssueMeta(r.issue_id, meta);
        } catch (e) {
          toast.show(errorMessage(e, '任务建好了，但优先级 / 标签 / 父任务没存上'), 'error');
        }
      }
      toast.show(then === 'dispatch' ? (r.run?.state === 'queued' ? '已创建，派发在排队' : '已创建并派发') : '已创建任务', 'ok');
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
      title="新建任务"
      className="newtask"
      actions={
        <>
          <Button variant={m3 ? 'text' : 'secondary'} onClick={onClose}>
            取消
          </Button>
          <Button onClick={() => submit('todo')} disabled={busy}>
            只建任务
          </Button>
          <Button variant="primary" onClick={() => submit('dispatch')} disabled={busy || !caps?.dispatch} title={caps?.dispatch ? undefined : '本机找不到仓库或运行程序，暂时不能派发'}>
            创建并派发
          </Button>
        </>
      }
    >
      <div onPaste={images.onPaste} style={{ display: 'contents' }}>
        <TextField label="标题" value={title} onChange={setTitle} placeholder="一句话说清要做什么；不填就由接手的 agent 起名" />
        {m3 ? (
          <>
            <TextArea label="任务说明（原样交给 agent）" value={body} onChange={setBody} rows={3} placeholder="背景、验收标准、要附的截图或报告" />
            <ImageStrip images={images} />
          </>
        ) : (
          <div className="f">
            <label htmlFor="nt-body">任务说明（原样交给 agent）</label>
            <textarea id="nt-body" value={body} rows={3} placeholder="背景、验收标准、要附的截图或报告" onChange={(e) => setBody(e.target.value)} />
            <ImageStrip images={images} />
          </div>
        )}
        <div className="two">
          <Select
            label="需求"
            value={project}
            onChange={setProject}
            options={[{ value: '', label: '未归类' }, ...projects.map((p) => ({ value: p.id, label: projectName(p) })), { value: NEW_PROJECT, label: '＋ 新建需求…' }]}
          />
          <Select
            label="仓库"
            value={repo}
            onChange={setRepo}
            options={[
              { value: '', label: guessRepo ? `${guessRepo}（从需求推断）` : firstLocal ? `${firstLocal}（默认）` : '（没有本机仓库）' },
              ...repos.map((r) => ({ value: r.name, label: r.path ? r.name : `${r.name}（本机没找到）`, disabled: !r.path })),
            ]}
          />
        </div>
        {project === NEW_PROJECT ? <TextField label="新需求名称" value={newProject} onChange={setNewProject} placeholder="例如：Catalog 窄屏修复" /> : null}
        <div className="two">
          <Select label="类型" value={cat} onChange={setCat} options={[{ value: '', label: '让 agent 选' }, ...CATEGORIES.map(([id, , long]) => ({ value: id, label: long }))]} />
          <Select label="优先级" value={prio} onChange={setPrio} options={[{ value: '', label: '未定' }, ...PRIORITIES.map(([id, l, g]) => ({ value: id, label: m3 ? l : `${g} ${l}` }))]} />
        </div>
        <Select label="父任务" value={parent} onChange={setParent} options={[{ value: '', label: '无' }, ...parents.map((i) => ({ value: i.id, label: `${i.key ? i.key + ' ' : ''}${titleText(i.title)}` }))]} />
        {board?.tags?.length ? (
          <div className={m3 ? undefined : 'f'}>
            {m3 ? <div className="flabel">标签</div> : <label>标签</label>}
            <div className="vals">
              <ChipSet label="标签">
                {board.tags.map((t) => (
                  <Chip key={t.id} label={t.name} selected={tags.includes(t.id)} onClick={() => setTags((xs) => (xs.includes(t.id) ? xs.filter((x) => x !== t.id) : [...xs, t.id]))} />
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
