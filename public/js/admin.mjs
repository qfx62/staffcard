// StaffCard admin (admin.staffcard.me, also /admin/). What each person sees depends on their Discord role:
// the Verification Team gets the role and vouch queues, admins get everything (see server/perms.mjs).
// The page may run on admin.staffcard.me with <base href="https://staffcard.me/">: every relative link and API call
// goes to the main site, so fetches send the login cookie with credentials: 'include'. Never use href="#…" here.
import { esc, fmtMonth } from './shared.mjs?v=21';

const $ = (id) => document.getElementById(id);
const VIEWS = {
  vouches: ['Vouches', 'Vouches waiting for review. Approve the ones from people who really worked together.'],
  roles: ['Roles', 'Staff roles waiting for review. Confirm each one with its server.'],
  'all-vouches': ['All vouches', 'Every approved, rejected and removed vouch. Admins only.'],
  accounts: ['Accounts', 'Everyone who has signed in to StaffCard. Admins only.'],
  reports: ['Reports', 'Cards people reported.'],
  listings: ['Explore listings', 'Servers that want to be listed as hiring.'],
  spotlight: ['Spotlight', 'Paid placement at the top of Explore.'],
  history: ['History', 'Every decision the team made, newest first.'],
};
const REASONS = {
  roles: ["Couldn't confirm this role with the server", 'Dates or member count look wrong', 'Server not found'],
  vouches: ['Too vague: say what you worked on together', 'Looks fake or traded', 'No sign you worked together'],
};

const state = {
  perms: {}, view: null, queue: { roles: [], vouches: [] }, sel: null, checked: new Set(), notes: new Map(), busy: false,
  tab: 'vouches', search: '', sort: 'oldest', mode: null, detailOpen: false, criteria: false,
  all: null, vTab: 'approved', open: null, accounts: null, aFilter: 'all', account: null,
  reports: null, rFilter: 'open', listings: null, lFilter: 'pending', spotlight: null, counts: {},
};

/* ---------------- helpers ---------------- */
async function api(path, body) {
  const r = await fetch(`/api/admin/${path}`, body
    ? { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    : { credentials: 'include', cache: 'no-store' });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error || 'Something went wrong. Try again.'); e.status = r.status; throw e; }
  return data;
}
function toast(msg, bad = false) {
  const t = document.createElement('div');
  t.className = `toast${bad ? ' bad' : ''}`; t.textContent = msg;
  $('toasts').append(t); setTimeout(() => t.remove(), 3600);
}
const fail = (e) => toast(e.message, true);

/** A small confirm dialog. With `input`, resolves to the typed text (or null when cancelled). */
function ask({ title, text = '', ok = 'Confirm', danger = false, input = null }) {
  const d = $('ask');
  $('askTitle').textContent = title; $('askText').textContent = text;
  $('askOk').textContent = ok; $('askOk').className = `btn${danger ? ' danger' : ''}`;
  $('askField').hidden = !input;
  $('askInput').value = input?.value || ''; $('askInput').placeholder = input?.placeholder || ''; $('askLabel').textContent = input?.label || '';
  d.showModal();
  if (input) setTimeout(() => $('askInput').focus(), 0);
  return new Promise((resolve) => {
    const done = (v) => { d.close(); $('askCancel').onclick = null; d.onsubmit = null; d.oncancel = null; resolve(v); };
    $('askCancel').onclick = () => done(null);
    d.oncancel = () => done(null);
    d.onsubmit = (e) => {
      e.preventDefault();
      if (input?.required && !$('askInput').value.trim()) { $('askInput').focus(); return; }
      done(input ? $('askInput').value.trim() : true);
    };
  });
}

const ago = (iso) => {
  const t = Date.parse(iso); if (!t) return '';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (m < 1) return 'now'; if (m < 60) return `${m}m`; if (m < 1440) return `${Math.floor(m / 60)}h`;
  const d = Math.floor(m / 1440); return d < 60 ? `${d}d` : `${Math.floor(d / 30)}mo`;
};
const date = (iso) => (Date.parse(iso) ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
const stars = (n) => { const k = Math.max(0, Math.min(5, Math.round(+n || 0))); return `<span class="stars" aria-label="${k} of 5 stars">${'★'.repeat(k)}<i>${'★'.repeat(5 - k)}</i></span>`; };
const hue = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const initials = (s) => String(s || '?').replace(/[^\p{L}\p{N} ]/gu, '').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
const mono = (s) => `<span class="mono-av" style="--h:${hue(s)}">${esc(initials(s))}</span>`;
const avatar = (url, name, cls = 'av') => `<img class="${cls}" src="${esc(url || '/img/default-avatar.png')}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.src='/img/default-avatar.png'">`;
const cardLink = (handle, label) => (handle ? `<a href="/u/${encodeURIComponent(handle)}" target="_blank" rel="noopener">${esc(label || '@' + handle)}</a>` : esc(label || 'no card'));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const months = (start, end) => {
  const s = /^(\d{4})-(\d{2})/.exec(start || ''); if (!s) return '';
  const e = /^(\d{4})-(\d{2})/.exec(end || '') || [0, new Date().getFullYear(), new Date().getMonth() + 1];
  const n = (+e[1] - +s[1]) * 12 + (+e[2] - +s[2]) + 1;
  return n < 12 ? plural(n, 'month', 'months') : `${(Math.round(n / 6) / 2).toString()} yrs`;
};
const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');

/* ---------------- navigation ---------------- */
function setCount(name, n) {
  state.counts[name] = n;
  const b = document.querySelector(`[data-count="${name}"]`);
  if (b) { b.textContent = n ? String(n) : ''; b.classList.toggle('hot', n > 0 && isQueue(name)); }
}
function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h.startsWith('queue/')) { // links from the Discord bot: #queue/role/... or #queue/vouch/...
    state.sel = h; state.detailOpen = true;
    return show(h.startsWith('queue/role/') ? 'roles' : 'vouches');
  }
  if (h === 'queue') return show('vouches'); // older link
  if (h.startsWith('account/')) { show('accounts', true); return openAccount(h.slice(8)); }
  closeDrawer(true);
  show(VIEWS[h] && allowed(h) ? h : defaultView());
}
const isQueue = (v) => v === 'vouches' || v === 'roles';
const allowed = (v) => (isQueue(v) ? state.perms.verify : state.perms.admin);
const defaultView = () => (state.perms.verify ? 'vouches' : 'accounts');
function go(view) { if (location.hash.slice(1) === view) route(); else location.hash = view; }

