// Explore page: servers looking for staff, and staff cards. Featured ones come first.
import { esc, toast, wireAvatarFallback } from './shared.mjs?v=19';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
let tab = params.get('tab') === 'staff' ? 'staff' : 'servers';
const cache = {};
let mine = null, filter = null;

const SORTS = {
  servers: [['new', 'Newest'], ['members', 'Most members']],
  staff: [['top', 'Most vouched'], ['likes', 'Most liked'], ['verified', 'Most verified roles'], ['new', 'Newest']],
};
const num = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

async function get(url) {
  const r = await fetch(url, { credentials: 'same-origin' });
  if (!r.ok) throw new Error('load');
  return r.json();
}

function serverCard(s, i) {
  return `<article class="ex-card${s.featured ? ' featured' : ''}" style="--i:${i}">
    ${s.featured ? '<span class="ex-badge">★ Featured</span>' : ''}
    <div class="ex-head"><img src="${esc(s.icon || '/logo.png')}" alt="" width="52" height="52" loading="lazy"><div><b>${esc(s.guildName)}</b>
      <small>${s.members ? `${num(s.members)} members` : 'Discord server'}${s.language ? ` · ${esc(s.language)}` : ''}</small></div></div>
    <h3>${esc(s.title)}</h3>
    <p class="ex-desc">${esc(s.description)}</p>
    <div class="ex-tags">${s.roles.map((r) => `<span>${esc(r)}</span>`).join('')}</div>
    ${s.requirements ? `<p class="ex-desc" style="-webkit-line-clamp:2"><b style="color:var(--ink)">Requirements:</b> ${esc(s.requirements)}</p>` : ''}
    <div class="ex-stats">${s.online ? `<span><b class="ok">●</b> ${num(s.online)} online</span>` : ''}<span>Posted ${new Date(s.approvedAt || s.updatedAt).toLocaleDateString()}</span></div>
    <div class="ex-actions"><a class="btn btn-primary btn-sm" href="${esc(s.invite)}" target="_blank" rel="noopener nofollow">Join server</a></div>
  </article>`;
}

