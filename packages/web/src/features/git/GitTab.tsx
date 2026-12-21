'use client';

import { Button, Dialog, Icon, TextArea, TextField, useSkin, useToast } from '@agent-hub/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { t } from '@/i18n';

import { wsKey } from '../changes/queries';
import { CopyDialog, Note } from '../workspace-tabs/bits';
import { enc, errMsg, getJson, post, safeUrl } from '../workspace-tabs/http';
import type { WorkspaceTabProps } from '../workspace-tabs/registry';
import type { GitStatus, PrComment, RebaseReply } from '../workspace-tabs/types';
import { shortTime, toneVar } from '../workspace-tabs/workspace';
import { disabledWhy, stateLines, trackedDirty } from './git';

const gitUrl = (wid: string, rest = '') => `/api/v2/workspaces/${enc(wid)}/git${rest}`;

export function useGitStatus(wid: string, enabled = true) {
  return useQuery({
    queryKey: wsKey(wid, 'git'),
    queryFn: () => getJson<GitStatus>(gitUrl(wid)),
    enabled: enabled && !!wid,
    retry: false,
    refetchInterval: 15_000,
  });
}

type Act = 'commit' | 'push' | 'rebase' | 'abort' | 'agent' | 'target' | 'pr' | 'update';
type Dlg = null | 'commit' | 'pr' | 'target';