function show(view, keepDrawer = false) {
  if (!allowed(view)) view = defaultView();
  state.view = view;
  if (!keepDrawer) closeDrawer(true);
  for (const s of document.querySelectorAll('.view')) s.hidden = s.id !== `view-${isQueue(view) ? 'queue' : view}`;
  for (const b of document.querySelectorAll('#nav [data-view]')) {
    if (b.dataset.view === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  $('title').textContent = VIEWS[view][0]; $('subtitle').textContent = VIEWS[view][1];
  document.title = `${VIEWS[view][0]} · StaffCard admin`;
  $('side').classList.remove('open'); $('menuBtn').setAttribute('aria-expanded', 'false');
  if (isQueue(view)) { state.tab = view; state.mode = null; state.checked.clear(); renderQueue('in'); }
  else LOADERS[view]?.().catch(fail);
}

/* ---------------- review queue (inbox) ----------------
   Left: the inbox (tabs, search, sort, rows). Right: the selected review and the decision bar.
   A decision only shows its confirmation and moves on after the review API answers OK; if it fails, the item
   and the note stay so the reviewer can try again. */
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise((r) => setTimeout(r, reduced() ? 0 : ms));
const CRITERIA = {
  vouch: ['Describes real work they did together, not just "great staff".', 'Written by a real, active account (not an alt).',
    'Not traded ("vouch for vouch"), paid, or posted in bulk.', 'No harassment, slurs, or content that breaks Discord rules.',
    'We never edit a vouch: approve it as written or reject it.'],
  role: ['Confirm the role with the server: owner or admin team, a public staff list, or proof the member sends.',
    'Server, role and start date must match what the server says.', 'Member counts and dates should look plausible.',
    'If you can\'t confirm it, reject with a note saying what\'s missing.'],
};
const isVouch = (it) => it.kind !== 'role';
const when = (it) => it.submittedAt || it.createdAt || '';
const flagsOf = (it) => (isVouch(it) ? it.context?.flags || [] : []);
const allItems = () => [...state.queue.vouches, ...state.queue.roles];

/** The rows the inbox shows: current tab, search, sort. */
function items() {
  const q = state.search.trim().toLowerCase().replace(/^@/, '');
  const list = (state.tab === 'vouches' ? state.queue.vouches : state.tab === 'roles' ? state.queue.roles : allItems())
    .filter((it) => !q || [it.authorName, it.authorHandle, it.authorUsername, it.targetName, it.targetHandle, it.text,
      it.displayName, it.handle, it.server, it.role].some((x) => String(x || '').toLowerCase().includes(q)));
  const byTime = (a, b) => (when(a) < when(b) ? -1 : when(a) > when(b) ? 1 : 0);
  if (state.sort === 'newest') return list.sort((a, b) => byTime(b, a));
  if (state.sort === 'flagged') return list.sort((a, b) => flagsOf(b).length - flagsOf(a).length || byTime(a, b));
  return list.sort(byTime);
}
const current = () => allItems().find((i) => i.key === state.sel) || null;

async function loadQueue() {
  if (!state.perms.verify) return;
  const d = await api('queue');
  state.queue = { roles: d.roles, vouches: d.vouches };
  updateCounts();
  if (isQueue(state.view)) renderQueue();
}
function updateCounts() {
  const v = state.queue.vouches.length, r = state.queue.roles.length;
  setCount('vouches', v); setCount('roles', r);
}

/** The server's uploaded logo, or a coloured monogram of its name. */
const serverLogo = (it, cls = '') => `<span class="slogo-wrap ${cls}"><span class="srv-glyph" aria-hidden="true"><svg><use href="#i-server"/></svg></span>${it.logoUrl
  ? `<img class="slogo" src="${esc(it.logoUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</span>`;
const img = (url, cls) => `<img class="${cls}" src="${esc(url || '/img/default-avatar.png')}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.src='/img/default-avatar.png'">`;

function queueRow(it) {
  const flags = flagsOf(it).length;
  const lead = isVouch(it)
    ? `${avatar(it.authorAvatar, it.authorName)}${it.target?.avatar ? img(it.target.avatar, 'q-sub-av') : ''}`
    : `${serverLogo(it)}${it.owner?.avatar ? img(it.owner.avatar, 'q-sub-av') : ''}`;
  const who = isVouch(it)
    ? `<b><span>${esc(it.authorName || 'Someone')}</span><i aria-hidden="true">→</i><span>${esc(it.targetName || '@' + (it.targetHandle || ''))}</span></b>`
    : `<b><span>${esc(it.role)}</span><i aria-hidden="true">·</i><span>${esc(it.server)}</span></b>`;
  const sub = isVouch(it) ? `<span class="q-rate r${rateClass(it.rating)}">${Math.round(+it.rating || 0)}★</span> ${esc((it.text || '').slice(0, 90))}`
    : `${esc(it.owner?.name || it.displayName || '')}${it.handle ? ` · @${esc(it.handle)}` : ''}`;
  return `<li class="q-item" role="option" data-key="${esc(it.key)}" aria-selected="${state.sel === it.key}">
    <input type="checkbox" aria-label="Select" data-check ${state.checked.has(it.key) ? 'checked' : ''}>
    <span class="q-lead">${lead}</span>
    <div class="q-main">${who}<span class="q-sub">${sub}</span></div>
    <div class="q-side"><time datetime="${esc(when(it))}">${ago(when(it))}</time>
      ${flags ? `<span class="q-flag" title="${plural(flags, 'warning sign', 'warning signs')}"><svg><use href="#i-flag"/></svg>${flags}</span>` : ''}</div>
  </li>`;
}
const rateClass = (n) => { const k = Math.round(+n || 0); return k <= 2 ? 'low' : k === 3 ? 'mid' : 'high'; };

/** Redraws the inbox; `anim` is 'in' (picked a row) or 'next' (moved on after a decision) for the detail pane. */
function renderQueue(anim = null) {
  const list = items();
  if (state.sel && !allItems().some((i) => i.key === state.sel)) state.sel = null;
  if (!state.sel || !list.some((i) => i.key === state.sel)) state.sel = list[0]?.key || null;
  renderList();
  renderDetail(anim);
  $('inbox').classList.toggle('detail-open', !!state.detailOpen && !!current());
}
function renderList() {
  const list = items();
  const total = allItems().length;
  $('qList').innerHTML = list.map(queueRow).join('')
    || `<li class="q-none">${total ? 'Nothing matches your search.' : `No ${state.tab === 'all' ? 'reviews' : state.tab} waiting.`}</li>`;
  $('checkAll').checked = list.length > 0 && list.every((i) => state.checked.has(i.key));
  $('checkAll').disabled = !list.length;
  renderBulk();
}
function renderBulk() {
  const n = [...state.checked].filter((k) => allItems().some((i) => i.key === k)).length;
  $('bulk').hidden = n === 0;
  $('bulkCount').textContent = `${n} selected`;
}
function markSelected() {
  for (const li of $('qList').children) {
    const on = li.dataset.key === state.sel;
    li.setAttribute('aria-selected', String(on));
    if (on) { li.classList.remove('lit'); void li.offsetWidth; li.classList.add('lit'); }
  }
}

const ageText = (d) => (d < 1 ? 'Today' : d < 60 ? plural(d, 'day', 'days') : d < 730 ? `${Math.floor(d / 30)} months` : `${Math.floor(d / 365)} years`);
const sinceText = (iso) => { const t = Date.parse(iso); return t ? ageText(Math.floor((Date.now() - t) / 864e5)) : '–'; };
const fact = (label, value, cls = '') => `<div class="fact ${cls}"><dt>${label}</dt><dd>${value}</dd></div>`;
const ROLE_STATE = { verified: ['ok', 'Verified'], in_review: ['warn', 'In review'], rejected: ['bad', 'Not verified'], none: ['', 'Not submitted'] };

/** A person card: avatar, names, where to find them, and a few facts. */
function personCard(label, p, { fallbackName, fallbackAvatar, extraFacts = '' } = {}) {
  const name = p?.name || fallbackName || 'Unknown';
  const sub = [p?.handle ? `@${esc(p.handle)}` : '', p?.username ? `Discord: ${esc(p.username)}` : ''].filter(Boolean).join(' · ') || 'No StaffCard yet';
  return `<article class="pcard">
    <header>${img(p?.avatar || fallbackAvatar, 'pcard-av')}
      <div><small>${label}</small><b>${esc(name)}</b><span>${sub}</span></div>
      ${p?.url ? `<a class="icon-btn" href="${esc(p.url)}" target="_blank" rel="noopener" title="Open card" aria-label="Open ${esc(name)}'s card"><svg><use href="#i-ext"/></svg></a>` : ''}
    </header>
    <dl class="facts-row">
      ${p?.discordAgeDays != null ? fact('Discord account', ageText(p.discordAgeDays), p.discordAgeDays < 30 ? 'warn' : '') : ''}
      ${p?.joinedAt ? fact('On StaffCard', sinceText(p.joinedAt)) : fact('On StaffCard', 'Never signed in', 'warn')}
      ${p?.totalRoles != null ? fact('Verified roles', `${p.verifiedRoles}/${p.totalRoles}`) : ''}
      ${p?.vouches != null ? fact('Vouches', p.vouches) : ''}
      ${extraFacts}
    </dl>
  </article>`;
}

function detailRole(it) {
  const o = it.owner || {};
  const length = months(it.start, it.end);
  const others = (it.otherRoles || []).map((r) => {
    const [cls, label] = ROLE_STATE[r.state] || ROLE_STATE.none;
    return `<li><div><b>${esc(r.role)}</b> at ${esc(r.server)}<span>${esc(fmtMonth(r.start) || '?')} – ${r.end ? esc(fmtMonth(r.end)) : 'Present'}</span></div><span class="badge ${cls}">${label}</span></li>`;
  }).join('');
  return `
    <section class="case-hero">
      ${it.logoUrl ? `<div class="hero-bg" style="background-image:url('${esc(it.logoUrl)}')" aria-hidden="true"></div>` : '<div class="hero-bg tint" aria-hidden="true"></div>'}
      <div class="hero-in">
        ${serverLogo(it, 'hero-logo')}
        <div class="hero-txt"><small>Server</small><h2>${esc(it.server)}</h2>
          <div class="hero-meta"><span class="hpill role">${esc(it.role)}</span>
            <span class="hpill">${it.members ? `${Number(it.members).toLocaleString()} members` : 'Member count not given'}</span>
            <span class="hpill">${esc(fmtMonth(it.start) || '?')} – ${it.end ? esc(fmtMonth(it.end)) : 'Present'}</span></div></div>
        ${it.inviteUrl ? `<a class="btn gloss sm hero-look" href="${esc(it.inviteUrl)}" target="_blank" rel="noopener">Join server<svg><use href="#i-ext"/></svg></a>`
          : it.lookupUrl ? `<a class="btn ghost sm hero-look" href="${esc(it.lookupUrl)}" target="_blank" rel="noopener">Look up server<svg><use href="#i-ext"/></svg></a>` : ''}
      </div>
    </section>
    ${it.inviteUrl ? `<div class="invite-row ${it.nameMismatch ? 'warn' : ''}"><svg><use href="#i-${it.nameMismatch ? 'warn' : 'check'}"/></svg>
        <span>Invite <a href="${esc(it.inviteUrl)}" target="_blank" rel="noopener">discord.gg/${esc(it.invite)}</a> leads to <b>${esc(it.guildName || 'a server')}</b>${it.nameMismatch ? `, not "${esc(it.server)}". Check that it's the same server.` : '.'}</span>
        ${it.guildId ? `<span class="mono">ID ${esc(it.guildId)}</span>` : ''}</div>`
      : '<div class="invite-row warn"><svg><use href="#i-warn"/></svg><span>No invite. This role was added before invites were required. Ask the member for one, or look the server up.</span></div>'}
    <div class="case-grid">
      ${personCard('Member', o, { fallbackName: it.displayName })}
      <article class="pcard">
        <header><span class="pcard-icon"><svg><use href="#i-role"/></svg></span><div><small>The role</small><b>${esc(it.role)}</b><span>${esc(it.server)}</span></div></header>
        <dl class="facts-row">
          ${fact('From', esc(fmtMonth(it.start) || '–'))}
          ${fact('Until', it.end ? esc(fmtMonth(it.end)) : 'Present')}
          ${fact('Length', esc(length || '–'))}
          ${fact('Members', it.members ? Number(it.members).toLocaleString() : '–')}
        </dl>
      </article>
    </div>
    <figure class="glass" id="glass">
      <p class="glass-title">What they did</p>
      <blockquote>${it.summary ? esc(it.summary) : '<span class="muted">No description given.</span>'}</blockquote>
      <span class="glass-sweep" aria-hidden="true"></span>
      <svg class="glass-tick" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>
    </figure>
    ${others ? `<section class="others"><h3>Their other roles</h3><ul>${others}</ul></section>` : ''}`;
}

function detailVouch(it) {
  const c = it.context || {};
  const k = Math.max(0, Math.min(5, Math.round(+it.rating || 0)));
  const flags = c.flags || [];
  const long = (it.text || '').length > 420;
  const t = it.target || {};
  const author = { name: it.authorName, handle: it.authorHandle, username: it.authorUsername, avatar: it.authorAvatar,
    discordAgeDays: c.discordAgeDays, joinedAt: c.staffcardAgeDays != null ? new Date(Date.now() - c.staffcardAgeDays * 864e5).toISOString() : null,
    url: it.authorHandle ? `/u/${encodeURIComponent(it.authorHandle)}` : null };
  return `
    <section class="case-hero vouch r${rateClass(k)}">
      <div class="hero-bg tint" aria-hidden="true"></div>
      <div class="hero-in">
        <div class="duo">${img(it.authorAvatar, 'duo-av')}<span class="duo-arrow"><svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg></span>${img(t.avatar, 'duo-av')}</div>
        <div class="hero-txt"><small>Vouch</small><h2>${esc(it.authorName || 'Someone')} → ${esc(it.targetName || t.name || '@' + it.targetHandle)}</h2>
          <div class="hero-meta"><span class="hpill rating"><span class="rating-stars">${'★'.repeat(k)}<i>${'★'.repeat(5 - k)}</i></span><b>${k}.0</b></span>
            <span class="hpill">${it.source === 'discord' ? 'Sent from Discord' : 'Sent from the website'}</span></div></div>
      </div>
    </section>
    <figure class="glass${long ? ' long' : ''}" id="glass">
      <blockquote>${esc(it.text)}</blockquote>
      <span class="glass-sweep" aria-hidden="true"></span>
      <svg class="glass-tick" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>
    </figure>
    <div class="context">${flags.length ? flags.map((f) => `<span class="flag-chip"><svg><use href="#i-flag"/></svg>${esc(f)}</span>`).join('') : '<span class="clear-chip"><svg><use href="#i-check"/></svg>No warning signs</span>'}</div>
    <div class="case-grid">
      ${personCard('Written by', author, { extraFacts: fact('Waiting from them', c.pendingFromAuthor || 1, (c.pendingFromAuthor || 0) >= 3 ? 'warn' : '') })}
      ${personCard('For', t, { fallbackName: it.targetName })}
    </div>`;
}

function renderDetail(anim = null) {
  const it = current();
  const el = $('qDetail');
  if (!it) {
    const total = items().length;
    el.innerHTML = `<div class="cleared${anim ? ' dt-in' : ''}"><span class="cleared-mark"><svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span>
      <b>${total ? 'Pick a review' : 'Queue cleared'}</b><p>${total ? 'Choose an item on the left.' : `No ${state.tab === 'roles' ? 'roles' : 'vouches'} waiting. New ones show up here and get posted in the staff Discord.`}</p></div>`;
    return;
  }
  const kind = isVouch(it) ? 'vouch' : 'role';
  const note = state.notes.get(it.key) || '';
  const rejecting = state.mode === 'reject';
  el.innerHTML = `
    <div class="dt${anim === 'next' ? ' dt-next' : anim ? ' dt-in' : ''}">
      <header class="dt-top">
        <button type="button" class="dt-back" data-back><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>Queue</button>
        <span class="kind-pill ${kind}">${kind === 'vouch' ? 'Vouch' : 'Staff role'}</span>
        <time>Submitted ${ago(when(it))} ago · ${date(when(it))}</time>
        <button type="button" class="btn ghost sm crit-btn" data-criteria aria-expanded="${!!state.criteria}">Criteria</button>
      </header>
      <div class="criteria" ${state.criteria ? '' : 'hidden'}><b>${kind === 'vouch' ? 'Approve a vouch when' : 'Verify a role when'}</b><ul>${CRITERIA[kind].map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>
      <div class="dt-body">${kind === 'vouch' ? detailVouch(it) : detailRole(it)}</div>
      <footer class="decide${rejecting ? ' rejecting' : ''}" id="decide">
        <div class="reasons" ${rejecting ? '' : 'hidden'}>${REASONS[kind === 'vouch' ? 'vouches' : 'roles'].map((r) => `<button type="button" data-reason="${esc(r)}" aria-pressed="${note === r}">${esc(r)}</button>`).join('')}</div>
        <div class="decide-row">
          <input id="note" maxlength="300" placeholder="${rejecting ? 'Tell them what to fix (sent with the rejection)' : 'Note (optional)'}" value="${esc(note)}" aria-label="Note">
          ${rejecting ? '<button type="button" class="btn ghost" data-cancel>Cancel</button>' : ''}
          <button type="button" class="btn reject-btn" data-decide="reject"><svg><use href="#i-x"/></svg>${rejecting ? 'Confirm reject' : 'Reject'}</button>
          ${rejecting ? '' : `<button type="button" class="btn gloss" data-decide="approve"><svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>${kind === 'vouch' ? 'Approve vouch' : 'Verify role'}</button>`}
        </div>
        <p class="decide-msg" id="decideMsg" role="status" hidden></p>
      </footer>
    </div>`;
}

function setBusy(on) { for (const b of document.querySelectorAll('#decide button')) b.disabled = on; }
function decideMsg(text, kind) {
  const m = $('decideMsg'); if (!m) return;
  m.hidden = !text; m.textContent = text || ''; m.className = `decide-msg ${kind || ''}`;
}

async function decide(decision) {
  const it = current();
  if (!it || state.busy) return;
  if (decision === 'reject' && state.mode !== 'reject') { // first press shows the reasons
    state.mode = 'reject'; renderDetail(); $('note')?.focus(); return;
  }
  state.busy = true; setBusy(true); decideMsg('');
  const note = $('note')?.value.trim() || '';
  try {
    await api('review', { key: it.key, decision, note });
  } catch (e) {
    state.busy = false; setBusy(false);
    if (e.status === 409) { // someone else already handled it
      decideMsg(`${e.message} Moving on.`, 'warn');
      await wait(900); removeKeys([it.key]); state.mode = null; renderQueue('next');
      return;
    }
    decideMsg(`${e.message} Nothing was saved. Try again.`, 'bad');
    return;
  }
  // Saved: show it, then move to the next one.
  if (decision === 'approve') {
    $('glass')?.classList.add('is-approved');
    decideMsg(isVouch(it) ? 'Approved. It\'s on their card now.' : 'Verified. The badge is on their card now.', 'ok');
    await wait(520);
  } else {
    $('decide')?.classList.add('is-rejected');
    decideMsg(`Rejected. ${isVouch(it) ? it.authorName || 'The author' : it.displayName || 'The member'} gets a notification.`, 'warn');
    await wait(560);
  }
  removeKeys([it.key]);
  state.mode = null; state.busy = false;
  renderQueue('next');
}

function removeKeys(keys) {
  const list = items();
  const idx = list.findIndex((i) => i.key === state.sel);
  const gone = new Set(keys);
  const next = list.slice(idx + 1).find((i) => !gone.has(i.key)) || list.slice(0, Math.max(0, idx)).reverse().find((i) => !gone.has(i.key));
  state.queue.roles = state.queue.roles.filter((i) => !gone.has(i.key));
  state.queue.vouches = state.queue.vouches.filter((i) => !gone.has(i.key));
  for (const k of keys) { state.checked.delete(k); state.notes.delete(k); }
  state.sel = next?.key || null;
  if (!state.sel) state.detailOpen = false;
  updateCounts();
}

function select(key, { open = true } = {}) {
  if (state.busy) return;
  const changed = key !== state.sel;
  state.sel = key; state.mode = null;
  if (open && matchMedia('(max-width: 820px)').matches) state.detailOpen = true;
  markSelected();
  if (changed || state.detailOpen) renderDetail('in');
  $('inbox').classList.toggle('detail-open', !!state.detailOpen);
}
function move(step) {
  const list = items(); if (!list.length) return;
  const i = Math.max(0, Math.min(list.length - 1, list.findIndex((x) => x.key === state.sel) + step));
  select(list[i].key, { open: false });
  document.querySelector(`.q-item[data-key="${CSS.escape(state.sel)}"]`)?.scrollIntoView({ block: 'nearest' });
}

$('qSearch').addEventListener('input', (e) => { state.search = e.target.value; renderQueue(); });
$('qSort').addEventListener('change', (e) => { state.sort = e.target.value; renderQueue(); });
$('qList').addEventListener('click', (e) => {
  const li = e.target.closest('.q-item'); if (!li) return;
  if (e.target.matches('[data-check]')) {
    if (e.target.checked) state.checked.add(li.dataset.key); else state.checked.delete(li.dataset.key);
    renderBulk(); $('checkAll').checked = items().every((i) => state.checked.has(i.key));
    return;
  }
  select(li.dataset.key);
});
$('checkAll').addEventListener('change', (e) => {
  for (const i of items()) if (e.target.checked) state.checked.add(i.key); else state.checked.delete(i.key);
  renderList();
});
$('qDetail').addEventListener('click', (e) => {
  if (e.target.closest('[data-back]')) { state.detailOpen = false; $('inbox').classList.remove('detail-open'); return; }
  if (e.target.closest('[data-criteria]')) { state.criteria = !state.criteria; renderDetail(); return; }
  if (e.target.closest('[data-cancel]')) { state.mode = null; renderDetail(); return; }
  const r = e.target.closest('[data-reason]');
  if (r) { const n = $('note'); n.value = n.value === r.dataset.reason ? '' : r.dataset.reason; state.notes.set(state.sel, n.value);
    for (const b of document.querySelectorAll('[data-reason]')) b.setAttribute('aria-pressed', String(b.dataset.reason === n.value)); return; }
  const d = e.target.closest('[data-decide]');
  if (d) decide(d.dataset.decide);
});
$('qDetail').addEventListener('input', (e) => { if (e.target.id === 'note') state.notes.set(state.sel, e.target.value); });
$('qDetail').addEventListener('keydown', (e) => {
  if (e.target.id === 'note' && e.key === 'Enter' && state.mode === 'reject') { e.preventDefault(); decide('reject'); }
});
$('bulk').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-bulk]'); if (!b) return;
  const keys = [...state.checked].filter((k) => allItems().some((i) => i.key === k));
  const decision = b.dataset.bulk;
  if (!await ask({ title: `${decision === 'approve' ? 'Approve' : 'Reject'} ${plural(keys.length, 'item', 'items')}?`, text: 'Everyone gets a notification.', ok: decision === 'approve' ? 'Approve all' : 'Reject all', danger: decision === 'reject' })) return;
  try {
    const r = await api('review-bulk', { keys, decision, note: $('bulkNote').value.trim() });
    removeKeys(r.results.filter((x) => x.ok || x.error === 'Already handled.').map((x) => x.key));
    $('bulkNote').value = '';
    toast(`${r.done} done.`);
  } catch (ex) { fail(ex); }
  renderQueue('next');
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('drawer').hidden) { location.hash = 'accounts'; return; }
  if (!isQueue(state.view) || e.metaKey || e.ctrlKey || e.altKey || $('ask').open) return;
  if (e.key === 'Escape' && state.mode === 'reject') { state.mode = null; renderDetail(); return; }
  if (e.key === 'Escape' && state.detailOpen) { state.detailOpen = false; $('inbox').classList.remove('detail-open'); return; }
  if (typing()) return;
  const k = e.key.toLowerCase();
  if (k === 'j' || e.key === 'ArrowDown') { e.preventDefault(); move(1); }
  else if (k === 'k' || e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
  else if (k === 'a') decide('approve');
  else if (k === 'r') decide('reject');
  else if (k === '/') { e.preventDefault(); $('qSearch').focus(); }
  else if (k === 'x' && state.sel) { if (state.checked.has(state.sel)) state.checked.delete(state.sel); else state.checked.add(state.sel); renderList(); }
});

