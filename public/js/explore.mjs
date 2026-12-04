// Explore page: servers looking for staff, and staff cards. Spotlight (paid, gold) comes first.
import { esc, toast, wireAvatarFallback } from './shared.mjs?v=19';

const $ = (id) => document.getElementById(id);
let tab = new URLSearchParams(location.search).get('tab') === 'staff' ? 'staff' : 'servers';
const data = { servers: null, staff: null };
let mine = null, filter = null, plans = null;

const SORTS = {
  servers: [['new', 'Newest'], ['members', 'Most members'], ['online', 'Most online']],
  staff: [['top', 'Most trusted'], ['vouches', 'Most vouches'], ['likes', 'Most liked'], ['verified', 'Most verified roles'], ['new', 'Newest']],
};
const num = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n ?? 0));
const ago = (iso) => {
  const d = Math.floor((Date.now() - Date.parse(iso)) / 864e5);
  return d < 1 ? 'today' : d === 1 ? '1 day ago' : d < 30 ? `${d} days ago` : new Date(iso).toLocaleDateString();
};
// A stable colour per server name, for servers without an icon.
const hue = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

async function get(url) {
  const r = await fetch(url, { credentials: 'same-origin' });
  if (!r.ok) throw new Error('load');
  return r.json();
}

/* ---------- cards ---------- */
function serverCard(s, i) {
  const banner = s.icon ? `<img src="${esc(s.icon)}" alt="" loading="lazy">` : '';
  return `<article class="xc${s.featured ? ' gold' : ''}" style="--i:${i};--bn:linear-gradient(120deg,hsl(${hue(s.guildName)} 55% 32%),hsl(${(hue(s.guildName) + 60) % 360} 50% 14%))">
    ${s.featured ? '<span class="xc-badge">★ Spotlight</span>' : ''}
    <div class="xc-banner">${banner}</div>
    <div class="xc-body">
      <div class="xc-id"><img src="${esc(s.icon || '/logo.png')}" alt="" width="58" height="58" loading="lazy"><div><b>${esc(s.guildName)}</b><small>${esc(s.language || 'Discord server')}</small></div></div>
      <h3>${esc(s.title)}</h3>
      <p class="xc-desc">${esc(s.description)}</p>
      <div class="xc-tags">${s.roles.map((r) => `<span>${esc(r)}</span>`).join('')}</div>
      ${s.requirements ? `<p class="xc-desc" style="-webkit-line-clamp:2"><b style="color:var(--ink)">Needs:</b> ${esc(s.requirements)}</p>` : ''}
      <div class="xc-foot"><span>${s.members ? `${num(s.members)} members` : ''}${s.online ? ` · <span class="on">●</span> ${num(s.online)}` : ''}<br>posted ${ago(s.approvedAt || s.updatedAt)}</span>
        <a class="btn btn-primary btn-sm" href="${esc(s.invite)}" target="_blank" rel="noopener nofollow">Join server</a></div>
    </div>
  </article>`;
}

