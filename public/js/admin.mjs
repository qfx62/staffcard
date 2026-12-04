// StaffCard team dashboard. What each person sees depends on their Discord role (see server/perms.mjs).
import { esc, fmtMonth, toast } from './shared.mjs?v=19';

const $ = (id) => document.getElementById(id);
const nav = $('queueNav');
const list = $('list');
const status = $('status');
const refresh = $('refresh');
const labels = { all: 'All reviews', roles: 'Role verification', vouches: 'Vouches' };
const PAGES = {
  reviews: ['Review queue', 'Verify staff roles and review vouches.'],
  listings: ['Server listings', 'Servers that want to be on Explore.'],
  reports: ['Reports', 'Cards people reported. Admins only.'],
  cards: ['Cards & vouches', 'Manage a single card.'],
  featured: ['Featured', 'Paid spots at the top of Explore.'],
  history: ['History', 'What the team decided, and when.'],
};
const REJECT_REASONS = {
  roles: ["Couldn't confirm this role with the server", 'Dates or member count look wrong', 'Server or invite not found'],
  vouches: ['Too vague: say what you worked on together', 'Looks fake or self-made', 'No sign you worked together'],
};
const drafts = new Map();
const pending = new Set();
const selected = new Set();
let items = [];
let filter = 'all';
let page = 'reviews';
let perms = {};
let ready = false;
let loading = false;
let cursor = -1;

const icon = (name) => `<svg class="ico" aria-hidden="true"><use href="#icon-${name}"/></svg>`;
const profileLink = (url, handle) => (url && handle ? `<a href="${esc(url)}" target="_blank" rel="noopener">@${esc(handle)}</a>` : '');
const day = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '–');

function age(timestamp) {
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  const days = Math.floor(minutes / 1440);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

async function api(path, body) {
  const r = await fetch(`/api/admin/${path}`, body ? { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    : { credentials: 'same-origin', cache: 'no-store' });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error || 'Something went wrong.'); e.status = r.status; throw e; }
  return data;
}