/* ---------------- all vouches ---------------- */
async function loadAllVouches() {
  state.all = await api('all-vouches');
  $('vCountA').textContent = state.all.approved.length; $('vCountR').textContent = state.all.rejected.length;
  renderAllVouches();
}
function renderAllVouches() {
  if (!state.all) return;
  const q = $('vSearch').value.trim().toLowerCase();
  const rows = state.all[state.vTab].filter((v) => !q || [v.author, v.authorHandle, v.authorUsername, v.targetHandle, v.targetName, v.text, v.title].some((x) => String(x || '').toLowerCase().includes(q)));
  for (const b of $('vTabs').children) b.setAttribute('aria-selected', String(b.dataset.tab === state.vTab));
  const statusBadge = (v) => (v.status === 'approved' ? '<span class="badge ok">Approved</span>' : v.status === 'removed' ? '<span class="badge bad">Removed</span>' : '<span class="badge warn">Rejected</span>');
  const head = '<colgroup><col class="c-who"><col class="c-rate"><col><col class="c-date"><col class="c-status"></colgroup><thead><tr><th>From → to</th><th>Rating</th><th>Vouch</th><th>Date</th><th>Status</th></tr></thead>';
  const body = rows.slice(0, 500).map((v) => {
    const key = `${v.status}:${v.id}`;
    const from = v.legacy ? esc(v.title || 'Older rejection') : `${esc(v.author || 'Someone')} → ${esc(v.targetName || (v.targetHandle ? '@' + v.targetHandle : 'deleted card'))}`;
    const main = `<tr class="row${state.open === key ? ' open' : ''}" data-open="${esc(key)}">
      <td><div class="who"><div><b>${from}</b><span>${v.authorHandle ? '@' + esc(v.authorHandle) : esc(v.authorUsername ? '@' + v.authorUsername : '')}${v.targetHandle ? ` → @${esc(v.targetHandle)}` : ''}</span></div></div></td>
      <td>${v.rating ? stars(v.rating) : '–'}</td>
      <td><div class="clip">${esc(v.text || (v.legacy ? 'Text not kept for older rejections' : ''))}</div></td>
      <td class="num">${date(v.at || v.date)}</td>
      <td>${statusBadge(v)}</td></tr>`;
    if (state.open !== key) return main;
    const actions = v.status === 'approved'
      ? `<input data-vnote maxlength="300" placeholder="Reason (sent to both people)"><button type="button" class="btn danger sm" data-vact="remove">Remove from card</button>`
      : v.legacy ? '<span class="meta">Only a log line was kept for this older rejection, so it can’t be restored.</span>'
        : `<button type="button" class="btn ok sm" data-vact="restore">Approve after all</button><button type="button" class="btn quiet-danger sm" data-vact="delete">Delete record</button>`;
    return `${main}<tr class="expand" data-for="${esc(key)}"><td colspan="5">
      ${v.text ? `<div class="quote">${esc(v.text)}</div>` : ''}
      <p class="meta">${v.note ? `Note: “${esc(v.note)}” · ` : ''}${v.targetHandle ? cardLink(v.targetHandle, 'Open their card') + ' · ' : ''}${v.targetId ? `<button type="button" class="btn ghost sm" data-account="${esc(v.targetId)}">Open account</button>` : ''}</p>
      <div class="expand-actions" data-vid="${esc(v.id)}" data-target="${esc(v.targetId || '')}">${actions}</div></td></tr>`;
  }).join('');
  $('vTable').innerHTML = rows.length ? head + `<tbody>${body}</tbody>` : `<tbody><tr><td class="table-empty">${q ? 'No vouches match your search.' : 'Nothing here yet.'}</td></tr></tbody>`;
}
$('vTabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (!b) return; state.vTab = b.dataset.tab; state.open = null; renderAllVouches(); });
$('vSearch').addEventListener('input', renderAllVouches);
$('vTable').addEventListener('click', async (e) => {
  const acc = e.target.closest('[data-account]'); if (acc) { location.hash = `account/${acc.dataset.account}`; return; }
  const act = e.target.closest('[data-vact]');
  if (act) {
    const box = act.closest('[data-vid]');
    const a = act.dataset.vact;
    const note = box.querySelector('[data-vnote]')?.value.trim() || '';
    const sure = a === 'remove' ? await ask({ title: 'Remove this vouch?', text: 'It disappears from their card and moves to Rejected & removed. Both people get a notification.', ok: 'Remove', danger: true })
      : a === 'delete' ? await ask({ title: 'Delete this record?', text: 'It is gone for good, and the author can vouch for this card again.', ok: 'Delete', danger: true })
        : await ask({ title: 'Approve this vouch after all?', text: 'It goes back on their card and both people get a notification.', ok: 'Approve' });
    if (!sure) return;
    act.disabled = true;
    try { await api('vouch-action', { action: a, vouchId: box.dataset.vid, targetId: box.dataset.target, note }); toast('Done.'); state.open = null; await loadAllVouches(); }
    catch (ex) { fail(ex); act.disabled = false; }
    return;
  }
  const row = e.target.closest('tr.row'); if (!row || e.target.closest('a')) return;
  state.open = state.open === row.dataset.open ? null : row.dataset.open; renderAllVouches();
});

/* ---------------- accounts ---------------- */
async function loadAccounts() {
  state.accounts = (await api('accounts')).accounts;
  renderAccounts();
}
const aMatch = { all: () => true, published: (a) => a.status === 'published' && !a.suspended, draft: (a) => a.status === 'draft', suspended: (a) => a.suspended, reported: (a) => a.reports > 0 };
function renderAccounts() {
  if (!state.accounts) return;
  for (const [f, fn] of Object.entries(aMatch)) document.querySelector(`[data-ac="${f}"]`).textContent = state.accounts.filter(fn).length;
  for (const b of $('aFilters').children) b.setAttribute('aria-pressed', String(b.dataset.f === state.aFilter));
  const q = $('aSearch').value.trim().toLowerCase().replace(/^@/, '');
  const rows = state.accounts.filter(aMatch[state.aFilter]).filter((a) => !q || [a.name, a.handle, a.username, a.id].some((x) => String(x || '').toLowerCase().includes(q)));
  const badges = (a) => [a.suspended ? '<span class="badge bad">Suspended</span>' : a.status === 'published' ? '<span class="badge ok">Published</span>' : '<span class="badge">Draft</span>',
    a.featured ? '<span class="badge accent">Spotlight</span>' : '', a.reports ? `<span class="badge warn">${plural(a.reports, 'report', 'reports')}</span>` : ''].join(' ');
  $('aTable').innerHTML = rows.length ? `<colgroup><col class="c-who"><col><col class="c-roles"><col class="c-vouch"><col class="c-date"></colgroup><thead><tr><th>Person</th><th>Status</th><th>Roles</th><th>Vouches</th><th>Joined</th></tr></thead><tbody>${rows.slice(0, 500).map((a) => `
    <tr class="row" data-id="${esc(a.id)}">
      <td><div class="who">${avatar(a.avatar, a.name).replace('class="av"', '')}<div><b>${esc(a.name)}</b><span>${a.handle ? '@' + esc(a.handle) : 'no handle'}${a.username ? ` · ${esc(a.username)}` : ''}</span></div></div></td>
      <td>${badges(a)}</td>
      <td class="num">${a.roles ? `${a.verified}/${a.roles} verified${a.inReview ? ` · ${a.inReview} waiting` : ''}` : 'No roles'}</td>
      <td class="num">${a.vouches}</td>
      <td class="num">${date(a.createdAt)}</td></tr>`).join('')}</tbody>`
    : `<tbody><tr><td class="table-empty">${q ? 'Nobody matches your search.' : 'No accounts here.'}</td></tr></tbody>`;
}
$('aFilters').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (!b) return; state.aFilter = b.dataset.f; renderAccounts(); });
$('aSearch').addEventListener('input', renderAccounts);
$('aTable').addEventListener('click', (e) => { const r = e.target.closest('tr.row'); if (r) location.hash = `account/${r.dataset.id}`; });

