'use client';

import { Button, TextField, useSkin, useToast } from '@agent-hub/ui';
import type { DocsRoot } from '@shared/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { t } from '@/i18n';
import { addDocsRoot, getDocsRoots, removeDocsRoot } from '@/lib/api';
import { errorMessage } from '@/lib/mutations';

import { Note } from '../workspace-tabs/bits';

const KIND: Record<DocsRoot['kind'], string> = {
  get path() {
    return t('Directory');
  },
  get progress() {
    return t('Progress pages');
  },
  get repos() {
    return t('Repos');
  },
};

/** Settings → Doc directories: where the docs space looks for files (config docs.roots); add a dir, or remove one. */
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
      done(t('Added "{p}". Scanning within a minute', { p }));
    },
    onError: fail,
  });
  const rm = useMutation({
    mutationFn: (p: string) => removeDocsRoot(p),
    onSuccess: (_r, p) => done(t('Removed "{p}"', { p })),
    onError: fail,
  });
  const submit = () => {
    const p = path.trim();
    if (p) add.mutate(p);
  };
  return (
    <section id="set-docs" className="docroots">
      <h2>{t('Doc directories')}</h2>
      <Note>
        {t(
          'Reads .md, .html and .txt in place. Progress pages and agent repos are added automatically',
        )}
      </Note>
      {q.isLoading ? <Note>{t('Loading directories…')}</Note> : null}
      {q.error ? (
        <Note error>
          {t('Couldn\'t load directories: ')}
          {errorMessage(q.error, t('empty response'))}
        </Note>
      ) : null}
      {q.data?.scan.scanning ? <Note>{t('Scanning docs…')}</Note> : null}
      {(q.data?.roots ?? []).map((r) => (
        <div className="srow" key={r.value}>
          <div className="tx">
            <b>{r.label || r.value}</b>
            <span>
              {[
                KIND[r.kind] ?? r.kind,
                r.default ? t('default') : '',
                r.exists ? t('{docs} docs', { docs: r.docs }) : t('directory not found'),
                r.kind !== 'path' && r.dirs.length
                  ? t('{n} directories', { n: r.dirs.length })
                  : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
          <Button
            variant="danger"
            className="sm"
            disabled={rm.isPending}
            onClick={() => rm.mutate(r.value)}
          >
            {t('Remove')}
          </Button>
        </div>
      ))}
      <div className="tagadd">
        <TextField
          value={path}
          onChange={setPath}
          placeholder={t('Absolute path, e.g. ~/notes')}
          ariaLabel={t('New doc directory')}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
        <Button
          variant={m3 ? 'primary' : 'secondary'}
          onClick={submit}
          disabled={!path.trim() || add.isPending}
        >
          {t('Add directory')}
        </Button>
      </div>
    </section>
  );
}
