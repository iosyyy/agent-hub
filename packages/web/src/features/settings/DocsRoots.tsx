'use client';

import { Button, TextField, useSkin, useToast } from '@agent-hub/ui';
import type { DocsRoot } from '@shared/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { addDocsRoot, getDocsRoots, removeDocsRoot } from '@/lib/api';
import { errorMessage } from '@/lib/mutations';

import { Note } from '../workspace-tabs/bits';

const KIND: Record<DocsRoot['kind'], string> = { path: '目录', progress: '进度页', repos: '仓库' };

/** 设置 → 文档目录: where the docs space looks for files (config docs.roots); add a dir, or remove one. */
export function DocsRoots() {
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['docs-roots'], queryFn: () => getDocsRoots(), retry: false });
  const [path, setPath] = useState('');
  const done = (msg: string) => {
    toast.show(msg, 'ok');
    void qc.invalidateQueries({ queryKey: ['docs-roots'] });
    void qc.invalidateQueries({ queryKey: ['docs'] });
  };
  const fail = (e: unknown) => toast.show(errorMessage(e), 'error');
  const add = useMutation({
    mutationFn: (p: string) => addDocsRoot(p),
    onSuccess: (_r, p) => {
      setPath('');
      done(`已加入「${p}」，下一轮收录（约 1 分钟内）会读它`);
    },
    onError: fail,
  });
  const rm = useMutation({
    mutationFn: (p: string) => removeDocsRoot(p),
    onSuccess: (_r, p) => done(`已移除「${p}」，它下面的文档下一轮收录后不再出现`),
    onError: fail,
  });
  const submit = () => {
    const p = path.trim();
    if (p) add.mutate(p);
  };
  return (
    <section className="docroots">
      <h2>文档目录</h2>
      <Note>文档页只读这些目录里的 .md / .html / .txt，原地读取、不复制。「已知的进度页目录」和「agent 用过的仓库」是自动的。</Note>
      {q.isLoading ? <Note>正在读文档目录…</Note> : null}
      {q.error ? <Note error>读不到文档目录：{errorMessage(q.error, '没有读到')}</Note> : null}
      {q.data?.scan.scanning ? <Note>正在收录文档…</Note> : null}
      {(q.data?.roots ?? []).map((r) => (
        <div className="srow" key={r.value}>
          <div className="tx">
            <b>{r.label || r.value}</b>
            <span>
              {[KIND[r.kind] ?? r.kind, r.default ? '默认' : '', r.exists ? `${r.docs} 篇文档` : '目录不存在', r.kind !== 'path' && r.dirs.length ? `${r.dirs.length} 个目录` : ''].filter(Boolean).join(' · ')}
            </span>
          </div>
          <Button variant="danger" className="sm" disabled={rm.isPending} onClick={() => rm.mutate(r.value)}>
            移除
          </Button>
        </div>
      ))}
      <div className="tagadd">
        <TextField value={path} onChange={setPath} placeholder="绝对路径，如 ~/notes 或 /Users/me/docs" ariaLabel="新文档目录" onKeyDown={(e) => e.key === 'Enter' && submit()} />
        <Button variant={m3 ? 'primary' : 'secondary'} onClick={submit} disabled={!path.trim() || add.isPending}>
          添加目录
        </Button>
      </div>
    </section>
  );
}