/* ---------------- one account (drawer) ---------------- */
function closeDrawer(silent) {
  $('drawer').hidden = true; $('drawerBg').hidden = true; state.account = null;
  if (!silent && location.hash.startsWith('#account/')) location.hash = 'accounts';
}
async function openAccount(id) {
  $('drawer').hidden = false; $('drawerBg').hidden = false;
  if (state.account?.id !== id) { $('drawer').innerHTML = '<div class="empty">Loading…</div>'; state.allVouchesOpen = false; }
  try { state.account = (await api(`account?id=${encodeURIComponent(id)}`)).account; renderAccount(); }
  catch (e) { $('drawer').innerHTML = `<div class="empty"><b>Can't open this account</b>${esc(e.message)}<br><button type="button" class="btn ghost sm" data-close>Close</button></div>`; }
}
const STATE_BADGE = { verified: '<span class="badge ok">Verified</span>', in_review: '<span class="badge warn">In review</span>', rejected: '<span class="badge bad">Not verified</span>', none: '<span class="badge">Not submitted</span>' };
function renderAccount() {
  const a = state.account;
  const status = a.suspended ? '<span class="badge bad">Suspended</span>' : a.status === 'published' ? '<span class="badge ok">Published</span>' : '<span class="badge">Draft</span>';
  const roles = a.roles.map((r) => `<div class="dr-row" data-role="${esc(r.id)}"><div>
      <b>${esc(r.role)} · ${esc(r.server)}</b> ${STATE_BADGE[r.state] || STATE_BADGE.none}
      <p>${esc(fmtMonth(r.start) || '?')} – ${r.end ? esc(fmtMonth(r.end)) : 'Present'}${r.members ? ` · ${Number(r.members).toLocaleString()} members` : ''}${r.note ? ` · Note: ${esc(r.note)}` : ''}</p></div>
      <div class="acts">${r.state !== 'verified' ? '<button type="button" class="btn ok sm" data-rstate="verified">Verify</button>' : ''}
        ${r.state === 'verified' ? '<button type="button" class="btn quiet-danger sm" data-rstate="rejected">Unverify</button>' : ''}
        ${r.state !== 'in_review' ? '<button type="button" class="btn ghost sm" data-rstate="in_review">Back to review</button>' : ''}</div></div>`).join('') || '<p class="dr-none">No roles added.</p>';
  const shownVouches = state.allVouchesOpen ? a.vouches : a.vouches.slice(0, 8);
  const vouches = shownVouches.map((v) => `<div class="dr-row" data-vid="${esc(v.id)}"><div>
      <b>${esc(v.author || 'Someone')}</b> ${stars(v.rating)}<p>${esc((v.text || '').slice(0, 220))}</p><p>${date(v.date)}${v.authorHandle ? ` · ${cardLink(v.authorHandle)}` : ''}</p></div>
      <div class="acts"><button type="button" class="btn quiet-danger sm" data-rmvouch>Remove</button></div></div>`).join('') || '<p class="dr-none">No approved vouches.</p>';
  const moreVouches = a.vouches.length > shownVouches.length ? `<button type="button" class="btn ghost sm more" data-more>Show all ${a.vouches.length} vouches</button>` : '';
  const written = a.written.length ? `<div class="tags">${a.written.slice(0, 40).map((v) => `<span>${esc(v.rating)}★ → <button type="button" class="linkish" data-account="${esc(v.targetId)}">${esc(v.targetHandle ? '@' + v.targetHandle : v.targetId)}</button></span>`).join('')}</div>` : '<p class="dr-none">None.</p>';
  const reports = a.reports.map((r) => `<div class="dr-row"><div><b>${esc(r.reason)}</b> <span class="badge${r.status === 'open' ? ' warn' : ''}">${esc(r.status)}</span><p>${esc(r.text)}</p><p>${date(r.createdAt)} · by ${esc(r.reporterName || r.reporterUsername || 'someone')}</p></div></div>`).join('') || '<p class="dr-none">No reports.</p>';
  $('drawer').innerHTML = `
    <header class="dr-head">${avatar(a.avatar, a.name, '')}
      <div><h2 id="dTitle">${esc(a.name)} ${status}${a.team ? ' <span class="badge accent">Team</span>' : ''}${a.featuredUntil ? ' <span class="badge accent">Spotlight</span>' : ''}</h2>
        <p>${a.handle ? '@' + esc(a.handle) : 'No handle'}${a.username ? ` · Discord: ${esc(a.username)}` : ''}</p></div>
      ${a.url ? `<a class="icon-btn" href="${esc(a.url)}" target="_blank" rel="noopener" title="Open card" aria-label="Open card"><svg><use href="#i-ext"/></svg></a>` : ''}
      <button type="button" class="icon-btn" data-close aria-label="Close"><svg><use href="#i-x"/></svg></button>
    </header>
    ${a.suspended ? `<div class="dr-sec"><div class="flag"><svg><use href="#i-warn"/></svg>Suspended ${date(a.suspended.at)}${a.suspended.reason ? `: ${esc(a.suspended.reason)}` : ''}. Their card is hidden everywhere.</div></div>` : ''}
    <section class="dr-sec"><h3>Overview</h3>
      <dl class="facts">
        <div><dt>Discord ID</dt><dd class="mono">${esc(a.id)}</dd></div>
        <div><dt>Joined</dt><dd>${date(a.createdAt)}</dd></div>
        <div><dt>Headline</dt><dd>${esc(a.headline || '–')}</dd></div>
        <div><dt>Vouches</dt><dd>${a.vouches.length} approved · ${a.rejectedAbout} rejected</dd></div>
        <div><dt>Spotlight</dt><dd>${a.featuredUntil ? 'Until ' + date(a.featuredUntil) : 'No'}</dd></div>
        <div><dt>Listings</dt><dd>${a.listings.map((l) => esc(l.guildName)).join(', ') || 'None'}</dd></div>
      </dl></section>
    <section class="dr-sec"><h3>Staff roles <span>${a.roles.filter((r) => r.state === 'verified').length}/${a.roles.length} verified</span></h3><div class="dr-list">${roles}</div></section>
    <section class="dr-sec"><h3>Vouches on their card <span>${a.vouches.length}</span></h3><div class="dr-list">${vouches}</div>${moreVouches}</section>
    <section class="dr-sec"><h3>Vouches they wrote <span>${a.written.length}</span></h3>${written}</section>
    <section class="dr-sec"><h3>Reports about them <span>${a.reports.length}</span></h3><div class="dr-list">${reports}</div></section>
    <section class="dr-sec"><h3>Manage</h3><div class="danger-zone">
      <div class="dz-row"><div><b>${a.suspended ? 'Unsuspend account' : 'Suspend account'}</b><p>${a.suspended ? 'Show their card again everywhere.' : 'Hides their card everywhere. They can still sign in and appeal.'}</p></div>
        <button type="button" class="btn ${a.suspended ? 'ghost' : 'quiet-danger'} sm" data-act="${a.suspended ? 'unsuspend' : 'suspend'}">${a.suspended ? 'Unsuspend' : 'Suspend'}</button></div>
      ${a.status === 'published' ? `<div class="dz-row"><div><b>Unpublish card</b><p>Turns it back into a draft. They can fix it and publish again.</p></div><button type="button" class="btn quiet-danger sm" data-act="unpublish">Unpublish</button></div>
      <div class="dz-row"><div><b>${a.featuredUntil ? 'Stop Spotlight' : 'Add to Spotlight'}</b><p>${a.featuredUntil ? `Featured until ${date(a.featuredUntil)}.` : 'Show their card at the top of Explore for 30 days.'}</p></div>
        <button type="button" class="btn ghost sm" data-act="${a.featuredUntil ? 'unfeature' : 'feature'}">${a.featuredUntil ? 'Stop' : 'Feature 30 days'}</button></div>` : ''}
      ${a.handle ? `<div class="dz-row"><div><b>Take back @${esc(a.handle)}</b><p>Frees the handle (e.g. impersonation). Their card goes back to draft until they pick a new one.</p></div><button type="button" class="btn quiet-danger sm" data-act="release-handle">Take back</button></div>` : ''}
      <div class="dz-row red"><div><b>Delete account</b><p>Removes their card, vouches they wrote, likes, reports and listings for good.</p></div><button type="button" class="btn danger sm" data-act="delete">Delete</button></div>
    </div></section>`;
}
async function accountAction(action, extra = {}) {
  const a = state.account;
  const Q = {
    suspend: { title: `Suspend ${a.name}?`, text: 'Their card is hidden everywhere. They get a notification with your reason.', ok: 'Suspend', danger: true, input: { label: 'Reason (sent to them)', placeholder: 'E.g. fake roles' } },
    unsuspend: { title: `Unsuspend ${a.name}?`, text: 'Their card becomes visible again.', ok: 'Unsuspend' },
    unpublish: { title: 'Unpublish this card?', text: 'They get a notification and can publish again after fixing it.', ok: 'Unpublish', danger: true, input: { label: 'Reason (sent to them)', placeholder: 'Optional' } },
    'release-handle': { title: `Take back @${a.handle}?`, text: 'The handle becomes free and their card goes back to draft.', ok: 'Take back', danger: true, input: { label: 'Reason (sent to them)', placeholder: 'E.g. impersonating a server' } },
    feature: { title: 'Feature for 30 days?', text: 'Their card shows at the top of Explore.', ok: 'Feature' },
    unfeature: { title: 'Stop featuring?', ok: 'Stop' },
    delete: { title: `Delete ${a.name}'s account?`, text: 'This can’t be undone.', ok: 'Delete for good', danger: true, input: { label: `Type ${a.handle ? '@' + a.handle : a.id} to confirm`, placeholder: a.handle ? '@' + a.handle : a.id, required: true } },
  }[action];
  let typed = '';
  if (Q) { const r = await ask(Q); if (r === null || r === false) return; if (typeof r === 'string') typed = r; }
  try {
    await api('account-action', { id: a.id, action, reason: typed, note: typed, confirm: typed, ...extra });
    toast('Saved.');
    loadAccounts().catch(() => {});
    if (action === 'delete') { location.hash = 'accounts'; return; }
    await openAccount(a.id);
  } catch (e) { fail(e); }
}
$('drawer').addEventListener('click', async (e) => {
  if (e.target.closest('[data-close]')) return closeDrawer();
  if (e.target.closest('[data-more]')) { state.allVouchesOpen = true; return renderAccount(); }
  const other = e.target.closest('[data-account]'); if (other) { location.hash = `account/${other.dataset.account}`; return; }
  const act = e.target.closest('[data-act]'); if (act) return accountAction(act.dataset.act);
  const rs = e.target.closest('[data-rstate]');
  if (rs) {
    const roleId = rs.closest('[data-role]').dataset.role, st = rs.dataset.rstate;
    let note = '';
    if (st === 'rejected') { const r = await ask({ title: 'Remove the Verified badge?', ok: 'Unverify', danger: true, input: { label: 'Reason (sent to them)', placeholder: 'Optional' } }); if (r === null) return; note = r; }
    try { await api('account-action', { id: state.account.id, action: 'role', roleId, state: st, note }); toast('Role updated.'); await openAccount(state.account.id); loadQueue().catch(() => {}); }
    catch (ex) { fail(ex); }
    return;
  }
  if (e.target.closest('[data-rmvouch]')) {
    const vid = e.target.closest('[data-vid]').dataset.vid;
    const note = await ask({ title: 'Remove this vouch?', text: 'Both people get a notification. You can find it later under All vouches.', ok: 'Remove', danger: true, input: { label: 'Reason', placeholder: 'E.g. alt account' } });
    if (note === null) return;
    try { await api('vouch-action', { action: 'remove', targetId: state.account.id, vouchId: vid, note }); toast('Vouch removed.'); state.all = null; await openAccount(state.account.id); }
    catch (ex) { fail(ex); }
  }
});
$('drawerBg').addEventListener('click', () => closeDrawer());

