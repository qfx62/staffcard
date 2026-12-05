// Notification bell for signed-in pages. mountBell(container) draws the button and the drop-down.
import { esc } from './shared.mjs?v=21';

const BELL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0"/></svg>';
const LOOK = {
  vouch_received: ['💬', 'good'], vouch_pending: ['⏳', ''], vouch_approved: ['✅', 'good'], vouch_rejected: ['✖', 'bad'], vouch_removed: ['✖', 'bad'],
  role_verified: ['✅', 'good'], role_rejected: ['✎', 'bad'], like: ['❤', 'like'], listing_approved: ['🚀', 'good'], listing_rejected: ['✖', 'bad'],
  listing_removed: ['✖', 'bad'], featured: ['⭐', 'good'], feature_declined: ['✖', 'bad'], report_closed: ['🛡', ''], suspended: ['⚠', 'bad'], unsuspended: ['✅', 'good'],
};

function ago(iso) {
  const m = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60000));
  if (m < 1) return 'Just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.floor(m / 60)} h ago`;
  const d = Math.floor(m / 1440);
  return d < 30 ? `${d} ${d === 1 ? 'day' : 'days'} ago` : new Date(iso).toLocaleDateString();
}

export function mountBell(root) {
  if (!root) return;
  root.innerHTML = `<button type="button" class="bell-btn" aria-haspopup="true" aria-expanded="false" aria-label="Notifications">${BELL}</button>`;
  const btn = root.querySelector('button');
  let panel = null, data = { items: [], unread: 0 };

  const badge = () => {
    root.querySelector('.bell-dot')?.remove();
    btn.setAttribute('aria-label', data.unread ? `Notifications (${data.unread} new)` : 'Notifications');
    if (data.unread) btn.insertAdjacentHTML('beforeend', `<span class="bell-dot">${data.unread > 9 ? '9+' : data.unread}</span>`);
  };
  const load = async (ring) => {
    const r = await fetch('/api/notifications', { credentials: 'same-origin' }).catch(() => null);
    if (!r?.ok) return;
    const before = data.unread;
    data = await r.json();
    badge();
    if (ring && data.unread > before) { btn.classList.remove('ring'); void btn.offsetWidth; btn.classList.add('ring'); }
  };
  const close = () => { panel?.remove(); panel = null; btn.setAttribute('aria-expanded', 'false'); };
  const open = async () => {
    panel = document.createElement('div');
    panel.className = 'bell-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Notifications');
    panel.innerHTML = `<div class="bell-head"><b>Notifications</b>${data.unread ? `<span class="pill">${data.unread} new</span>` : ''}</div>
      ${data.items.length ? `<ul class="bell-list">${data.items.map((n) => {
        const [ico, tone] = LOOK[n.kind] || ['🔔', ''];
        return `<li class="${n.unread ? 'unread' : ''}"><span class="bell-ico ${tone}" aria-hidden="true">${ico}</span><div class="bell-txt"><b>${esc(n.title)}</b>${n.text ? `<p>${esc(n.text)}</p>` : ''}<time datetime="${esc(n.at)}">${ago(n.at)}</time></div>${n.link && /^\/[^/]/.test(n.link) ? `<a href="${esc(n.link)}" aria-label="${esc(n.title)}"></a>` : ''}</li>`;
      }).join('')}</ul>` : '<p class="bell-empty">Nothing yet. You\'ll see vouches, likes and verification updates here.</p>'}`;
    root.append(panel);
    btn.setAttribute('aria-expanded', 'true');
    if (data.unread) {
      await fetch('/api/notifications', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{"action":"read"}' }).catch(() => null);
      data.unread = 0; data.items = data.items.map((n) => ({ ...n, unread: false }));
      badge();
    }
  };
  btn.addEventListener('click', (e) => { e.stopPropagation(); if (panel) close(); else open(); });
  document.addEventListener('click', (e) => { if (panel && !root.contains(e.target)) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && panel) { close(); btn.focus(); } });
  load(false);
  setInterval(() => { if (!panel && document.visibilityState === 'visible') load(true); }, 60_000);
}
