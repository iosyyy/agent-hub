'use client';

import { Button, cx, Icon, IconButton, Select, TextField, useSkin, useToast } from '@agent-hub/ui';
import type { Workspace } from '@shared/types';
import { useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';

import { AgentBadge } from '@/components/AgentLogo';
import { blockedText, budgetPlaceholder, parseBudget } from '@/features/issues/run-fields';
import { t } from '@/i18n';
import { AV, profileLetter } from '@/lib/board';
import { useBoard } from '@/lib/queries';

import { decideApproval, errMsg } from '../workspace-tabs/http';
import type { ApprovalRow, ChatRow } from '../workspace-tabs/types';
import { costLine, findWorkspace, money, wsName } from '../workspace-tabs/workspace';
import { ChatImages } from './ChatImages';
import { FullscreenButton, JumpToLatest, useChatFullscreen, useStickToBottom } from './chrome';
import { Composer, useComposer } from './Composer';
import { Markdown } from './Markdown';
import {
  chatKey,
  closeChat,
  createChat,
  interruptChat,
  sendMessage,
  useChatDetail,
  useIssueChats,
  usePendingApprovals,
  useSettings,
} from './queries';
import {
  type ChatItem,
  ChatStream,
  type ChatView,
  fromHistory,
  initialView,
  reduceAll,
} from './stream';

export const EXECUTOR_LABEL: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
};
const TOOL_ICON: Record<string, string> = {
  Bash: 'terminal',
  Edit: 'edit_document',
  MultiEdit: 'edit_document',
  Write: 'edit_document',
  Read: 'description',
  Grep: 'search',
  Glob: 'search',
  WebFetch: 'public',
  WebSearch: 'public',
};
export const MODE_LABEL: Record<string, string> = {
  get approve() {
    return t('approve (one by one)');
  },
};

type Source = 'fork' | 'new';