/* ---------------- reports ---------------- */
async function loadReports() {
  const d = await api('reports'); state.reports = d;
  setCount('reports', d.reports.filter((r) => r.status === 'open').length);
  if (state.view === 'reports') renderReports();
}
function renderReports() {
  const d = state.reports; if (!d) return;
  for (const b of $('rFilters').children) b.setAttribute('aria-pressed', String(b.dataset.f === state.rFilter));
  const rows = d.reports.filter((r) => (state.rFilter === 'open' ? r.status === 'open' : r.status !== 'open'));
  $('rList').innerHTML = rows.map((r) => `<article class="item" data-id="${esc(r.id)}">
    <div class="item-head"><div><h3>${esc(d.reasons[r.reason] || r.reason)} ${r.reportsOnCard > 1 ? `<span class="badge warn">${r.reportsOnCard} reports on this card</span>` : ''}${r.targetSuspended ? '<span class="badge bad">Suspended</span>' : ''}</h3>
      <p>About ${r.targetUrl ? `<a href="${esc(r.targetUrl)}" target="_blank" rel="noopener">@${esc(r.targetHandle)}</a>` : esc(r.targetName)} · from ${esc(r.reporterHandle ? '@' + r.reporterHandle : r.reporterUsername || r.reporterName)}</p></div>
      <time>${date(r.createdAt)}</time></div>
    <div class="quote">${esc(r.text)}</div>
    ${r.status === 'open' ? `<div class="item-actions"><input maxlength="300" placeholder="Note (sent to the reporter, or the reason when suspending)">
      <button type="button" class="btn ghost sm" data-account="${esc(r.targetId)}">Open account</button>
      <button type="button" class="btn ghost sm" data-ract="dismiss">Dismiss</button>
      <button type="button" class="btn ghost sm" data-ract="resolve">Resolved</button>
      <button type="button" class="btn danger sm" data-ract="suspend">Suspend card</button></div>`
      : `<p class="meta">${r.status === 'dismissed' ? 'Dismissed' : 'Resolved'}${r.action === 'suspend' ? ' · card suspended' : ''} on ${date(r.handledAt)}${r.note ? ` · “${esc(r.note)}”` : ''}</p>`}
  </article>`).join('') || `<div class="empty"><svg><use href="#i-check"/></svg><b>${state.rFilter === 'open' ? 'No open reports' : 'Nothing handled yet'}</b></div>`;
}
$('rFilters').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (b) { state.rFilter = b.dataset.f; renderReports(); } });
$('rList').addEventListener('click', async (e) => {
  const acc = e.target.closest('[data-account]'); if (acc) { location.hash = `account/${acc.dataset.account}`; return; }
  const b = e.target.closest('[data-ract]'); if (!b) return;
  if (b.dataset.ract === 'suspend' && !await ask({ title: 'Suspend this card?', text: 'It is hidden everywhere. The owner gets a notification and can appeal.', ok: 'Suspend', danger: true })) return;
  const row = b.closest('[data-id]'); b.disabled = true;
  try { await api('report', { id: row.dataset.id, action: b.dataset.ract, note: row.querySelector('input').value }); toast('Done. The reporter got a notification.'); await loadReports(); }
  catch (ex) { fail(ex); b.disabled = false; }
});