/* =================== reviews =================== */
function entry(item) {
  const role = item.category === 'roles';
  const title = role ? `${esc(item.role)} at ${esc(item.server)}` : `${esc(item.authorName)} → ${esc(item.targetName)}`;
  const target = profileLink(item.url, role ? item.handle : item.targetHandle);
  const author = item.authorHandle ? profileLink(`/u/${encodeURIComponent(item.authorHandle)}`, item.authorHandle) : (item.authorUsername ? `@${esc(item.authorUsername)} (no card)` : 'Author has no public card');
  const byline = role ? [esc(item.displayName), target].filter(Boolean).join(' · ') : [author, target && `For ${target}`, item.source === 'discord' ? 'via Discord' : ''].filter(Boolean).join(' · ');
  const dates = [fmtMonth(item.start), item.end ? fmtMonth(item.end) : 'Present'].filter(Boolean).join(' – ');
  const members = Number(item.members);
  const ctx = item.context;
  const flags = ctx?.flags?.length ? `<ul class="adm-flags">${ctx.flags.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : '';
  const facts = ctx ? `<p class="adm-facts">Discord account: ${ctx.discordAgeDays != null ? `${ctx.discordAgeDays} days old` : 'unknown'} · StaffCard: ${ctx.staffcardAgeDays != null ? `${ctx.staffcardAgeDays} days` : 'never signed in'}</p>` : '';
  const detail = role
    ? `<p>${esc(dates)}${members > 0 ? ` · ${members.toLocaleString()} members` : ''}</p>${item.summary ? `<p>${esc(item.summary)}</p>` : ''}`
    : `<p class="review-rating">${'★'.repeat(+item.rating || 0)}${'☆'.repeat(5 - (+item.rating || 0))} ${esc(item.rating)}/5</p><blockquote>${esc(item.text)}</blockquote>${facts}${flags}`;
  const disabled = pending.has(item.key) ? ' disabled' : '';
  const reasons = REJECT_REASONS[item.category].map((r) => `<button type="button" class="adm-chip" data-reason="${esc(r)}"${disabled}>${esc(r)}</button>`).join('');

  return `<article class="review-entry${selected.has(item.key) ? ' picked' : ''}${ctx?.flags?.length ? ' flagged' : ''}" data-key="${esc(item.key)}">
    <div class="review-entry-head">
      <label class="adm-pick"><input type="checkbox" data-pick${selected.has(item.key) ? ' checked' : ''}${disabled}><span class="sr">Select</span></label>
      <span class="review-entry-icon${role ? '' : ' vouch'}">${icon(role ? 'role' : 'vouch')}</span>
      <div class="review-entry-heading"><h3>${title}</h3>${byline ? `<p>${byline}</p>` : ''}</div>
      ${item.timestamp ? `<time datetime="${new Date(item.timestamp).toISOString()}">${age(item.timestamp)}</time>` : ''}
    </div>
    <div class="review-entry-body">
      ${detail}
      <div class="adm-reasons">${reasons}</div>
      <div class="review-decision">
        <label><span class="sr">Decision note</span><input maxlength="300" placeholder="Note (shown to the person, optional)" value="${esc(drafts.get(item.key))}"${disabled}></label>
        <button type="button" class="review-button reject" data-decision="reject"${disabled}>Reject</button>
        <button type="button" class="review-button approve" data-decision="approve"${disabled}>${role ? 'Verify role' : 'Approve vouch'}</button>
      </div>
    </div>
  </article>`;
}

function shownItems() {
  const terms = $('search').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const flag = $('flagFilter').value;
  const shown = items.filter((item) => (filter === 'all' || item.category === filter) && terms.every((t) => item.searchText.includes(t))
    && (!flag || (flag === 'flagged') === !!item.context?.flags?.length));
  if ($('sort').value === 'newest') shown.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
  return shown;
}

function renderCounts(extra = {}) {
  const roleCount = items.filter((item) => item.category === 'roles').length;
  const totals = { all: items.length, roles: roleCount, vouches: items.length - roleCount, ...counts, ...extra };
  for (const el of document.querySelectorAll('[data-count]')) {
    const v = totals[el.dataset.count];
    el.textContent = v ?? '';
    if (el.tagName === 'SPAN') el.hidden = !v;
  }
  return totals;
}
const counts = {};

function render() {
  const totals = renderCounts();
  for (const b of nav.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.page === page && (page !== 'reviews' || b.dataset.filter === filter)));
  $('queueTitle').textContent = labels[filter];
  const oldest = items.find((item) => item.timestamp);
  $('oldest').innerHTML = oldest ? `<p><strong>${age(oldest.timestamp)}</strong>${oldest.category === 'roles' ? 'Role verification' : 'Vouch review'}</p>` : `<p>${items.length ? 'Submission date unavailable.' : 'Nothing waiting for review.'}</p>`;
  const shown = shownItems();
  for (const k of [...selected]) if (!shown.some((i) => i.key === k)) selected.delete(k);
  $('resultCount').textContent = `${shown.length} of ${totals[filter]} pending`;
  list.innerHTML = shown.length ? shown.map(entry).join('') : `<div class="review-empty">${icon('check')}<strong>${totals[filter] ? 'No matching reviews' : 'All caught up'}</strong>${totals[filter] ? 'Try a different search or filter.' : 'Nothing is waiting in this queue.'}</div>`;
  $('bulkBar').hidden = !shown.length;
  $('selectAll').checked = shown.length > 0 && selected.size === shown.length;
  $('selCount').textContent = selected.size ? `${selected.size} selected` : 'Select all';
  $('bulkApprove').disabled = $('bulkReject').disabled = !selected.size || pending.size > 0;
  refresh.disabled = loading || pending.size > 0;
  if (cursor >= 0) list.querySelectorAll('.review-entry')[cursor]?.classList.add('cursor');
}

function showState(title, description, action = '') {
  status.hidden = false;
  status.innerHTML = `<strong>${title}</strong>${description}${action}`;
}

async function loadQueue() {
  if (loading || pending.size) return;
  loading = true; refresh.disabled = true;
  try {
    const data = await api('queue');
    items = ['roles', 'vouches'].flatMap((category) => data[category].map((item) => ({
      ...item, category,
      timestamp: Date.parse(category === 'roles' ? item.submittedAt : item.createdAt) || null,
      searchText: [item.role, item.server, item.displayName, item.handle, item.summary, item.authorName, item.authorHandle, item.authorUsername, item.targetName, item.targetHandle, item.text]
        .filter(Boolean).join(' ').toLowerCase(),
    }))).sort((a, b) => (a.timestamp ?? Infinity) - (b.timestamp ?? Infinity));
  } catch (e) { if (ready) toast(e.message); else throw e; }
  finally { loading = false; refresh.disabled = pending.size > 0; }
  if (page === 'reviews') { render(); jumpToLinked(); } else renderCounts();
}

// Links from Discord's review queue open /admin/#<queue key>: show that item and highlight it.
let jumped = false;
function jumpToLinked() {
  if (jumped || !location.hash.startsWith('#queue/')) return;
  jumped = true;
  const key = decodeURIComponent(location.hash.slice(1));
  const find = () => [...list.querySelectorAll('[data-key]')].find((el) => el.dataset.key === key);
  let row = find();
  if (!row && filter !== 'all') { filter = 'all'; render(); row = find(); }
  if (!row) { toast('That item was already reviewed.'); return; }
  row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  row.classList.add('linked');
  setTimeout(() => row.classList.remove('linked'), 4000);
}

async function decideOne(row, decision) {
  const key = row.dataset.key;
  if (pending.has(key)) return;
  const note = row.querySelector('.review-decision input').value;
  pending.add(key);
  row.querySelectorAll('button,input').forEach((el) => { el.disabled = true; });
  row.classList.add(decision === 'approve' ? 'leaving-ok' : 'leaving-no');
  try {
    await api('review', { key, decision, note });
    toast(decision === 'approve' ? 'Approved. They got a notification.' : 'Rejected. They got a notification.');
    await new Promise((r) => setTimeout(r, 260));
    items = items.filter((item) => item.key !== key); drafts.delete(key); selected.delete(key);
  } catch (e) {
    if (e.status === 409) { items = items.filter((item) => item.key !== key); toast(e.message); }
    else { toast(e.message); row.classList.remove('leaving-ok', 'leaving-no'); }
  } finally { pending.delete(key); render(); }
}

async function decideBulk(decision) {
  const keys = [...selected];
  if (!keys.length) return;
  if (!confirm(`${decision === 'approve' ? 'Approve' : 'Reject'} ${keys.length} item${keys.length > 1 ? 's' : ''}?`)) return;
  keys.forEach((k) => pending.add(k)); render();
  try {
    const r = await api('review-bulk', { keys, decision, note: $('bulkNote').value });
    const done = new Set(r.results.filter((x) => x.ok || /handled/i.test(x.error || '')).map((x) => x.key));
    items = items.filter((i) => !done.has(i.key));
    toast(`${r.done} ${decision === 'approve' ? 'approved' : 'rejected'}${r.done < keys.length ? `, ${keys.length - r.done} skipped` : ''}.`);
    selected.clear(); $('bulkNote').value = '';
  } catch (e) { toast(e.message); }
  finally { keys.forEach((k) => pending.delete(k)); render(); }
}

list.addEventListener('input', (e) => { if (e.target.matches('.review-decision input')) drafts.set(e.target.closest('[data-key]').dataset.key, e.target.value); });
list.addEventListener('change', (e) => {
  if (!e.target.matches('[data-pick]')) return;
  const key = e.target.closest('[data-key]').dataset.key;
  if (e.target.checked) selected.add(key); else selected.delete(key);
  render();
});
list.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-reason]');
  if (chip) {
    const row = chip.closest('[data-key]'), input = row.querySelector('.review-decision input');
    input.value = chip.dataset.reason; drafts.set(row.dataset.key, input.value);
    return;
  }
  const button = e.target.closest('button[data-decision]');
  if (button && !loading) decideOne(button.closest('[data-key]'), button.dataset.decision);
});
$('selectAll').addEventListener('change', (e) => { selected.clear(); if (e.target.checked) shownItems().forEach((i) => selected.add(i.key)); render(); });
$('bulkApprove').onclick = () => decideBulk('approve');
$('bulkReject').onclick = () => decideBulk('reject');
for (const id of ['search', 'sort', 'flagFilter']) $(id).addEventListener(id === 'search' ? 'input' : 'change', () => { cursor = -1; render(); });

// Keyboard: J/K move, A approve, R reject, X select (not while typing).
document.addEventListener('keydown', (e) => {
  if (page !== 'reviews' || e.target.closest('input,textarea,select') || e.ctrlKey || e.metaKey || e.altKey) return;
  const rows = [...list.querySelectorAll('.review-entry')];
  if (!rows.length) return;
  const k = e.key.toLowerCase();
  if (k === 'j' || k === 'k') {
    cursor = Math.max(0, Math.min(rows.length - 1, cursor + (k === 'j' ? 1 : -1)));
    rows.forEach((r, i) => r.classList.toggle('cursor', i === cursor));
    rows[cursor].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } else if (cursor >= 0 && rows[cursor] && (k === 'a' || k === 'r')) decideOne(rows[cursor], k === 'a' ? 'approve' : 'reject');
  else if (cursor >= 0 && rows[cursor] && k === 'x') rows[cursor].querySelector('[data-pick]').click();
});

/* =================== listings =================== */
let listings = [];
async function loadListings() {
  listings = (await api('listings')).listings;
  counts.listings = listings.filter((l) => l.status === 'pending').length;
  renderCounts(); if (page === 'listings') renderListings();
}
function renderListings() {
  const st = $('listingStatus').value;
  const shown = listings.filter((l) => st === 'all' || l.status === st);
  $('listingList').innerHTML = shown.length ? shown.map((l) => `<article class="review-entry" data-id="${esc(l.id)}">
    <div class="review-entry-head"><img class="adm-icon" src="${esc(l.icon || '/logo.png')}" alt="" width="34" height="34">
      <div class="review-entry-heading"><h3>${esc(l.guildName)} <span class="pill ${esc(l.status)}">${l.expired ? 'expired' : esc(l.status)}</span>${l.featured ? ' <span class="pill" style="color:#ffd27a">★ featured</span>' : ''}</h3>
      <p>${l.members ? `${l.members.toLocaleString()} members · ` : ''}${esc(l.language)} · by ${l.owner?.handle ? profileLink(`/u/${l.owner.handle}`, l.owner.handle) : `@${esc(l.owner?.username || l.ownerId)}`} · <a href="${esc(l.invite)}" target="_blank" rel="noopener nofollow">invite</a></p></div>
      <time>${day(l.updatedAt)}</time></div>
    <div class="review-entry-body"><p><b>${esc(l.title)}</b></p><blockquote>${esc(l.description)}</blockquote>
      ${l.requirements ? `<p><b>Requirements:</b> ${esc(l.requirements)}</p>` : ''}<div class="ex-tags" style="margin-top:8px">${l.roles.map((r) => `<span>${esc(r)}</span>`).join('')}</div>
      ${l.status === 'live' ? `<p class="adm-facts">Live until ${day(l.expiresAt)}${l.featuredUntil ? ` · featured until ${day(l.featuredUntil)}` : ''}</p>` : ''}${l.note ? `<p class="adm-facts">Note: ${esc(l.note)}</p>` : ''}
      <div class="review-decision"><label><span class="sr">Note</span><input maxlength="300" placeholder="Note to the owner (optional)"></label>
        ${l.status !== 'live' ? '<button type="button" class="review-button reject" data-act="reject">Reject</button><button type="button" class="review-button approve" data-act="approve">Approve</button>' : ''}
        ${l.status === 'live' && perms.admin ? `<button type="button" class="review-button" data-act="${l.featured ? 'unfeature' : 'feature'}">${l.featured ? 'Stop featuring' : '★ Feature 30 days'}</button>` : ''}
        <button type="button" class="review-button reject" data-act="remove">Remove</button></div></div>
  </article>`).join('') : `<div class="review-empty">${icon('check')}<strong>Nothing here</strong>No listings with this status.</div>`;
}
$('listingStatus').addEventListener('change', renderListings);
$('listingList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const row = b.closest('[data-id]');
  if (b.dataset.act === 'remove' && !confirm('Remove this listing?')) return;
  b.disabled = true;
  try { await api('listing', { id: row.dataset.id, action: b.dataset.act, note: row.querySelector('input').value, days: 30 }); toast('Saved. The owner got a notification.'); await loadListings(); }
  catch (ex) { toast(ex.message); b.disabled = false; }
});

/* =================== reports =================== */
let reports = [], reasons = {};
async function loadReports() {
  const d = await api('reports'); reports = d.reports; reasons = d.reasons;
  counts.reports = reports.filter((r) => r.status === 'open').length;
  renderCounts(); if (page === 'reports') renderReports();
}
function renderReports() {
  const st = $('reportStatus').value;
  const shown = reports.filter((r) => st === 'all' || (st === 'open' ? r.status === 'open' : r.status !== 'open'));
  $('reportList').innerHTML = shown.length ? shown.map((r) => `<article class="review-entry" data-id="${esc(r.id)}">
    <div class="review-entry-head"><span class="review-entry-icon" style="color:#ffb3c0;background:#3a1b26">${icon('flag')}</span>
      <div class="review-entry-heading"><h3>${esc(reasons[r.reason] || r.reason)}: ${r.targetUrl ? profileLink(r.targetUrl, r.targetHandle) : esc(r.targetName)}
        ${r.reportsOnCard > 1 ? `<span class="pill rejected">${r.reportsOnCard} reports on this card</span>` : ''}${r.targetSuspended ? ' <span class="pill rejected">hidden</span>' : ''}</h3>
      <p>Reported by ${r.reporterHandle ? profileLink(`/u/${r.reporterHandle}`, r.reporterHandle) : `@${esc(r.reporterUsername || r.reporterName)}`}</p></div>
      <time>${age(Date.parse(r.createdAt))}</time></div>
    <div class="review-entry-body"><blockquote>${esc(r.text)}</blockquote>
      ${r.status === 'open' ? `<div class="review-decision"><label><span class="sr">Note</span><input maxlength="300" placeholder="Note (sent to the reporter / reason for hiding)"></label>
        <button type="button" class="review-button" data-act="dismiss">Dismiss</button>
        <button type="button" class="review-button" data-act="resolve">Resolved</button>
        <button type="button" class="review-button reject" data-act="suspend">Hide card</button>
        <button type="button" class="review-button" data-open="${esc(r.targetHandle)}">Open in Cards</button></div>`
      : `<p class="adm-facts">${r.status === 'dismissed' ? 'Dismissed' : 'Resolved'}${r.action === 'suspend' ? ' · card hidden' : ''} on ${day(r.handledAt)}${r.note ? ` · ${esc(r.note)}` : ''}</p>`}</div>
  </article>`).join('') : `<div class="review-empty">${icon('check')}<strong>No reports</strong>Nothing to look at here.</div>`;
}
$('reportStatus').addEventListener('change', renderReports);
$('reportList').addEventListener('click', async (e) => {
  const open = e.target.closest('[data-open]');
  if (open) { $('cardHandle').value = open.dataset.open; show('cards'); lookupCard(); return; }
  const b = e.target.closest('button[data-act]'); if (!b) return;
  if (b.dataset.act === 'suspend' && !confirm('Hide this card from StaffCard? The owner gets a notification and can appeal.')) return;
  const row = b.closest('[data-id]'); b.disabled = true;
  try { await api('report', { id: row.dataset.id, action: b.dataset.act, note: row.querySelector('input').value }); toast('Done. The reporter got a notification.'); await loadReports(); }
  catch (ex) { toast(ex.message); b.disabled = false; }
});

/* =================== cards & vouches =================== */
let card = null;
async function lookupCard() {
  const h = $('cardHandle').value.trim().replace(/^@/, '').toLowerCase();
  if (!h) return;
  $('cardResult').innerHTML = '<div class="review-empty">Loading…</div>';
  try { card = await api(`vouches?handle=${encodeURIComponent(h)}`); renderCard(); }
  catch (e) { $('cardResult').innerHTML = `<div class="review-empty"><strong>${esc(e.message)}</strong>Check the handle.</div>`; }
}
function renderCard() {
  const c = card;
  $('cardResult').innerHTML = `<div class="adm-card-head"><div><h3>${esc(c.name)} <a href="/u/${esc(c.handle)}" target="_blank" rel="noopener">@${esc(c.handle)}</a></h3>
      <p>${c.published ? 'Published' : 'Draft'}${c.suspended ? ' · <b style="color:var(--danger)">hidden by the team</b>' : ''} · ${c.vouches.length} approved vouch${c.vouches.length === 1 ? '' : 'es'}</p></div>
      <div class="review-decision" style="margin:0">
        <button type="button" class="review-button${c.suspended ? '' : ' reject'}" id="toggleSuspend">${c.suspended ? 'Show card again' : 'Hide card'}</button>
        ${c.published && !c.suspended ? '<button type="button" class="review-button" id="featureCard">★ Feature 30 days</button>' : ''}</div></div>
    ${c.vouches.length ? c.vouches.map((v) => `<article class="review-entry" data-vid="${esc(v.id)}">
      <div class="review-entry-head"><span class="review-entry-icon vouch">${icon('vouch')}</span><div class="review-entry-heading"><h3>${esc(v.author || 'Unknown')}${v.imported ? ' <span class="pill">imported</span>' : ''}</h3>
        <p>${'★'.repeat(+v.rating || 0)} · ${day(v.date)}${v.authorHandle ? ` · ${profileLink(`/u/${v.authorHandle}`, v.authorHandle)}` : ''}</p></div></div>
      <div class="review-entry-body"><blockquote>${esc(v.text)}</blockquote><div class="review-decision"><label><span class="sr">Reason</span><input maxlength="300" placeholder="Reason (sent to both people)"></label>
        <button type="button" class="review-button reject" data-remove>Remove vouch</button></div></div></article>`).join('')
      : '<div class="review-empty"><strong>No approved vouches</strong></div>'}`;
  $('toggleSuspend').onclick = async () => {
    const on = !c.suspended;
    const reason = on ? prompt('Why is this card being hidden? (sent to the owner)') : '';
    if (on && reason === null) return;
    try { await api('suspend', { handle: c.handle, on, reason }); toast(on ? 'Card hidden.' : 'Card visible again.'); lookupCard(); } catch (e) { toast(e.message); }
  };
  if ($('featureCard')) $('featureCard').onclick = async () => { try { await api('feature-staff', { handle: c.handle, days: 30 }); toast('Featured for 30 days.'); } catch (e) { toast(e.message); } };
}
$('cardFind').addEventListener('submit', (e) => { e.preventDefault(); lookupCard(); });
$('cardResult').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-remove]'); if (!b) return;
  const row = b.closest('[data-vid]');
  if (!confirm('Remove this vouch from the card? Both people get a notification.')) return;
  b.disabled = true;
  try { await api('remove-vouch', { handle: card.handle, vouchId: row.dataset.vid, note: row.querySelector('input').value }); toast('Vouch removed.'); lookupCard(); }
  catch (ex) { toast(ex.message); b.disabled = false; }
});

/* =================== featured =================== */
async function loadFeatured() {
  const d = await api('featured');
  counts.requests = d.requests.filter((r) => r.status === 'open').length;
  renderCounts();
  $('requestList').innerHTML = d.requests.length ? d.requests.map((r) => `<article class="review-entry" data-id="${esc(r.id)}">
    <div class="review-entry-head"><span class="review-entry-icon" style="color:#ffd27a;background:#3a2e14">${icon('star')}</span>
      <div class="review-entry-heading"><h3>${r.kind === 'server' ? esc(r.guildName) : `Card ${r.handle ? `@${esc(r.handle)}` : ''}`} · ${r.months} month${r.months > 1 ? 's' : ''} <span class="pill ${r.status === 'open' ? 'pending' : r.status === 'active' ? 'live' : 'rejected'}">${esc(r.status)}</span></h3>
      <p>From @${esc(r.username)} (Discord ID ${esc(r.userId)}) · ${day(r.createdAt)}</p></div></div>
    <div class="review-entry-body">${r.note ? `<blockquote>${esc(r.note)}</blockquote>` : ''}
      ${r.status === 'open' ? '<div class="review-decision"><button type="button" class="review-button reject" data-act="decline">Decline</button><button type="button" class="review-button approve" data-act="activate">Paid: switch on</button></div>' : ''}</div>
  </article>`).join('') : `<div class="review-empty">${icon('check')}<strong>No requests yet</strong></div>`;
  $('featuredList').innerHTML = [...d.staff.map((s) => `<article class="review-entry"><div class="review-entry-head"><span class="review-entry-icon">${icon('user')}</span><div class="review-entry-heading"><h3><a href="/u/${esc(s.handle)}" target="_blank" rel="noopener">${esc(s.name)}</a></h3><p>Card · until ${day(s.until)}</p></div><button type="button" class="review-button reject" data-unfeature="${esc(s.handle)}">Stop</button></div></article>`),
    ...d.servers.map((s) => `<article class="review-entry"><div class="review-entry-head"><span class="review-entry-icon">${icon('server')}</span><div class="review-entry-heading"><h3>${esc(s.guildName)}</h3><p>Server · until ${day(s.until)}</p></div><button type="button" class="review-button reject" data-unfeature-server="${esc(s.id)}">Stop</button></div></article>`)].join('')
    || '<div class="review-empty"><strong>Nobody is featured right now</strong></div>';
}
$('requestList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]'); if (!b) return;
  if (b.dataset.act === 'activate' && !confirm('Has this been paid? It switches on right away.')) return;
  b.disabled = true;
  try { await api('feature-request', { id: b.closest('[data-id]').dataset.id, action: b.dataset.act }); toast('Done. They got a notification.'); loadFeatured(); }
  catch (ex) { toast(ex.message); b.disabled = false; }
});
$('featuredList').addEventListener('click', async (e) => {
  const s = e.target.closest('[data-unfeature]'), v = e.target.closest('[data-unfeature-server]');
  try {
    if (s) await api('feature-staff', { handle: s.dataset.unfeature, remove: true });
    else if (v) await api('listing', { id: v.dataset.unfeatureServer, action: 'unfeature' });
    else return;
    toast('Stopped featuring.'); loadFeatured();
  } catch (ex) { toast(ex.message); }
});
$('featureForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('feature-staff', { handle: $('featureHandle').value.trim().replace(/^@/, ''), days: +$('featureDays').value }); toast('Featured.'); $('featureHandle').value = ''; loadFeatured(); }
  catch (ex) { toast(ex.message); }
});

/* =================== history =================== */
async function loadHistory() {
  const { history } = await api('history');
  const what = (h) => (h.type === 'review'
    ? `${h.decision === 'approve' ? 'Approved' : 'Rejected'} ${h.kind === 'role' ? 'role' : 'vouch'}${h.title ? `: ${esc(h.title)}` : ''}`
    : `${esc(h.action.replace(/-/g, ' '))}${h.targetHandle ? ` @${esc(h.targetHandle)}` : ''}${h.guildName ? ` ${esc(h.guildName)}` : ''}${h.user ? ` for @${esc(h.user)}` : ''}`);
  $('historyList').innerHTML = history.length ? `<ul class="adm-history">${history.map((h) => `<li><time>${age(Date.parse(h.at))}</time><b>${esc(h.staffName)}</b><span>${what(h)}${h.note ? ` <em>“${esc(h.note)}”</em>` : ''}</span></li>`).join('')}</ul>`
    : '<div class="review-empty"><strong>No decisions yet</strong></div>';
}

/* =================== pages =================== */
const LOADERS = { reviews: loadQueue, listings: loadListings, reports: loadReports, featured: loadFeatured, history: loadHistory, cards: async () => {} };
async function show(next, f) {
  page = next;
  if (f) filter = f;
  for (const p of document.querySelectorAll('.adm-page')) p.hidden = p.id !== `page-${page}`;
  $('pageTitle').textContent = PAGES[page][0]; $('pageSub').textContent = PAGES[page][1];
  for (const b of nav.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.page === page && (page !== 'reviews' || b.dataset.filter === filter)));
  if (page !== 'reviews' && !location.hash.startsWith('#queue/')) history.replaceState(null, '', `#${page}`);
  else if (page === 'reviews' && !location.hash.startsWith('#queue/')) history.replaceState(null, '', location.pathname);
  try { await LOADERS[page](); if (page === 'reviews') render(); if (page === 'listings') renderListings(); if (page === 'reports') renderReports(); }
  catch (e) { toast(e.message); }
}
nav.addEventListener('click', (e) => { const b = e.target.closest('button[data-page]'); if (b && ready) show(b.dataset.page, b.dataset.filter); });
refresh.addEventListener('click', () => show(page));