/** The path's last two segments ("agent-hub/.claude/worktrees/hub-12" -> "worktrees/hub-12" is too short; keep 4). */
export const shortDir = (d: string) =>
  d.replace(/^\/Users\/[^/]+\/code\//, '').replace(/^\/Users\/[^/]+\//, '~/');

/** Can this workspace's conversation be continued as a copy (--resume <id> --fork-session)? */
export function resumable(
  w: Workspace | null,
): { session: string; executor: 'claude' | 'codex'; label: string } | null {
  if (!w) return null;
  if (w.source === 'desktop' || w.source === 'claude-cli') {
    return w.native_id
      ? {
          session: w.native_id,
          executor: 'claude',
          label:
            w.source === 'desktop' ? t('Desktop conversation') : t('Claude Code CLI conversation'),
        }
      : null;
  }
  if (w.source === 'codex')
    return w.native_id
      ? { session: w.native_id, executor: 'codex', label: t('Codex conversation') }
      : null;
  if (w.source === 'hub-run' && w.run?.session_id && !/^gpt|codex/i.test(w.run.model || '')) {
    return {
      session: w.run.session_id,
      executor: 'claude',
      label: t('Conversation dispatched by Agent Hub'),
    };
  }
  return null;
}

export function ToolCall({ it }: { it: Extract<ChatItem, { kind: 'tool' }> }) {
  const m3 = useSkin() === 'material3';
  return (
    <details className={cx('tool', it.isError && 'bad')}>
      <summary>
        {m3 ? <Icon name={TOOL_ICON[it.name] ?? 'build'} /> : null}
        <b>{it.name}</b>
        <span className="s">{it.input}</span>
        {m3 ? <Icon name="expand_more" /> : <span className="chev">▾</span>}
      </summary>
      <pre>{it.result === undefined ? t('(no result yet)') : it.result || t('(no output)')}</pre>
    </details>
  );
}

export function ApprovalBlock({ a, onDone }: { a: ApprovalRow; onDone: () => void }) {
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const decide = async (decision: 'allow' | 'deny', remember = false) => {
    setBusy(true);
    try {
      await decideApproval(a.id, decision, remember);
      toast.show(
        decision === 'allow'
          ? remember
            ? t('{tool} is allowed for the rest of this conversation', { tool: a.tool })
            : t('Allowed')
          : t('Denied'),
        'ok',
      );
      onDone();
    } catch (e) {
      toast.show(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="approve"
      role="group"
      aria-label={t('Waiting for your approval: {tool}', { tool: a.tool })}
    >
      <b>
        {t('Waiting for your approval: ')}
        {a.tool}
      </b>
      <span className="mono">{a.input_summary || a.summary}</span>
      <div className="btnrow" style={{ margin: 0 }}>
        <Button variant={m3 ? 'tonal' : 'primary'} onClick={() => decide('allow')} disabled={busy}>
          {t('Allow')}
        </Button>
        <Button onClick={() => decide('deny')} disabled={busy}>
          {t('Deny')}
        </Button>
        <Button
          variant={m3 ? 'text' : 'secondary'}
          onClick={() => decide('allow', true)}
          disabled={busy}
        >
          {t('Allow for this conversation')}
        </Button>
      </div>
    </div>
  );
}

export function Items({ items }: { items: ChatItem[] }) {
  return (
    <>
      {items.map((it, n) => {
        if (it.kind === 'user') {
          return (
            <div className="msg u" key={n}>
              {it.text}
              <ChatImages images={it.images} />
            </div>
          );
        }
        if (it.kind === 'assistant') {
          return (
            <div className="msg a" key={n}>
              <Markdown text={it.text} />
              <ChatImages images={it.images} />
            </div>
          );
        }
        if (it.kind === 'tool')
          return it.images?.length ? (
            <Fragment key={n}>
              <ToolCall it={it} />
              <ChatImages images={it.images} />
            </Fragment>
          ) : (
            <ToolCall key={n} it={it} />
          );
        if (it.kind === 'note') {
          return (
            <div className="msg sys" key={n}>
              {it.text}
            </div>
          );
        }
        if (it.kind === 'error') {
          return (
            <div className="msg err" key={n} role="alert">
              {it.text}
            </div>
          );
        }
        const bits = [
          it.interrupted
            ? t('This turn was stopped')
            : it.isError
              ? t('This turn failed')
              : t('This turn finished'),
        ];
        if (it.cost !== null) bits.push(t('Cost {v0}', { v0: money(it.cost) }));
        if (it.duration !== null) bits.push(t('{v0} s', { v0: it.duration.toFixed(1) }));
        return (
          <div className="result" key={n}>
            {bits.join(' · ')}
          </div>
        );
      })}
    </>
  );
}

/** Live view of one chat: history, then the SSE stream folded in (delta batching, reconnect with the last id). */
function useChatView(id: string, detail: ReturnType<typeof useChatDetail>) {
  const qc = useQueryClient();
  const [view, setView] = useState<ChatView | null>(null);
  const [status, setStatus] = useState<'open' | 'reconnecting' | 'closed'>('closed');
  const [seeded, setSeeded] = useState('');
  // whether the stream must replay the last turn (see the seed below)
  const [seededRunning, setSeededRunning] = useState(false);
  const data = detail.data;
  // seed from a fresh read (the query refetches on mount), never from a cache entry left by an earlier pane
  if (data && !detail.isFetching && seeded !== id) {
    setSeeded(id);
    const running = data.chat.state === 'running';
    // a running turn, or a chat with no history yet (its first turn may start before the stream opens), needs the
    // server's replay; a finished turn is already in the history
    setSeededRunning(running || !data.messages.length);
    setView(
      initialView(fromHistory(data.messages, running), data.chat.state, data.chat.cost_usd ?? null),
    );
  }
  const ready = !!data && seeded === id;
  useEffect(() => {
    if (!id || !ready) return;
    const s = new ChatStream({
      url: `/api/v2/chats/${encodeURIComponent(id)}/stream`,
      replay: seededRunning,
      onEvents: (evs) => {
        setView((v) => (v ? reduceAll(v, evs) : v));
        if (evs.some((e) => e.event === 'result')) qc.invalidateQueries({ queryKey: chatKey(id) });
        if (evs.some((e) => e.event === 'tool')) qc.invalidateQueries({ queryKey: ['approvals'] });
      },
      onStatus: setStatus,
    });
    s.start();
    return () => {
      s.stop();
      qc.invalidateQueries({ queryKey: chatKey(id) });
    };
  }, [id, ready, qc, seededRunning]);
  return { view, setView, status };
}

export type ChatPaneProps = {
  /** An existing chat (GET /api/v2/chats/<id>); without it the pane starts a new one. */
  chatId?: string;
  /** The workspace a new chat runs in (its directory) and may continue. */
  wid?: string;
  issueId?: string;
  /** Inside a workspace tab (`.chat.inline`) instead of the right-hand pane next to the board. */
  inline?: boolean;
  onCreated?: (id: string) => void;
  onOpenChat?: (id: string) => void;
  onClose?: () => void;
};

/** The chat pane (docs/api-v3.md § K; design/v2-workspace.html 5 · design/board-m3.html 2 chat pane). */
export function ChatPane({
  chatId: givenId = '',
  wid = '',
  issueId = '',
  inline,
  onCreated,
  onOpenChat,
  onClose,
}: ChatPaneProps) {
  // a chat this pane created itself (when the parent does not take over the id through onCreated)
  const [ownId, setOwnId] = useState('');
  const chatId = givenId || ownId;
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  const qc = useQueryClient();
  const { data: boardData } = useBoard();
  const board = boardData?.board;
  const caps = board?.capabilities;
  const settings = useSettings();
  const { workspace, issue } = findWorkspace(board, wid);
  const iid = issueId || issue?.id || '';
  const detail = useChatDetail(chatId);
  const chat: ChatRow | undefined = detail.data?.chat;
  const { view, setView, status } = useChatView(chatId, detail);
  const running = view?.state === 'running';
  const fresh = !chatId;

  // ---- new-chat choices
  const src = resumable(workspace);
  const [sourcePick, setSource] = useState<Source | null>(null);
  const source: Source = src ? (sourcePick ?? 'fork') : 'new';
  const profiles = useMemo(() => {
    const execOf = (name: string) =>
      settings.data?.profiles[name]?.executor ?? (/codex/i.test(name) ? 'codex' : 'claude');
    const label = (name: string, fallback: string) =>
      board?.agents.find((a) => a.profile === name)?.label || fallback || name;
    return (caps?.profiles ?? [])
      .map((p) => ({
        name: p.name,
        label:
          label(p.name, p.label) +
          (p.blocked
            ? t(' (unavailable for now: {v0})', { v0: blockedText(p.blocked.reason) })
            : ''),
        executor: execOf(p.name),
        blocked: !!p.blocked,
      }))
      .filter((p) => p.executor === 'claude' || p.executor === 'codex');
  }, [caps, settings.data, board]);
  const wantExec = fresh && source === 'fork' && src ? src.executor : null;
  const choices = wantExec ? profiles.filter((p) => p.executor === wantExec) : profiles;
  const [profilePick, setProfile] = useState('');
  const defaultProfile = settings.data?.default_profile || caps?.default_profile || '';
  const profile =
    choices.find((p) => p.name === profilePick)?.name ??
    choices.find((p) => p.name === defaultProfile && !p.blocked)?.name ??
    choices.find((p) => !p.blocked)?.name ??
    choices[0]?.name ??
    '';
  const executor = profiles.find((p) => p.name === profile)?.executor ?? 'claude';
  const modes = [...(caps?.permission_modes ?? ['default', 'acceptEdits', 'plan'])];
  if (executor === 'claude' && !modes.includes('approve')) modes.push('approve');
  const [modePick, setMode] = useState('');
  const mode = modes.includes(modePick)
    ? modePick
    : modes.includes(caps?.default_permission_mode ?? '')
      ? caps!.default_permission_mode
      : (modes[0] ?? 'default');
  // empty = no limit (or the configured default, when there is one)
  const [budget, setBudget] = useState('');
  const parsed = parseBudget(budget);
  const budgetBad = parsed === 'bad';
  const budgetValue = parsed === 'bad' ? null : parsed;
  const defaultBudget =
    typeof caps?.default_budget_usd === 'number' && caps.default_budget_usd > 0
      ? caps.default_budget_usd
      : null;
  const prev = useIssueChats(fresh ? iid : '');
  // a new chat with no workspace behind it (⌘K / board "New chat") needs a repo to run in
  const repos = (caps?.repos ?? []).filter((r) => r.path);
  const needRepo = fresh && !wid && !workspace;
  const [repoPick, setRepo] = useState('');
  const repo =
    repos.find((r) => r.short === repoPick)?.short ??
    repos.find((r) => r.short === issue?.repo || r.name === issue?.repo)?.short ??
    repos[0]?.short ??
    '';

  // ---- composer
  const comp = useComposer();
  const { text, atts } = comp;
  const [sending, setSending] = useState(false);
  const msgs = useRef<HTMLDivElement>(null);
  const approvals = usePendingApprovals(!!chatId && running && chat?.permission_mode === 'approve');
  const mine = (approvals.data ?? board?.approvals ?? []).filter(
    (a) => a.run_id === `chat:${chatId}` && a.state === 'pending',
  ) as ApprovalRow[];

  const itemCount = view?.items.length ?? 0;
  const lastText = view?.items[itemCount - 1];
  const lastLen = lastText && lastText.kind === 'assistant' ? lastText.text.length : 0;
  const { atBottom, toBottom } = useStickToBottom(msgs, [itemCount, lastLen, mine.length]);
  const fs = useChatFullscreen();

  /** The user's message for a chat created in this send; added once that chat's view is seeded. */
  const pendingUser = useRef<{ id: string; item: ChatItem } | null>(null);
  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    if (budgetBad) {
      toast.show(t('The budget must be a number above 0 (dollars), or empty = no cap'), 'error');
      return;
    }
    setSending(true);
    const images = atts.map((a) => a.path);
    const userItem: ChatItem = { kind: 'user', text: body, images: atts.map((a) => a.url) };
    let id = chatId;
    try {
      if (!id) {
        const r = await createChat({
          executor: executor === 'codex' ? 'codex' : 'claude',
          profile: profile || undefined,
          wid: wid || undefined,
          ...(needRepo && repo ? { repo } : {}),
          issue_id: iid || undefined,
          permission_mode: mode,
          ...(budgetValue !== null ? { budget_usd: budgetValue } : {}),
          ...(source === 'fork' && src ? { resume_session: src.session, fork: true } : {}),
        });
        id = r.chat.id;
        // the header has the chat right away; its history is read back when the pane mounts it
        qc.setQueryData(chatKey(id), { chat: r.chat, messages: [] });
        // the view for the new id is seeded on the next render; the user's message joins it there
        pendingUser.current = { id, item: userItem };
        if (onCreated) onCreated(id);
        else setOwnId(id);
      } else {
        setView((v) => (v ? { ...v, items: [...v.items, userItem] } : v));
      }
      await sendMessage(id, body, images);
      comp.clear();
    } catch (e) {
      if (pendingUser.current?.item === userItem) pendingUser.current = null;
      setView((v) => (v ? { ...v, items: v.items.filter((x) => x !== userItem) } : v));
      toast.show(errMsg(e), 'error');
    } finally {
      setSending(false);
    }
  };
  useEffect(() => {
    const p = pendingUser.current;
    if (p && p.id === chatId && view) {
      pendingUser.current = null;
      setView((v) => {
        if (!v || v.items.includes(p.item)) return v;
        // the fresh read may already hold the message (the CLI wrote it before the history was read)
        const last = [...v.items].reverse().find((x) => x.kind === 'user');
        if (last && last.kind === 'user' && p.item.kind === 'user' && last.text === p.item.text)
          return v;
        return { ...v, items: [...v.items, p.item] };
      });
    }
  }, [chatId, view, setView]);

  const stop = async () => {
    try {
      await interruptChat(chatId);
    } catch (e) {
      toast.show(errMsg(e), 'error');
    }
  };
  const close = async () => {
    if (chatId) {
      try {
        await closeChat(chatId);
      } catch (e) {
        toast.show(errMsg(e), 'error');
      }
    }
    setOwnId('');
    onClose?.();
  };

  // ---- header
  const pname = chat?.profile || profile;
  const letter = profileLetter(pname || 'c');
  const dir = chat?.dir || workspace?.worktree || workspace?.run?.worktree || '';
  const title =
    chat?.title ||
    (workspace
      ? issue?.title && !fresh
        ? issue.title
        : `${fresh ? t('New chat · ') : ''}${wsName(workspace)}`
      : fresh
        ? t('New chat')
        : t('Conversation'));
  const sub = [
    EXECUTOR_LABEL[chat?.executor || executor] ?? (chat?.executor || executor),
    shortDir(dir),
  ]
    .filter(Boolean)
    .join(' · ');
  const cost = view?.cost ?? chat?.cost_usd ?? 0;
  const lim = chat ? chat.budget_usd : (budgetValue ?? defaultBudget);
  const over = typeof lim === 'number' && cost > lim;
  const modeOptions = (chat ? [chat.permission_mode] : modes).map((m) => ({
    value: m,
    label: MODE_LABEL[m] ?? m,
  }));
  const profileOptions = (
    chat
      ? [
          {
            name: chat.profile,
            label: profiles.find((p) => p.name === chat.profile)?.label || chat.profile,
          },
        ]
      : choices
  ).map((p) => ({
    value: p.name,
    label: p.label,
  }));
  const lastItem = view?.items[view.items.length - 1];
  const typing = running && !(lastItem && lastItem.kind === 'assistant' && lastItem.streaming);

  return (
    <aside className={cx('chat', inline && 'inline', fs.full && 'chat-full')} aria-label={t('Chat pane')}>
      <div className="ch">
        <AgentBadge
          name={`${pname || ''} ${chat?.executor || executor || ''}`}
          letter={letter}
          color={AV[letter] ?? '#9fadbc'}
        />
        <div className="tt">
          <b>{title}</b>
          <span>{sub}</span>
        </div>
        <span className="grow" />
        <FullscreenButton full={fs.full} onToggle={fs.toggle} />
        {onClose || chatId ? (
          <IconButton
            icon="close"
            glyph="✕"
            label={chatId ? t('Close the chat') : t('Close')}
            onClick={close}
          />
        ) : null}
      </div>
      <div className="cfg">
        {/* model / permission / budget are choices for a new conversation only */}
        {fresh ? (
          <>
            <Select
              label={t('Model')}
              value={profile}
              onChange={setProfile}
              options={profileOptions}
            />
            <Select
              label={t('Permissions')}
              value={mode}
              onChange={setMode}
              options={modeOptions}
            />
          </>
        ) : null}
        {fresh ? (
          <TextField
            value={budget}
            onChange={setBudget}
            label={m3 ? t('Budget') : t('Budget $')}
            prefix={m3 ? '$' : undefined}
            className={m3 ? 'budget' : undefined}
            placeholder={budgetPlaceholder(caps?.default_budget_usd)}
            ariaLabel={t('Budget (dollars)')}
          />
        ) : null}
        <span
          className={over ? 'cost over' : 'cost'}
          title={t('Spent in this conversation / budget cap per process')}
        >
          {fresh
            ? typeof lim === 'number' && lim > 0
              ? t('cap {v0}', { v0: money(lim) })
              : t('no cap')
            : costLine(cost, lim)}
        </span>
      </div>
      <div className="msgs" ref={msgs} aria-live="polite">
        {fresh ? (
          <div className="chat-new">
            <div className="hint">
              {src ? (
                <>
                  {t('To continue this ')}
                  {src.label}
                  {t(' chat, ')}
                  <b>{t('a copy is made')}</b>
                  {t(
                    ' (--fork-session) and the original is not written to; or start a new chat in this directory.',
                  )}
                </>
              ) : needRepo ? (
                t(
                  "Pick a repo to start a new chat in its directory. Chats are kept in Claude Code / Codex's own records and also open with claude --resume.",
                )
              ) : (
                t(
                  "Start a new chat in this workspace's directory. Chats are kept in Claude Code / Codex's own records and also open with claude --resume.",
                )
              )}
            </div>
            {needRepo ? (
              repos.length ? (
                <SourcePick
                  label={t('Which repo')}
                  value={repo}
                  onChange={setRepo}
                  options={repos.map((r) => ({
                    id: r.short,
                    label: t('New chat in {name}', { name: r.name }),
                    sub: `${r.side} · ${shortDir(r.path || '')}`,
                  }))}
                />
              ) : (
                <div className="msg err" role="alert">
                  {t(
                    'No repo has a local path yet, so no new chat can be started; fill in the path under Repos in Settings.',
                  )}
                </div>
              )
            ) : null}
            {src ? (
              <SourcePick
                value={source}
                onChange={setSource}
                options={[
                  {
                    id: 'fork',
                    label: t('Continue "{v0}" (as a copy)', {
                      v0: workspace?.title || issue?.title || wsName(workspace!),
                    }),
                    sub: `${src.label} · ${workspace?.model || ''}`.replace(/ · $/, ''),
                  },
                  {
                    id: 'new',
                    label: t('New chat in this directory'),
                    sub: shortDir(dir) || t('Workspace directory'),
                  },
                ]}
              />
            ) : null}
            {(prev.data ?? []).length ? (
              <div className="btnrow" style={{ margin: 0 }}>
                {(prev.data ?? []).slice(0, 4).map((c) => (
                  <Button key={c.id} variant="text" onClick={() => onOpenChat?.(c.id)}>
                    {t('Continue: ')}
                    {c.title || shortDir(c.dir)}
                    {t(' (')}
                    {c.turns ?? 0} {t(' turns)')}
                  </Button>
                ))}
              </div>
            ) : null}
          </div>
        ) : detail.isLoading ? (
          <div className="msg sys">{t('Reading the conversation…')}</div>
        ) : detail.error ? (
          <div className="msg err" role="alert">
            {t('Cannot read this conversation: ')}
            {errMsg(detail.error)}
          </div>
        ) : (
          <>
            {view && !view.items.length ? (
              <div className="msg sys">{t('No messages yet. Say the first thing.')}</div>
            ) : null}
            <Items items={view?.items ?? []} />
            {mine.map((a) => (
              <ApprovalBlock
                key={a.id}
                a={a}
                onDone={() => qc.invalidateQueries({ queryKey: ['approvals'] })}
              />
            ))}
            {typing ? (
              <div className="typing">
                {m3 ? (
                  <md-circular-progress
                    indeterminate
                    style={{ '--md-circular-progress-size': '20px' } as React.CSSProperties}
                  />
                ) : (
                  <i />
                )}
                {t('Writing…')}
              </div>
            ) : null}
            {status === 'reconnecting' ? (
              <div className="msg sys">{t('Connection lost; reconnecting…')}</div>
            ) : null}
            {view?.state === 'closed' ? (
              <div className="msg sys">
                {t('The conversation is closed; sending another message reopens it with --resume.')}
              </div>
            ) : null}
          </>
        )}
        <JumpToLatest show={!atBottom && !fresh} onClick={toBottom} />
      </div>
      <Composer
        c={comp}
        onSend={() => void send()}
        canSend={!sending && !running && !!text.trim() && !(needRepo && !repo)}
        sendLabel={fresh ? t('Start chat') : t('Send')}
        placeholder={
          fresh
            ? t('First message… (⌘↵ to send, images can be pasted)')
            : t('Continue… (⌘↵ to send, images can be pasted)')
        }
        extra={
          running ? (
            <Button icon="stop" onClick={stop}>
              {t('Stop')}
            </Button>
          ) : null
        }
      />
    </aside>
  );
}

function SourcePick<T extends string>({
  value,
  onChange,
  options,
  label = t('How to start'),
}: {
  value: T;
  onChange: (v: T) => void;
  options: { id: T; label: string; sub: string }[];
  label?: string;
}) {
  const m3 = useSkin() === 'material3';
  if (m3) {
    return (
      <div className="who" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <label
            key={o.id}
            className={o.id === value ? 'on' : undefined}
            onClick={() => onChange(o.id)}
          >
            <md-radio name={`chat-${label}`} checked={o.id === value} aria-label={o.label} />
            <span>
              {o.label}
              <small>{o.sub}</small>
            </span>
          </label>
        ))}
      </div>
    );
  }
  return (
    <div className="opts" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <div
          key={o.id}
          className={o.id === value ? 'opt on' : 'opt'}
          role="radio"
          aria-checked={o.id === value}
          tabIndex={0}
          onClick={() => onChange(o.id)}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onChange(o.id)}
        >
          {o.label}
          <small>{o.sub}</small>
        </div>
      ))}
    </div>
  );
}