/* ---------------- Explore listings ---------------- */
async function loadListings() {
  state.listings = (await api('listings')).listings;
  setCount('listings', state.listings.filter((l) => l.status === 'pending').length);
  if (state.view === 'listings') renderListings();
}
function renderListings() {
  if (!state.listings) return;
  for (const b of $('lFilters').children) b.setAttribute('aria-pressed', String(b.dataset.f === state.lFilter));
  const rows = state.listings.filter((l) => l.status === state.lFilter);
  $('lList').innerHTML = rows.map((l) => `<article class="item" data-id="${esc(l.id)}">
    <div class="item-head"><img src="${esc(l.icon || '/logo.png')}" alt="" width="38" height="38">
      <div><h3>${esc(l.guildName)} ${l.expired ? '<span class="badge">Expired</span>' : ''}${l.featuredUntil ? '<span class="badge accent">Spotlight</span>' : ''}</h3>
      <p>${l.members ? `${Number(l.members).toLocaleString()} members · ` : ''}${esc(l.language || '')} · by ${l.owner?.handle ? cardLink(l.owner.handle) : '@' + esc(l.owner?.username || l.ownerId)} · <a href="${esc(l.invite)}" target="_blank" rel="noopener nofollow">invite</a></p></div>
      <time>${date(l.updatedAt || l.createdAt)}</time></div>
    <div><b>${esc(l.title)}</b></div>
    <div class="quote">${esc(l.description)}</div>
    ${l.requirements ? `<p class="meta">Requirements: ${esc(l.requirements)}</p>` : ''}
    <div class="tags">${(l.roles || []).map((r) => `<span>${esc(r)}</span>`).join('')}</div>
    ${l.status === 'live' ? `<p class="meta">Live until ${date(l.expiresAt)}${l.featuredUntil ? ` · Spotlight until ${date(l.featuredUntil)}` : ''}</p>` : ''}${l.note ? `<p class="meta">Note: ${esc(l.note)}</p>` : ''}
    <div class="item-actions"><input maxlength="300" placeholder="Note to the owner (optional)">
      ${l.status !== 'live' ? '<button type="button" class="btn danger sm" data-lact="reject">Reject</button><button type="button" class="btn ok sm" data-lact="approve">Approve</button>' : ''}
      ${l.status === 'live' ? `<button type="button" class="btn ghost sm" data-lact="${l.featuredUntil ? 'unfeature' : 'feature'}">${l.featuredUntil ? 'Stop Spotlight' : 'Spotlight 30 days'}</button>` : ''}
      <button type="button" class="btn quiet-danger sm" data-lact="remove">Remove</button></div>
  </article>`).join('') || `<div class="empty"><svg><use href="#i-check"/></svg><b>No listings here</b></div>`;
}
$('lFilters').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (b) { state.lFilter = b.dataset.f; renderListings(); } });
$('lList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-lact]'); if (!b) return;
  if (b.dataset.lact === 'remove' && !await ask({ title: 'Remove this listing?', text: 'The owner gets a notification.', ok: 'Remove', danger: true })) return;
  const row = b.closest('[data-id]'); b.disabled = true;
  try { await api('listing', { id: row.dataset.id, action: b.dataset.lact, note: row.querySelector('input').value, days: 30 }); toast('Saved. The owner got a notification.'); await loadListings(); }
  catch (ex) { fail(ex); b.disabled = false; }
});