function PrComments({ wid, url, number }: { wid: string; url: string; number: number }) {
  const m3 = useSkin() === 'material3';
  const q = useQuery({
    queryKey: wsKey(wid, 'git', 'pr-comments'),
    queryFn: () => getJson<{ comments: PrComment[] }>(gitUrl(wid, '/pr/comments')),
    retry: false,
    staleTime: 30_000,
  });
  const muted = { color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' };
  return (
    <div className="box">
      <h3>
        {t('PR comments')}
        <Button variant="text" href={safeUrl(url) || undefined} target="_blank">
          {t('Open on GitHub #')}
          {number}
        </Button>
      </h3>
      {q.isLoading ? (
        <div className="step" style={muted}>
          {t('Reading PR comments…')}
        </div>
      ) : null}
      {q.error ? (
        <div className="step" style={muted}>
          {t('Cannot read PR comments: ')}
          {errMsg(q.error)}
        </div>
      ) : null}
      {q.data && !q.data.comments.length ? (
        <div className="step" style={muted}>
          {t('No comments on the PR yet.')}
        </div>
      ) : null}
      {(q.data?.comments ?? []).map((c, n) => (
        <div className="prc" key={c.url || n}>
          <div className="m">
            <b>{c.author || '—'}</b>
            {c.path ? (
              <span className="mono">{`${c.path}${c.line ? `:${c.line}` : ''}`}</span>
            ) : null}
            <span>{shortTime(c.created_at)}</span>
          </div>
          <div>{c.body}</div>
        </div>
      ))}
    </div>
  );
}

/** Git: status, ahead / behind, commit, rebase, push, draft PR and its comments; merge stays off (docs/api-v3.md § G). */
export function GitTab({ workspaceId: wid }: WorkspaceTabProps) {
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  const qc = useQueryClient();
  const st = useGitStatus(wid);
  const [dlg, setDlg] = useState<Dlg>(null);
  const [msg, setMsg] = useState('');
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');
  const [target, setTarget] = useState('');
  const [copy, setCopy] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: wsKey(wid) });
  const act = useMutation({
    mutationFn: async (a: Act): Promise<string> => {
      if (a === 'commit') {
        const r = await post<{ commit: string; summary: string }>(gitUrl(wid, '/commit'), {
          message: msg,
        });
        return t('Committed {v0}: {summary}', { v0: r.commit.slice(0, 7), summary: r.summary });
      }
      if (a === 'push') {
        const r = await post<{ branch: string }>(gitUrl(wid, '/push'));
        return t('Pushed to origin/{branch}', { branch: r.branch });
      }
      if (a === 'rebase') {
        const r = await post<RebaseReply>(gitUrl(wid, '/rebase'));
        if (!r.ok)
          throw new Error(r.error || t('The rebase hit conflicts and stopped in the middle'));
        return t('Rebased onto {onto}{v1}', {
          onto: r.onto,
          v1: r.note ? t(' ({note})', { note: r.note }) : '',
        });
      }
      if (a === 'abort') {
        await post(gitUrl(wid, '/rebase/abort'));
        return t('Rebase aborted');
      }
      if (a === 'agent') {
        const r = await post<{ via: 'run' | 'copy'; text: string }>(
          gitUrl(wid, '/resolve-with-agent'),
        );
        if (r.via === 'copy') {
          setCopy(r.text);
          return '';
        }
        return t('Asked the agent to resolve the conflicts');
      }
      if (a === 'target') {
        const r = await post<{ base: string }>(gitUrl(wid, '/target'), { base: target.trim() });
        return t('Target branch changed to {base}', { base: r.base });
      }
      if (a === 'pr') {
        const body: Record<string, unknown> = { draft: true };
        if (prTitle.trim()) body.title = prTitle.trim();
        if (prBody.trim()) body.body = prBody.trim();
        const r = await post<{ pr: { number: number; url: string } }>(gitUrl(wid, '/pr'), body);
        return t('Draft PR #{number} created', { number: r.pr.number });
      }
      const r = await post<{ pr: { number: number } }>(gitUrl(wid, '/pr/update'), {});
      return t('Pushed and updated PR #{number}', { number: r.pr.number });
    },
    onSuccess: (text) => {
      setDlg(null);
      if (text) toast.show(text, 'ok');
      refresh();
    },
    onError: (e) => {
      toast.show(errMsg(e), 'error');
      refresh();
    },
  });

  if (st.isLoading) return <Note>{t('Reading git status…')}</Note>;
  if (st.error || !st.data)
    return (
      <Note error>
        {t('Cannot read git status: ')}
        {errMsg(st.error)}
      </Note>
    );
  const s = st.data;
  const why = disabledWhy(s);
  const busy = act.isPending;
  const dirty = trackedDirty(s);
  const prOpen = s.pr?.state === 'OPEN';
  const base = s.base || t('Target branch');
  const muted = { color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' };
  const cancel = (
    <Button variant={m3 ? 'text' : 'secondary'} onClick={() => setDlg(null)}>
      {t('Cancel')}
    </Button>
  );
  return (
    <div className="gitc">
      <div className="box">
        <h3>{t('Branch')}</h3>
        <div className="brline">
          <span className="mono">{s.branch || t('(not on a branch)')}</span>
          {m3 ? <Icon name="arrow_forward" /> : '→'}
          <span className="mono">{s.base_ref || s.base || '—'}</span>
          <Button
            variant="text"
            onClick={() => {
              setTarget(s.base || '');
              setDlg('target');
            }}
          >
            {t('Change target branch')}
          </Button>
          <span className="grow" />
          <span className="ab">
            {t('Ahead')} <b>{s.ahead}</b>
          </span>
          <span className="ab">
            {t('Behind')} <b>{s.behind}</b>
          </span>
          <span className="ab">
            {t('Uncommitted')} <b>{s.dirty.length}</b>
          </span>
        </div>
        {s.rebase_in_progress ? (
          <div className="conflict" style={m3 ? undefined : { marginTop: 10 }}>
            <b>
              {t('Rebase stopped in the middle: ')}
              {s.conflicts.length} {t(' files have conflicts')}
            </b>
            {s.conflicts.length ? (
              <ul>
                {s.conflicts.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            ) : null}
            <div className="btnrow" style={{ margin: 0 }}>
              <Button variant="primary" onClick={() => act.mutate('agent')} disabled={busy}>
                {t('Let the agent resolve')}
              </Button>
              <Button onClick={() => act.mutate('abort')} disabled={busy}>
                {t('Abort rebase')}
              </Button>
            </div>
          </div>
        ) : null}
        <div className="gstate">
          {stateLines(s).map((l, n) => (
            <div className="step" key={n}>
              <span className="dot" style={{ background: toneVar(l.tone, m3) }} />
              <span>
                {l.href ? (
                  <a
                    className="plain"
                    href={safeUrl(l.href)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {l.text}
                  </a>
                ) : (
                  l.text
                )}
                {l.after ?? ''}
              </span>
            </div>
          ))}
        </div>
        <div className="gact">
          <Button
            onClick={() => setDlg('commit')}
            disabled={busy || !s.dirty.length}
            title={s.dirty.length ? undefined : t('Nothing to commit')}
          >
            {t('Commit changes…')}
          </Button>
          <Button
            onClick={() => act.mutate('rebase')}
            disabled={busy || !!why.rebase}
            title={why.rebase}
          >
            {t('Rebase onto')} {base}
          </Button>
          <Button
            icon="upload"
            onClick={() => act.mutate('push')}
            disabled={busy || !!why.push}
            title={why.push}
          >
            {t('Push')}
          </Button>
          {prOpen ? (
            <Button
              variant="primary"
              icon="sync"
              onClick={() => act.mutate('update')}
              disabled={busy || !!why.prUpdate}
              title={why.prUpdate}
            >
              {t('Update PR')}
            </Button>
          ) : (
            <Button
              variant="primary"
              icon="add"
              onClick={() => setDlg('pr')}
              disabled={busy || !!why.prCreate}
              title={why.prCreate}
            >
              {t('Create draft PR')}
            </Button>
          )}
          <Button icon="block" disabled title={why.merge}>
            {t('Merge')}
          </Button>
          <span className="why">
            {t('Merge: ')}
            {why.merge}
            {t(
              '. Pushing, creating a PR and rebasing happen only when you click; PRs are always drafts.',
            )}
          </span>
        </div>
      </div>
      <div className="box">
        <h3>{t('Uncommitted changes')}</h3>
        {s.dirty.length ? (
          s.dirty.map((d) => (
            <div className="dirty" key={d.path}>
              <b>{d.status}</b>
              {d.path}
            </div>
          ))
        ) : (
          <div className="step" style={muted}>
            {t('The workspace is clean.')}
          </div>
        )}
      </div>
      {s.pr ? (
        <PrComments wid={wid} url={s.pr.url} number={s.pr.number} />
      ) : (
        <div className="box">
          <h3>{t('PR comments')}</h3>
          <div className="step" style={muted}>
            {t('No PR yet. Once a draft PR exists, its GitHub comments show here.')}
          </div>
        </div>
      )}
      <Dialog
        open={dlg === 'commit'}
        onClose={() => setDlg(null)}
        title={t('Commit changes')}
        actions={
          <>
            {cancel}
            <Button
              variant="primary"
              onClick={() => act.mutate('commit')}
              disabled={busy || !msg.trim()}
            >
              {t('Commit')}
            </Button>
          </>
        }
      >
        <div className="hint" style={m3 ? undefined : { marginBottom: 12 }}>
          {t('Commits every change in this workspace (')}
          {s.dirty.length} {t(' files')}
          {dirty.length < s.dirty.length
            ? t(', including {v0} new files', { v0: s.dirty.length - dirty.length })
            : ''}
          {t('). Does not push.')}
        </div>
        <TextArea
          value={msg}
          onChange={setMsg}
          label={t('Commit message')}
          placeholder={t('e.g. feat(panel): wire the Stop button to the write API')}
        />
      </Dialog>
      <Dialog
        open={dlg === 'pr'}
        onClose={() => setDlg(null)}
        title={t('Create draft PR')}
        actions={
          <>
            {cancel}
            <Button variant="primary" onClick={() => act.mutate('pr')} disabled={busy}>
              {t('Push and create a draft PR')}
            </Button>
          </>
        }
      >
        <div className="hint" style={m3 ? undefined : { marginBottom: 12 }}>
          {t('First pushes')} {s.branch}
          {t(', then creates a draft PR with gh into')} {base}
          {t(
            '. Empty fields are filled in: the title is the task title; the description has the task, the latest report and the commit list. The board never merges it.',
          )}
        </div>
        <TextField value={prTitle} onChange={setPrTitle} label={t('Title (optional)')} />
        <TextArea
          value={prBody}
          onChange={setPrBody}
          label={t('Description (optional)')}
          rows={5}
        />
      </Dialog>
      <Dialog
        open={dlg === 'target'}
        onClose={() => setDlg(null)}
        title={t('Change target branch')}
        actions={
          <>
            {cancel}
            <Button
              variant="primary"
              onClick={() => act.mutate('target')}
              disabled={busy || !target.trim()}
            >
              {t('Save')}
            </Button>
          </>
        }
      >
        <div className="hint" style={m3 ? undefined : { marginBottom: 12 }}>
          {t('Changes, ahead / behind, rebase and PR all use it. Stored on this workspace only.')}
        </div>
        <TextField
          value={target}
          onChange={setTarget}
          label={t('Target branch')}
          placeholder="main"
        />
      </Dialog>
      <CopyDialog
        open={!!copy}
        onClose={() => setCopy('')}
        title={t('Copy to Claude')}
        hint={t(
          'This was not dispatched by Agent Hub, so the board cannot send the message for you. Copy the text below and paste it into Claude.',
        )}
        text={copy}
      />
    </div>
  );
}
