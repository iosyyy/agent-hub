import { html, safeUrl } from '../html.js';
import { ciOf, prLabel, prStatusText, ago, avatar, DOC_KIND, repoShort } from '../util.js';
import { state, issues, allDocs, projectById, projectName, now, issueById, contentPort, refresh } from '../store.js';
import { api } from '../api.js';
import { wbtn } from './panel.js';
import { boardTabs, fixtureTag } from './board.js';

const V3 = 'Phase 3: publishing to claude.ai needs a switch turned on and your yes for each doc';

function docLinks(id, d) {
  // Server reply first (GET /api/v2/docs/<id> → {doc, links}); links may name issue_id / project_id or ref.
  const got = state.docs[id];
  const keys = [];
  const add = (k) => k && !keys.includes(k) && keys.push(k);
  if (got && Array.isArray(got.links)) {
    for (const l of got.links) {
      const ref = l.ref || (l.issue_id ? 'issue:' + l.issue_id : l.project_id ? 'project:' + l.project_id : l.kind && l.id ? `${l.kind}:${l.id}` : '');
      const [k, x] = String(ref).split(':');
      if (k === 'issue') {
        const i = issueById(x);
        add(i ? i.key || i.title : x);
      } else if (k === 'project') {
        const p = projectById(x);
        add(p ? p.key || p.title : x);
      }
    }
  }
  if (!keys.length && d) {
    d.issues.forEach((i) => add(i.key || i.title));
    d.projects.forEach((p) => add(p.key || p.title));
  }
  return keys;
}

export function docView() {
  const id = state.route.id;
  if (!state.loaded) return html`<div class="docview"><div class="docbar"><b>Loading…</b></div></div>`;
  if (!state.fixture && !state.docs[id]) {
    state.docs[id] = { loading: true };
    api('GET', '/api/v2/docs/' + encodeURIComponent(id))
      .then((j) => (state.docs[id] = { doc: j.doc || null, links: Array.isArray(j.links) ? j.links : [] }))
      .catch((e) => (state.docs[id] = { error: String(e.message || e) }))
      .finally(refresh);
  }
  const local = allDocs().find((x) => x.id === id);
  const got = state.docs[id] || {};
  const doc = got.doc || local;
  if (!doc) {
    if (got.loading) return html`<div class="docview"><div class="docbar"><b>Loading…</b></div></div>`;
    return html`<div class="head"><div class="crumb">Doc</div><div class="title"><h1>No such doc</h1></div></div><div class="note">${got.error || ''} <a class="link" href="#/">Back to the board</a></div>`;
  }
  const first = local && local.issues[0];
  const p = (first && projectById(first.project_id)) || (local && local.projects[0]);
  const url = state.fixture ? safeUrl(doc.url) : `http://127.0.0.1:${contentPort()}/d/${encodeURIComponent(id)}/`;
  const keys = docLinks(id, local);
  return html`<div class="docview"><div class="docbar"><span class="crumb">${p ? p.key || p.title : 'Unsorted'} / Docs /</span><b>${doc.title} · ${DOC_KIND[doc.kind] || doc.kind || 'Doc'}</b><span class="tag">${doc.kind || 'doc'}</span>${fixtureTag()}<span class="grow"></span><span style="font-size:13px;color:var(--ter)">Linked: ${keys.length ? keys.join(' · ') : '—'}</span>${wbtn('+ Link', html`data-act="pop-doclink" data-doc="${id}" aria-haspopup="listbox"`)}${url ? html`<a class="btn" href="${url}" target="_blank" rel="noopener">Open in a new tab</a>` : ''}<button class="btn" disabled title="${V3}">Publish to claude.ai (each doc needs your yes)</button></div>
 <div class="frame" data-frame-src="${url}" data-frame-title="${doc.title}"><span class="frame-note">An iframe here shows the design / spec page an agent wrote (a separate read-only port  ${contentPort()}, which cannot read the board's data)</span></div></div>`;
}

export function inboxView() {
  const list = issues().filter((i) => !i.project_id && !i.archived);
  const sug = new Map((state.board ? state.board.inbox_suggestions : []).map((s) => [s.issue_id, s]));
  const B = (label, attrs, pri = false) => wbtn(label, attrs, pri ? 'btn pri' : 'btn');
  return html`<div class="head"><div class="crumb">Requirements / Unsorted</div><div class="title"><h1>Unsorted</h1>${fixtureTag()}</div></div>
 <div class="note">Tasks with no ticket and in no spawn tree land here. Once confirmed they are marked "pinned by hand", and the automatic rules leave them alone.</div>
 <div class="inbox" data-scroll="page">${list.length ? list.map((i) => {
    const s = sug.get(i.id);
    const p = s && projectById(s.project_id);
    const id = i.id;
    const common = html`${B('New requirement', html`data-act="new-project" data-then="issue:${id}"`)}${B('Archive', html`data-act="archive" data-id="${id}" data-on="1"`)}`;
    return html`<div class="sug"><div><a class="plain" href="#/i/${encodeURIComponent(id)}"><b>${i.title}</b></a><div class="why">${p ? html`Suggested:  <b>${p.title}</b> · evidence: ${s.evidence}` : 'No suggestion'}</div></div><div class="btnrow" style="margin:0">${p ? html`${B('Confirm', html`data-act="accept" data-id="${id}" data-proj="${p.id}"`, true)}${B('Pick another requirement', html`data-act="pop-project" data-id="${id}" aria-haspopup="listbox"`)}` : html`${B('Keep in Unsorted', html`data-act="keep-inbox" data-id="${id}"`)}${B('Put in a requirement…', html`data-act="pop-project" data-id="${id}" aria-haspopup="listbox"`)}`}${common}</div></div>`;
  }) : html`<div class="empty"><h3>No unsorted tasks</h3>Every task found its requirement</div>`}</div>`;
}

export function prsView() {
  const prs = state.board ? state.board.prs : [];
  const n = now();
  return html`<div class="head"><div class="crumb">Requirements / All requirements</div><div class="title"><h1>PRs and CI</h1>${fixtureTag()}</div>${boardTabs('prs')}</div>
 <div class="page" data-scroll="page"><div style="height:12px"></div>${prs.length ? html`<div class="box">${prs.map((p) => {
    const i = issues().find((x) => x.id === p.issue_id);
    const pj = i && projectById(i.project_id);
    return html`<div class="prrow"><span class="dot" style="background:${ciOf(p).color}"></span><div class="prmain"><div><a class="plain" href="${safeUrl(p.url)}" target="_blank" rel="noopener"><b>${prLabel(p)}</b> ${p.title}</a></div><div class="m">${prStatusText(p)} · ${repoShort(p.repo)} · ${p.branch || '—'}${p.updated_at ? ` · ${ago(Date.parse(p.updated_at) / 1000, n)}` : ''}</div>${i ? html`<div class="m"><a class="link" href="#/i/${encodeURIComponent(i.id)}">${i.title}</a> · ${projectName(pj)}</div>` : ''}</div>${avatar(p.owner && p.owner.model)}</div>`;
  })}</div>` : html`<div class="empty"><h3>No open PRs</h3>PRs agents open show up here</div>`}</div>`;
}