/* ---------------- Spotlight ---------------- */
async function loadSpotlight() {
  const d = await api('featured'); state.spotlight = d;
  setCount('spotlight', d.requests.filter((r) => r.status === 'open').length);
  if (state.view !== 'spotlight') return;
  const reqs = [...d.requests].sort((a, b) => (a.status === 'open' ? -1 : 0) - (b.status === 'open' ? -1 : 0));
  $('sRequests').innerHTML = reqs.map((r) => `<article class="item" data-id="${esc(r.id)}">
    <div class="item-head"><div><h3>${r.kind === 'server' ? esc(r.guildName) : `Card ${r.handle ? '@' + esc(r.handle) : ''}`} · ${plural(r.months, 'month', 'months')}
      <span class="badge ${r.status === 'open' ? 'warn' : r.status === 'active' ? 'ok' : ''}">${esc(r.status)}</span></h3>
      <p>From @${esc(r.username)} · <span class="mono">${esc(r.userId)}</span></p></div><time>${date(r.createdAt)}</time></div>
    ${r.note ? `<div class="quote">${esc(r.note)}</div>` : ''}
    ${r.status === 'open' ? '<div class="item-actions"><button type="button" class="btn ghost sm" data-sact="decline">Decline</button><button type="button" class="btn ok sm" data-sact="activate">Paid: switch on</button></div>' : ''}
  </article>`).join('') || '<p class="meta">No requests yet.</p>';
  $('sActive').innerHTML = [...d.staff.map((s) => `<article class="item"><div class="item-head"><div><h3>${cardLink(s.handle, s.name)}</h3><p>Card · until ${date(s.until)}</p></div>
      <button type="button" class="btn quiet-danger sm" data-unfeature="${esc(s.handle)}">Stop</button></div></article>`),
  ...d.servers.map((s) => `<article class="item"><div class="item-head"><div><h3>${esc(s.guildName)}</h3><p>Server · until ${date(s.until)}</p></div>
      <button type="button" class="btn quiet-danger sm" data-unfeature-server="${esc(s.id)}">Stop</button></div></article>`)].join('') || '<p class="meta">Nobody is featured right now.</p>';
}
$('view-spotlight').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-sact]');
  try {
    if (b) {
      if (b.dataset.sact === 'activate' && !await ask({ title: 'Has this been paid?', text: 'It switches on right away and they get a notification.', ok: 'Switch on' })) return;
      await api('feature-request', { id: b.closest('[data-id]').dataset.id, action: b.dataset.sact });
    } else if (e.target.closest('[data-unfeature]')) await api('feature-staff', { handle: e.target.closest('[data-unfeature]').dataset.unfeature, remove: true });
    else if (e.target.closest('[data-unfeature-server]')) await api('listing', { id: e.target.closest('[data-unfeature-server]').dataset.unfeatureServer, action: 'unfeature' });
    else return;
    toast('Done.'); await loadSpotlight();
  } catch (ex) { fail(ex); }
});