async function start() {
  try {
    const me = await api('me');
    perms = me.perms;
  } catch (e) {
    if (e.status === 401) showState('Sign in to the team dashboard', 'Use the Discord account that has your StaffCard team role.', '<br><a class="review-button approve" href="/api/auth/login?next=/admin/">Sign in with Discord</a>');
    else if (e.status === 403) showState('Team access required', 'This Discord account doesn’t have the Admin, Staff or Verification Team role in the StaffCard server. If you just got the role, wait a few minutes and refresh.');
    else showState('Could not load the dashboard', 'Try again in a moment.', '<br><button type="button" class="review-button" onclick="location.reload()">Try again</button>');
    return;
  }
  for (const el of nav.querySelectorAll('[data-need]')) el.hidden = !perms[el.dataset.need];
  $('navMe').textContent = [perms.admin && 'Admin', !perms.admin && perms.staff && 'Staff', !perms.admin && perms.verify && 'Verification Team'].filter(Boolean).join(' · ');
  if (!perms.verify && perms.staff) filter = 'vouches';
  if (perms.verify && !perms.staff) filter = 'roles';
  ready = true;
  status.hidden = true; nav.hidden = false; refresh.hidden = false;
  // Badge counts for the other pages, in the background.
  if (perms.staff) loadListings().catch(() => {});
  if (perms.admin) { loadReports().catch(() => {}); loadFeatured().catch(() => {}); }
  const fromHash = location.hash.slice(1);
  await show(PAGES[fromHash] && nav.querySelector(`[data-page="${fromHash}"]:not([hidden])`) ? fromHash : 'reviews');
}
start();
