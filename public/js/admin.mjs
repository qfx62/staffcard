import { esc, fmtMonth, toast } from './shared.mjs?v=8';

const $ = (id) => document.getElementById(id);
const nav = $('queueNav');
const list = $('list');
const status = $('status');
const refresh = $('refresh');
const labels = { all: 'All reviews', roles: 'Role verification', vouches: 'Vouches' };
const counts = [...document.querySelectorAll('[data-count]')];
const drafts = new Map();
const pending = new Set();
let items = [];
let filter = 'all';
let ready = false;
let loading = false;

const icon = (name) => `<svg class="ico" aria-hidden="true"><use href="#icon-${name}"/></svg>`;
const profileLink = (url, handle) => url && handle
  ? `<a href="${esc(url)}" target="_blank" rel="noopener">@${esc(handle)}</a>`
  : '';

function age(timestamp) {
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  const days = Math.floor(minutes / 1440);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

function entry(item) {
  const role = item.category === 'roles';
  const title = role ? `${esc(item.role)} at ${esc(item.server)}` : `${esc(item.authorName)} → ${esc(item.targetName)}`;
  const target = profileLink(item.url, role ? item.handle : item.targetHandle);
  const author = item.authorHandle
    ? profileLink(`/u/${encodeURIComponent(item.authorHandle)}`, item.authorHandle)
    : 'Author has no public card';
  const byline = role
    ? [esc(item.displayName), target].filter(Boolean).join(' · ')
    : [author, target && `For ${target}`].filter(Boolean).join(' · ');
  const dates = [fmtMonth(item.start), item.end ? fmtMonth(item.end) : 'Present'].filter(Boolean).join(' – ');
  const members = Number(item.members);
  const detail = role
    ? `<p>${esc(dates)}${members > 0 ? ` · ${members.toLocaleString()} members` : ''}</p>${item.summary ? `<p>${esc(item.summary)}</p>` : ''}`
    : `<p class="review-rating">${esc(item.rating)}/5 rating</p><blockquote>${esc(item.text)}</blockquote>`;
  const disabled = pending.has(item.key) ? ' disabled' : '';

  return `<article class="review-entry" data-key="${esc(item.key)}">
    <div class="review-entry-head">
      <span class="review-entry-icon${role ? '' : ' vouch'}">${icon(role ? 'role' : 'vouch')}</span>
      <div class="review-entry-heading"><h3>${title}</h3>${byline ? `<p>${byline}</p>` : ''}</div>
      ${item.timestamp ? `<time datetime="${new Date(item.timestamp).toISOString()}">${age(item.timestamp)}</time>` : ''}
    </div>
    <div class="review-entry-body">
      ${detail}
      <div class="review-decision">
        <label><span class="sr">Decision note for ${esc(role ? item.role : item.authorName)}</span><input maxlength="300" placeholder="Decision note (optional)" value="${esc(drafts.get(item.key))}"${disabled}></label>
        <button type="button" class="review-button reject" data-decision="reject"${disabled}>Reject</button>
        <button type="button" class="review-button approve" data-decision="approve"${disabled}>${role ? 'Verify role' : 'Approve vouch'}</button>
      </div>
    </div>
  </article>`;
}

function render() {
  const roleCount = items.filter((item) => item.category === 'roles').length;
  const totals = { all: items.length, roles: roleCount, vouches: items.length - roleCount };
  for (const count of counts) count.textContent = totals[count.dataset.count];
  for (const button of nav.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
  }

  $('queueTitle').textContent = labels[filter];
  const oldest = items.find((item) => item.timestamp);
  $('oldest').innerHTML = oldest
    ? `<p><strong>${age(oldest.timestamp)}</strong>${oldest.category === 'roles' ? 'Role verification' : 'Vouch review'}</p>`
    : `<p>${items.length ? 'Submission date unavailable.' : 'Nothing waiting for review.'}</p>`;

  const terms = $('search').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = items.filter((item) =>
    (filter === 'all' || item.category === filter) && terms.every((term) => item.searchText.includes(term)));
  if ($('sort').value === 'newest') shown.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
  $('resultCount').textContent = `${shown.length} of ${totals[filter]} pending`;
  list.innerHTML = shown.length ? shown.map(entry).join('') : `<div class="review-empty">${icon('check')}
    <strong>${terms.length && totals[filter] ? 'No matching reviews' : 'All caught up'}</strong>
    ${terms.length && totals[filter] ? 'Try a different search.' : 'Nothing is waiting in this queue.'}</div>`;
  refresh.disabled = loading || pending.size > 0;
}

function showState(title, description, action = '') {
  status.hidden = false;
  status.innerHTML = `<strong>${title}</strong>${description}${action}`;
}

async function loadQueue() {
  if (loading || pending.size) return;
  loading = true;
  refresh.disabled = true;
  try {
    const response = await fetch('/api/admin/queue', { credentials: 'same-origin', cache: 'no-store' });
    if (response.status === 401 || response.status === 403) {
      ready = false;
      items = [];
      drafts.clear();
      list.replaceChildren();
      nav.hidden = $('workbench').hidden = refresh.hidden = true;
      if (response.status === 401) {
        showState('Sign in to review', 'Use your StaffCard staff account.',
          '<br><a class="review-button approve" href="/api/auth/login?next=/admin/">Sign in with Discord</a>');
      } else {
        showState('Staff access required', 'This Discord account doesn’t have access to the review queue.');
      }
      return;
    }
    if (!response.ok) throw new Error('Queue request failed');
    const data = await response.json();
    items = ['roles', 'vouches'].flatMap((category) => data[category].map((item) => ({
      ...item,
      category,
      timestamp: Date.parse(category === 'roles' ? item.submittedAt : item.createdAt) || null,
      searchText: [
        item.role, item.server, item.displayName, item.handle, item.summary,
        item.authorName, item.authorHandle, item.targetName, item.targetHandle, item.text,
      ].filter(Boolean).join(' ').toLowerCase(),
    }))).sort((a, b) => (a.timestamp ?? Infinity) - (b.timestamp ?? Infinity));
    ready = true;
    status.hidden = true;
    nav.hidden = $('workbench').hidden = refresh.hidden = false;
  } catch {
    if (ready) {
      toast('Couldn’t refresh the queue. Your current results are still shown.');
    } else {
      showState('Could not load the queue', 'Try loading the queue again.',
        '<br><button type="button" class="review-button" id="retry">Try again</button>');
      $('retry').addEventListener('click', loadQueue);
    }
  } finally {
    loading = false;
    refresh.disabled = pending.size > 0;
    if (ready) { render(); jumpToLinked(); }
  }
}

// Links from Discord's review queue open /admin/#<queue key>: show that item and highlight it.
let jumped = false;
function jumpToLinked() {
  if (jumped || !location.hash) return;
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

nav.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-filter]');
  if (!ready || !button) return;
  filter = button.dataset.filter;
  render();
});
$('search').addEventListener('input', render);
$('sort').addEventListener('change', render);
refresh.addEventListener('click', loadQueue);

list.addEventListener('input', (event) => {
  if (event.target.matches('input')) {
    drafts.set(event.target.closest('[data-key]').dataset.key, event.target.value);
  }
});

list.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-decision]');
  if (!button || loading) return;
  const row = button.closest('[data-key]');
  const key = row.dataset.key;
  if (pending.has(key)) return;
  const decision = button.dataset.decision;
  const input = row.querySelector('input');
  const note = input.value;
  pending.add(key);
  input.disabled = true;
  row.querySelectorAll('button').forEach((action) => { action.disabled = true; });
  refresh.disabled = true;
  try {
    const response = await fetch('/api/admin/review', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, decision, note }),
    });
    const result = await response.json().catch(() => ({}));
    if (response.ok || response.status === 409) {
      items = items.filter((item) => item.key !== key);
      drafts.delete(key);
      toast(response.ok ? (decision === 'approve' ? 'Approved' : 'Rejected') : (result.error || 'Already reviewed.'));
    } else {
      toast(result.error || 'Could not save that decision. Try again.');
    }
  } catch {
    toast('Could not save that decision. Try again.');
  } finally {
    pending.delete(key);
    render();
  }
});

loadQueue();