/* ---------------- history ---------------- */
async function loadHistory() {
  const { history } = await api('history');
  const what = (h) => (h.type === 'review'
    ? `${h.decision === 'approve' ? 'Approved' : 'Rejected'} ${h.kind === 'role' ? 'role' : 'vouch'}${h.title ? `: ${esc(h.title)}` : ''}`
    : `${esc(String(h.action).replace(/-/g, ' '))}${h.targetHandle ? ` @${esc(h.targetHandle)}` : ''}${h.role ? ` (${esc(h.role)})` : ''}${h.guildName ? ` ${esc(h.guildName)}` : ''}`);
  $('hList').innerHTML = history.map((h) => `<li><time title="${esc(h.at)}">${date(h.at)}</time><b>${esc(h.staffName)}</b><span>${what(h)}${h.note ? ` <em>“${esc(h.note)}”</em>` : ''}</span></li>`).join('')
    || '<li><span class="meta">No decisions yet.</span></li>';
}

const LOADERS = { 'all-vouches': loadAllVouches, accounts: loadAccounts, reports: loadReports, listings: loadListings, spotlight: loadSpotlight, history: loadHistory };

/* ---------------- start ---------------- */
$('nav').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) go(b.dataset.view); });
$('reload').addEventListener('click', async () => {
  const b = $('reload'); b.disabled = true;
  try { if (isQueue(state.view)) await loadQueue(); else await LOADERS[state.view]?.(); toast('Up to date.'); }
  catch (e) { fail(e); } finally { b.disabled = false; }
});
$('menuBtn').addEventListener('click', () => { const open = $('side').classList.toggle('open'); $('menuBtn').setAttribute('aria-expanded', String(open)); });
window.addEventListener('hashchange', route);

function gate(title, text, action = '') {
  $('gate').hidden = false; $('app').hidden = true;
  $('gateTitle').textContent = title; $('gateText').textContent = text; $('gateAction').innerHTML = action;
}

(async function start() {
  let me;
  try { me = await api('me'); }
  catch (e) {
    if (e.status === 401) return gate('StaffCard Team', 'Sign in with the Discord account that has your StaffCard team role.', '<a class="btn discord" href="/api/auth/login?next=/admin/"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.3 5.3A16.5 16.5 0 0 0 15.2 4l-.5 1a15.3 15.3 0 0 0-5.4 0L8.8 4a16.4 16.4 0 0 0-4.1 1.3C2.1 9.2 1.4 13 1.8 16.7a16.6 16.6 0 0 0 5 2.5l1.1-1.7a10.7 10.7 0 0 1-1.7-.8l.4-.3a11.8 11.8 0 0 0 10.8 0l.4.3c-.5.3-1.1.6-1.7.8l1.1 1.7a16.5 16.5 0 0 0 5-2.5c.5-4.3-.8-8.1-2.9-11.4ZM8.7 14.5c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Zm6.6 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Z"/></svg>Continue with Discord</a><small class="gate-fine">Only for the StaffCard Verification Team and admins.</small>');
    if (e.status === 403) return gate('No access', 'This page is only for the StaffCard team.', '<a class="btn ghost" href="/">Back to StaffCard</a>');
    return gate("Couldn't load the dashboard", 'Check your connection and try again.', '<button type="button" class="btn ghost" onclick="location.reload()">Try again</button>');
  }
  state.perms = me.perms;
  $('meName').textContent = me.user.name; $('meRole').textContent = me.perms.admin ? 'Admin' : 'Verification Team';
  if (me.user.avatar) $('meAvatar').src = me.user.avatar;
  for (const el of document.querySelectorAll('[data-need]')) el.hidden = !state.perms[el.dataset.need];
  $('gate').hidden = true; $('app').hidden = false;
  await loadQueue().catch(fail);
  if (state.perms.admin) { loadReports().catch(() => {}); loadListings().catch(() => {}); loadSpotlight().catch(() => {}); }
  route();
})();