function staffCard(p, i) {
  return `<article class="xc person${p.featured ? ' gold' : ''}" style="--i:${i};--acc:${esc(p.accent)};--bn:linear-gradient(125deg,${esc(p.accent)},#140d33 85%)">
    <a class="xc-link" href="/u/${esc(p.handle)}" aria-label="${esc(p.name)}'s StaffCard"></a>
    ${p.featured ? '<span class="xc-badge">★ Spotlight</span>' : ''}
    <div class="xc-banner"></div>
    <div class="xc-body">
      <div class="xc-id"><img class="avatar-fallback" src="${esc(p.avatar)}" alt="" width="58" height="58" loading="lazy"><div><b>${esc(p.name)}</b><small>@${esc(p.handle)}${p.headline ? ` · ${esc(p.headline)}` : ''}</small></div></div>
      ${p.specialties.length ? `<div class="xc-tags">${p.specialties.slice(0, 5).map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
      <span class="xc-avail${p.open ? ' open' : ''}"><i></i>${esc(p.availability)}</span>
      <div class="xc-ledger">
        <div><b>${p.verified}</b><span>verified</span></div>
        <div><b>${p.vouches}</b><span>vouches</span></div>
        <div><b>${p.rating ?? '–'}</b><span>rating</span></div>
        <div><b>${num(p.likes)}</b><span>likes</span></div>
      </div>
    </div>
  </article>`;
}
const card = (x, i) => (tab === 'servers' ? serverCard(x, i) : staffCard(x, i));

/* ---------- numbers ---------- */
function countUp(el, to) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = num(to); return; }
  const t0 = performance.now(), dur = 900;
  const step = (t) => { const k = Math.min(1, (t - t0) / dur); el.textContent = num(Math.round(to * (1 - (1 - k) ** 3))); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
function stats() {
  const s = data.servers?.servers || [], p = data.staff?.staff || [];
  if (data.servers) { countUp($('statServers'), s.length); $('countServers').textContent = s.length; }
  if (data.staff) {
    countUp($('statStaff'), p.length); $('countStaff').textContent = p.length;
    countUp($('statVerified'), p.reduce((n, x) => n + x.verified, 0));
    countUp($('statVouches'), p.reduce((n, x) => n + x.vouches, 0));
  }
}

/* ---------- list ---------- */
function items() { return tab === 'servers' ? data.servers.servers : data.staff.staff; }

function renderSpot() {
  const featured = items().filter((x) => x.featured);
  $('spotWhat').textContent = tab === 'servers' ? 'server' : 'card';
  const what = tab === 'servers' ? 'server' : 'card';
  const tile = (solo) => `<div class="xp-spot-empty ${solo ? 'solo' : 'tile'}"><div><b>Your ${what} could be here</b>Spotlight places are shown above every other result.</div><a class="btn btn-ghost btn-sm" href="#spotlight-plans">See Spotlight</a></div>`;
  $('spot').innerHTML = featured.length ? featured.map(card).join('') + (featured.length < 3 ? tile(false) : '') : tile(true);
  wireAvatarFallback($('spot'));
}

function render() {
  const q = $('q').value.trim().toLowerCase();
  const sort = $('sort').value;
  let list = items().filter((x) => !x.featured); // featured ones are in the Spotlight strip
  if (q) list = list.filter((x) => (tab === 'servers' ? [x.guildName, x.title, x.description, x.requirements, x.language, ...x.roles] : [x.name, x.handle, x.headline, ...x.specialties]).join(' ').toLowerCase().includes(q));
  if (filter) list = list.filter((x) => (tab === 'servers' ? x.roles.includes(filter) : x.specialties.some((t) => t.toLowerCase() === filter.toLowerCase())));
  const key = {
    new: (x) => -Date.parse(x.approvedAt || x.publishedAt || x.updatedAt || 0),
    members: (x) => -(x.members || 0), online: (x) => -(x.online || 0),
    top: (x) => -(x.verified * 3 + x.vouches * 2 + (x.rating || 0) + x.likes * 0.3),
    vouches: (x) => -x.vouches, likes: (x) => -x.likes, verified: (x) => -x.verified,
  }[sort];
  list.sort((a, b) => key(a) - key(b));
  const total = items().filter((x) => !x.featured).length;
  $('resultCount').textContent = q || filter ? `${list.length} of ${total} ${tab === 'servers' ? 'servers' : 'cards'}` : `${total} ${tab === 'servers' ? (total === 1 ? 'server hiring' : 'servers hiring') : (total === 1 ? 'card' : 'cards')}`;
  $('grid').innerHTML = list.length ? list.slice(0, 150).map(card).join('')
    : `<div class="xp-empty"><b>${q || filter ? 'Nothing matches that' : tab === 'servers' ? 'No servers are hiring right now' : 'No cards yet'}</b>
       <span>${q || filter ? 'Try another word, or clear the filter.' : tab === 'servers' ? 'Be the first one. Staff will see your post here.' : 'Create a card and be the first one here.'}</span>
       ${q || filter ? '<button type="button" class="btn btn-ghost btn-sm" id="clearAll">Clear search</button>' : `<a class="btn btn-primary btn-sm" href="${tab === 'servers' ? '/explore/apply/' : '/signup'}">${tab === 'servers' ? 'List your server' : 'Create your card'}</a>`}</div>`;
  $('clearAll')?.addEventListener('click', () => { $('q').value = ''; filter = null; filters(); render(); });
  wireAvatarFallback($('grid'));
}

function filters() {
  const options = tab === 'servers' ? data.servers.roles : [...new Set(data.staff.staff.flatMap((p) => p.specialties))].slice(0, 16);
  $('filters').innerHTML = `<button type="button" aria-pressed="${!filter}" data-f="">All</button>` +
    options.map((o) => `<button type="button" aria-pressed="${filter === o}" data-f="${esc(o)}">${esc(o)}</button>`).join('');
}

function renderMine() {
  const el = $('mine');
  if (tab !== 'servers' || !mine?.listings?.length) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = mine.listings.map((l) => `<div class="ex-mine-row"><img src="${esc(l.icon || '/logo.png')}" alt="" width="40" height="40"><div><b>${esc(l.guildName)} <small style="font-weight:500">· your listing</small></b>
    <small>${l.status === 'live' ? `Live until ${new Date(l.expiresAt).toLocaleDateString()}${l.featuredUntil ? ` · Spotlight until ${new Date(l.featuredUntil).toLocaleDateString()}` : ''}` : l.status === 'pending' ? 'Waiting for review by the StaffCard team' : `Not approved${l.note ? `: ${esc(l.note)}` : ''}`}</small></div>
    <span class="pill ${esc(l.status)}">${l.status === 'live' ? 'Live' : l.status === 'pending' ? 'In review' : 'Needs changes'}</span>
    <a class="btn btn-ghost btn-sm" href="/explore/apply/?edit=${esc(l.id)}">Manage</a></div>`).join('');
}

function skeleton() {
  $('grid').innerHTML = Array.from({ length: 6 }, () => '<div class="xc skel"></div>').join('');
  $('spot').innerHTML = '<div class="xc skel" style="min-height:200px"></div><div class="xc skel" style="min-height:200px"></div>';
}

async function show(next) {
  tab = next; filter = null;
  for (const b of document.querySelectorAll('.xp-switch button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  history.replaceState(null, '', tab === 'staff' ? '?tab=staff' : location.pathname);
  $('q').placeholder = tab === 'servers' ? 'Search servers, positions, languages…' : 'Search names, handles, skills…';
  $('sort').innerHTML = SORTS[tab].map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  const action = $('primaryAction');
  if (tab === 'servers') { action.textContent = 'List your server'; action.href = '/explore/apply/'; }
  else if (mine?.card?.published) { action.textContent = 'View my card'; action.href = `/u/${mine.card.handle}`; }
  else { action.textContent = 'Create your card'; action.href = '/signup'; }
  renderMine();
  if (!data[tab]) {
    skeleton();
    try { data[tab] = await get(`/api/explore/${tab}`); }
    catch { $('grid').innerHTML = '<div class="xp-empty"><b>Could not load Explore</b><span>Check your connection and refresh the page.</span></div>'; $('spot').innerHTML = ''; return; }
  }
  plans ||= data[tab].plans;
  filters(); renderSpot(); render(); stats(); order.sync(tab === 'servers' ? 'server' : 'staff');
}

/* ---------- Spotlight order form ---------- */
const order = (() => {
  const f = $('order');
  const price = (kind) => parseFloat(String(plans?.[kind]?.price || '0').replace(/[^\d.,]/g, '').replace(',', '.')) || 0;
  const cur = (kind) => String(plans?.[kind]?.price || '€').replace(/[\d.,\s]/g, '') || '€';
  const fmt = (kind, v) => `${cur(kind)}${v.toFixed(2)}`;
  let kind = 'server';
  function update() {
    if (!plans) return;
    kind = f.kind.value;
    const months = +f.months.value;
    $('oPrice').textContent = plans[kind].price;
    $('oPerks').innerHTML = plans[kind].perks.map((p) => `<li>${esc(p)}</li>`).join('');
    $('oPlan').textContent = kind === 'server' ? 'Server Spotlight' : 'Staff card Spotlight';
    $('oMonths').textContent = `${months} month${months > 1 ? 's' : ''}`;
    $('oTotal').textContent = fmt(kind, price(kind) * months);
    const live = (mine?.listings || []).filter((l) => l.status === 'live');
    $('oServerField').hidden = kind !== 'server' || !live.length;
    $('oServer').innerHTML = live.map((l) => `<option value="${esc(l.id)}">${esc(l.guildName)}</option>`).join('');
    const need = $('oNeed'), send = $('oSend');
    need.hidden = true; send.disabled = false;
    if (!mine?.signedIn) { send.textContent = 'Sign in with Discord to continue'; return; }
    send.textContent = 'Request Spotlight';
    if (kind === 'server' && !live.length) {
      need.hidden = false; send.disabled = true;
      need.innerHTML = (mine.listings || []).some((l) => l.status === 'pending')
        ? 'Your listing is still being reviewed. Once it is approved you can feature it here.'
        : 'List your server first. Once our team approves it, you can feature it. <a href="/explore/apply/">List your server →</a>';
    } else if (kind === 'staff' && !mine.card?.published) {
      need.hidden = false; send.disabled = true;
      need.innerHTML = 'Publish your StaffCard first. <a href="/edit/">Open your dashboard →</a>';
    } else if (kind === 'staff' && mine.card?.featuredUntil) {
      need.hidden = false;
      need.textContent = `Your card is in the Spotlight until ${new Date(mine.card.featuredUntil).toLocaleDateString()}. A new request adds time on top.`;
    }
  }
  f.addEventListener('change', update);
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!mine?.signedIn) { location.href = `/api/auth/login?next=${encodeURIComponent('/explore/')}`; return; }
    const send = $('oSend'), err = $('oErr');
    err.hidden = true; send.classList.add('busy');
    try {
      const r = await fetch('/api/explore/feature-request', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind, guildId: f.guildId.value, months: +f.months.value, note: f.note.value }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Something went wrong. Try again.');
      f.innerHTML = `<div class="xp-done"><i aria-hidden="true">★</i><b>Request sent</b><p>The StaffCard team will message you on Discord with the payment details. You'll get a notification when your Spotlight is live.</p></div>`;
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
    finally { send.classList.remove('busy'); }
  });
  return { sync(k) { if (f.kind && !f.dataset.touched) f.kind.value = k; update(); }, touch() { f.dataset.touched = '1'; } };
})();
$('order').addEventListener('change', (e) => { if (e.target.name === 'kind') order.touch(); });