function staffCard(p, i) {
  return `<a class="ex-card${p.featured ? ' featured' : ''}" style="--i:${i}" href="/u/${esc(p.handle)}">
    ${p.featured ? '<span class="ex-badge">★ Featured</span>' : ''}
    <div class="ex-head person" style="--acc:${esc(p.accent)}"><img class="avatar-fallback" src="${esc(p.avatar)}" alt="" width="52" height="52" loading="lazy"><div><b>${esc(p.name)}</b><small>@${esc(p.handle)}${p.headline ? ` · ${esc(p.headline)}` : ''}</small></div></div>
    ${p.specialties.length ? `<div class="ex-tags">${p.specialties.map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
    <div class="ex-stats">
      <span><b>${p.verified}</b> verified role${p.verified === 1 ? '' : 's'}</span>
      <span><b>${p.vouches}</b> vouch${p.vouches === 1 ? '' : 'es'}${p.rating ? ` · ${p.rating}★` : ''}</span>
      <span><b>${p.likes}</b> ❤</span>
      <span class="${p.open ? 'ok' : ''}">${esc(p.availability)}</span>
    </div>
  </a>`;
}

function promo(plans) {
  const plan = plans[tab === 'servers' ? 'server' : 'staff'];
  const el = $('promo');
  el.hidden = false;
  el.innerHTML = `<div><h2>${tab === 'servers' ? 'Get your server seen first' : 'Put your card at the top'}</h2>
      <p>${tab === 'servers' ? 'Featured servers sit above every other listing, so more staff find you.' : 'Featured staff are shown first to every server owner browsing Explore.'}</p>
      <ul>${plan.perks.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
    <div class="ex-price"><b>${esc(plan.price)}<small> / ${esc(plan.period)}</small></b><button type="button" class="btn ex-gold" id="getFeatured">Get featured</button></div>`;
  $('getFeatured').onclick = openFeature;
}

function renderMine() {
  const el = $('mine');
  if (tab !== 'servers' || !mine?.signedIn || !mine.listings?.length) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = mine.listings.map((l) => `<div class="ex-mine-row"><img src="${esc(l.icon || '/logo.png')}" alt="" width="40" height="40"><div><b>${esc(l.guildName)}</b>
    <small>${l.status === 'live' ? `Live until ${new Date(l.expiresAt).toLocaleDateString()}${l.featuredUntil ? ` · Featured until ${new Date(l.featuredUntil).toLocaleDateString()}` : ''}` : l.status === 'pending' ? 'Waiting for review' : `Not approved${l.note ? `: ${esc(l.note)}` : ''}`}</small></div>
    <span class="pill ${esc(l.status)}">${l.status === 'live' ? 'Live' : l.status === 'pending' ? 'In review' : 'Needs changes'}</span>
    <a class="btn btn-ghost btn-sm" href="/explore/apply/?edit=${esc(l.id)}">Manage</a></div>`).join('');
}

function render() {
  const data = cache[tab];
  const q = $('q').value.trim().toLowerCase();
  const sort = $('sort').value;
  let list = tab === 'servers' ? [...data.servers] : [...data.staff];
  if (q) list = list.filter((x) => (tab === 'servers' ? [x.guildName, x.title, x.description, ...x.roles] : [x.name, x.handle, x.headline, ...x.specialties]).join(' ').toLowerCase().includes(q));
  if (filter) list = list.filter((x) => (tab === 'servers' ? x.roles.includes(filter) : x.specialties.some((t) => t.toLowerCase() === filter.toLowerCase())));
  const key = {
    new: (x) => -Date.parse(x.approvedAt || x.publishedAt || x.updatedAt || 0),
    members: (x) => -(x.members || 0),
    top: (x) => -(x.vouches * 3 + x.verified * 2 + x.likes * 0.5),
    likes: (x) => -x.likes,
    verified: (x) => -x.verified,
  }[sort];
  list.sort((a, b) => (b.featured - a.featured) || (key(a) - key(b)));
  $('grid').innerHTML = list.length
    ? list.slice(0, 120).map(tab === 'servers' ? serverCard : staffCard).join('')
    : `<div class="ex-empty"><b>${q || filter ? 'Nothing matches that' : tab === 'servers' ? 'No servers are hiring yet' : 'No cards yet'}</b>${q || filter ? 'Try another search or filter.' : tab === 'servers' ? 'Be the first: list your server and staff will find you.' : 'Create your card and be the first one here.'}</div>`;
  wireAvatarFallback($('grid'));
}

function filters() {
  const data = cache[tab];
  const options = tab === 'servers' ? data.roles : [...new Set(data.staff.flatMap((p) => p.specialties))].slice(0, 14);
  $('filters').innerHTML = `<button type="button" aria-pressed="${!filter}" data-f="">All</button>` +
    options.map((o) => `<button type="button" aria-pressed="${filter === o}" data-f="${esc(o)}">${esc(o)}</button>`).join('');
}

async function show(next) {
  tab = next; filter = null;
  for (const b of document.querySelectorAll('.ex-tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  history.replaceState(null, '', tab === 'staff' ? '?tab=staff' : location.pathname);
  $('heroWord').textContent = tab === 'servers' ? 'team' : 'staff';
  $('q').placeholder = tab === 'servers' ? 'Search servers, positions…' : 'Search names, skills…';
  $('sort').innerHTML = SORTS[tab].map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  const action = $('primaryAction');
  if (tab === 'servers') { action.textContent = 'List your server'; action.href = '/explore/apply/'; }
  else if (mine?.card?.published) { action.textContent = 'View my card'; action.href = `/u/${mine.card.handle}`; }
  else { action.textContent = 'Create your card'; action.href = '/signup'; }
  renderMine();
  try {
    cache[tab] ||= await get(`/api/explore/${tab}`);
    filters(); render(); promo(cache[tab].plans);
  } catch { $('grid').innerHTML = '<div class="ex-empty"><b>Could not load Explore</b>Refresh the page to try again.</div>'; }
}

/* ---------- get featured ---------- */
function openFeature() {
  if (!mine?.signedIn) { location.href = `/api/auth/login?next=${encodeURIComponent('/explore/')}`; return; }
  const kind = tab === 'servers' ? 'server' : 'staff';
  const plan = (cache[tab]?.plans || {})[kind];
  const live = (mine.listings || []).filter((l) => l.status === 'live');
  if (kind === 'server' && !live.length) { toast('List your server first. Once it is approved you can feature it.'); location.href = '/explore/apply/'; return; }
  if (kind === 'staff' && !mine.card?.published) { toast('Publish your card first, then you can feature it.'); return; }
  $('ftTitle').textContent = kind === 'server' ? 'Feature your server' : 'Feature your card';
  $('ftSub').textContent = `${plan.price} per ${plan.period}. ${plan.perks[0]}.`;
  $('ftServerField').hidden = kind !== 'server';
  $('ftServer').innerHTML = live.map((l) => `<option value="${esc(l.id)}">${esc(l.guildName)}</option>`).join('');
  $('ftErr').hidden = true;
  $('featForm').dataset.kind = kind;
  $('featDlg').showModal();
}
$('ftCancel').onclick = () => $('featDlg').close();
$('featDlg').addEventListener('click', (e) => { if (e.target === $('featDlg')) $('featDlg').close(); });
$('featForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, send = $('ftSend');
  send.classList.add('busy');
  try {
    const r = await fetch('/api/explore/feature-request', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: f.dataset.kind, guildId: f.guildId.value, months: +f.months.value, note: f.note.value }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Something went wrong.');
    $('featDlg').close(); toast(d.message, { ms: 5000 });
  } catch (ex) { $('ftErr').textContent = ex.message; $('ftErr').hidden = false; }
  finally { send.classList.remove('busy'); }
});

/* ---------- wiring ---------- */
document.querySelector('.ex-tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b && b.dataset.tab !== tab) show(b.dataset.tab); });
document.querySelector('.ex-tabs').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const next = tab === 'servers' ? 'staff' : 'servers';
  show(next); document.querySelector(`[data-tab="${next}"]`).focus();
});
$('filters').addEventListener('click', (e) => { const b = e.target.closest('button[data-f]'); if (!b) return; filter = b.dataset.f || null; filters(); render(); });
$('q').addEventListener('input', () => cache[tab] && render());
$('sort').addEventListener('change', () => cache[tab] && render());

mine = await get('/api/explore/mine').catch(() => null);
if (mine?.signedIn) $('navRight').innerHTML = `<a class="btn btn-ghost btn-sm" href="/edit/">My dashboard</a>`;
show(tab);