/* ---------- wiring ---------- */
document.querySelector('.xp-switch').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b && b.dataset.tab !== tab) show(b.dataset.tab); });
document.querySelector('.xp-switch').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const next = tab === 'servers' ? 'staff' : 'servers';
  show(next); document.querySelector(`.xp-switch [data-tab="${next}"]`).focus();
});
$('filters').addEventListener('click', (e) => { const b = e.target.closest('button[data-f]'); if (!b) return; filter = b.dataset.f || null; filters(); render(); });
$('q').addEventListener('input', () => data[tab] && render());
$('sort').addEventListener('change', () => data[tab] && render());
document.addEventListener('keydown', (e) => { if (e.key === '/' && !e.target.closest('input,textarea,select')) { e.preventDefault(); $('q').focus(); } });

mine = await get('/api/explore/mine').catch(() => null);
if (mine?.signedIn) $('navRight').innerHTML = '<a class="btn btn-ghost btn-sm xp-nav-spot" href="#spotlight-plans">Spotlight</a><a class="btn btn-ghost btn-sm" href="/edit/">My dashboard</a>';
show(tab);
// Load the other tab's numbers in the background for the counters.
const other = tab === 'servers' ? 'staff' : 'servers';
get(`/api/explore/${other}`).then((d) => { data[other] ||= d; stats(); }).catch(() => {});
