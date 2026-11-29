// Shared by the browser (editor preview) and the Netlify functions (public page, validation).
// Keep it dependency-free.

/* ---------------- handles ---------------- */

export const RESERVED_HANDLES = new Set(`
www api admin administrator support app apps dashboard mail email smtp help status docs blog cdn static assets
auth login logout signin signout signup register account accounts settings billing staff team about legal privacy
terms security directory jobs job hire hiring careers discord bot bots staffcard rycp root system official
moderator mod mods owner u user users profile profiles edit claim preview test dev staging beta null undefined
`.split(/\s+/).filter(Boolean));

const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;

export const handleKey = (h) => String(h || '').trim().toLowerCase();

/** Returns null when the handle is fine, otherwise a human message. */
export function handleProblem(raw) {
  const h = handleKey(raw);
  if (h.length < 3) return 'Use at least 3 characters.';
  if (h.length > 32) return 'Use 32 characters or fewer.';
  if (!/^[a-z0-9-]+$/.test(h)) return 'Use only letters, numbers and hyphens.';
  if (h.startsWith('-') || h.endsWith('-')) return "Can't start or end with a hyphen.";
  if (h.includes('--')) return "Can't contain two hyphens in a row.";
  if (!HANDLE_RE.test(h)) return 'That handle isn\'t valid.';
  if (RESERVED_HANDLES.has(h)) return 'That handle is reserved.';
  return null;
}

/* ---------------- profile URLs (the only place that builds them) ---------------- */

/**
 * config: { mode: 'path' | 'subdomain', baseDomain: 'staffcard.example.com', origin: 'https://...' }
 * Subdomain mode only once production wildcard routing is verified (see BUILD-PLAN.md).
 */
export function profileUrl(handle, config = {}) {
  const h = handleKey(handle);
  if (config.mode === 'subdomain' && config.baseDomain) return `https://${h}.${config.baseDomain}/`;
  const origin = (config.origin || '').replace(/\/$/, '');
  return `${origin}/u/${h}`;
}

/* ---------------- content ---------------- */

export const AVAILABILITY = {
  open:        { label: 'Open to roles',      tone: 'ok' },
  paid:        { label: 'Paid work only',     tone: 'accent' },
  busy:        { label: 'Limited availability', tone: 'warn' },
  unavailable: { label: 'Not available',      tone: 'muted' },
};

export const LIMITS = {
  displayName: 32, headline: 60, bio: 600,
  specialties: 8, specialty: 24,
  roles: 15, server: 40, role: 40, summary: 240,
  links: 5, linkLabel: 24, linkUrl: 200,
};

export const emptyContent = (displayName = '') => ({
  displayName, headline: '', bio: '', availability: 'open',
  specialties: [], roles: [], links: [], avatar: 'discord', avatarVersion: 0,
});

const str = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Cleans member-supplied content. Returns { content, errors }. Never trusts the client. */
export function cleanContent(input = {}) {
  const errors = [];
  const c = emptyContent();
  c.displayName = str(input.displayName, LIMITS.displayName);
  if (!c.displayName) errors.push('Add a display name.');
  c.headline = str(input.headline, LIMITS.headline);
  c.bio = String(input.bio ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, LIMITS.bio);
  c.availability = Object.hasOwn(AVAILABILITY, input.availability) ? input.availability : 'open';
  c.avatar = input.avatar === 'custom' ? 'custom' : 'discord';
  c.avatarVersion = Number.isInteger(input.avatarVersion) && input.avatarVersion >= 0 ? input.avatarVersion : 0;

  const seen = new Set();
  for (const s of Array.isArray(input.specialties) ? input.specialties : []) {
    const v = str(s, LIMITS.specialty);
    if (v && !seen.has(v.toLowerCase()) && c.specialties.length < LIMITS.specialties) { seen.add(v.toLowerCase()); c.specialties.push(v); }
  }

  (Array.isArray(input.roles) ? input.roles : []).slice(0, LIMITS.roles).forEach((r, i) => {
    const role = {
      id: /^[a-z0-9]{6,24}$/.test(r?.id) ? r.id : `r${Date.now().toString(36)}${i}`,
      server: str(r?.server, LIMITS.server),
      role: str(r?.role, LIMITS.role),
      start: MONTH_RE.test(r?.start) ? r.start : '',
      end: MONTH_RE.test(r?.end) ? r.end : '',
      members: Number.isFinite(+r?.members) && +r.members > 0 ? Math.min(Math.round(+r.members), 50_000_000) : null,
      summary: str(r?.summary, LIMITS.summary),
    };
    const n = i + 1;
    if (!role.server) errors.push(`Role ${n}: add the server name.`);
    if (!role.role) errors.push(`Role ${n}: add your role.`);
    if (!role.start) errors.push(`Role ${n}: add a start month.`);
    if (role.start && role.end && role.end < role.start) errors.push(`Role ${n}: the end month is before the start.`);
    c.roles.push(role);
  });

  (Array.isArray(input.links) ? input.links : []).slice(0, LIMITS.links).forEach((l, i) => {
    const label = str(l?.label, LIMITS.linkLabel);
    const raw = str(l?.url, LIMITS.linkUrl);
    if (!label && !raw) return;
    let ok = false;
    try { const u = new URL(raw); ok = u.protocol === 'https:' && !u.username && !u.password; } catch {}
    if (!ok) { errors.push(`Link ${i + 1}: use a full https:// address.`); return; }
    c.links.push({ label: label || new URL(raw).hostname.replace(/^www\./, ''), url: raw });
  });

  return { content: c, errors };
}

/* ---------------- onboarding ---------------- */

export const INTENTS = {
  staff:  'Staff looking for roles',
  hiring: 'Hiring staff for a server',
  both:   'Both',
};

export const SPECIALTY_PRESETS = [
  'Moderation', 'Support tickets', 'Community', 'Events', 'Partnerships', 'Administration',
  'Development', 'Design', 'Content & social', 'Recruitment', 'Management',
];

/**
 * Turns onboarding answers into the first draft of a card. Used by the onboarding page
 * (live preview) and by POST /api/onboarding (what actually gets saved), so both agree.
 * answers: { intent, specialties[], availability, role?: {server, role, start, end}, displayName, headline }
 */
export function onboardingContent(answers = {}, base = emptyContent()) {
  const role = answers.role && (answers.role.server || answers.role.role || answers.role.start)
    ? [{ id: answers.role.id || 'rfirst0001', server: answers.role.server, role: answers.role.role, start: answers.role.start, end: answers.role.end || '' }]
    : [];
  return cleanContent({
    ...base,
    displayName: answers.displayName,
    headline: answers.headline,
    availability: answers.availability,
    specialties: answers.specialties,
    roles: role,
  });
}

/* ---------------- rendering ---------------- */

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtMonth = (m) => (MONTH_RE.test(m) ? `${MONTHS[+m.slice(5) - 1]} ${m.slice(0, 4)}` : '');
const fmtMembers = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, '')}k` : String(n));
const initials = (s) => (String(s).match(/[A-Za-z0-9]/g) || ['?']).slice(0, 2).join('').toUpperCase();
const hue = (s) => [...String(s)].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7) % 360;

export const VERIFY_STATES = {
  verified:  { label: 'Verified',   cls: '' },
  in_review: { label: 'In review',  cls: 'pending' },
  rejected:  { label: 'Not verified', cls: 'muted' },
  none:      { label: 'Unverified', cls: 'muted' },
};

/* ---------------- appearance (stored apart from content) ---------------- */

export const THEMES = {
  nebula:  { name: 'Nebula',  from: '#8b5cf6', via: '#6d3df5', to: '#2a1470' },
  aurora:  { name: 'Aurora',  from: '#34d399', via: '#3b82f6', to: '#6d28d9' },
  sunset:  { name: 'Sunset',  from: '#fb923c', via: '#f43f5e', to: '#7e22ce' },
  ocean:   { name: 'Ocean',   from: '#38bdf8', via: '#2563eb', to: '#172554' },
  ember:   { name: 'Ember',   from: '#fbbf24', via: '#ea580c', to: '#7f1d1d' },
  rose:    { name: 'Rose',    from: '#f9a8d4', via: '#ec4899', to: '#6b21a8' },
  mint:    { name: 'Mint',    from: '#a7f3d0', via: '#10b981', to: '#134e4a' },
  graphite:{ name: 'Graphite',from: '#e5e7eb', via: '#6b7280', to: '#111827' },
};
export const DEFAULT_THEME = 'nebula';

/** Cleans appearance settings. New options get added here with defaults, so old cards keep working. */
export function cleanAppearance(input = {}) {
  return {
    layoutVersion: 1,
    theme: Object.hasOwn(THEMES, input?.theme) ? input.theme : DEFAULT_THEME,
  };
}

const themeStyle = (key) => {
  const t = THEMES[key] || THEMES[DEFAULT_THEME];
  return `--t1:${t.from};--t2:${t.via};--t3:${t.to}`;
};

/**
 * Renders the portfolio card. Hierarchy follows the homepage "nova" card:
 * identity + availability, staff history with verification, then approved vouches.
 *
 * profile:      { handle, avatarUrl, content, url? }
 * appearance:   { theme }                                                         (member's choice)
 * verification: { roles: { [roleId]: 'verified' | 'in_review' | 'rejected' } }   (StaffCard records only)
 * vouches:      { approved: [{ author, rating, text, date }] }                   (StaffCard records only)
 */
export function renderCard({ profile, appearance = {}, verification = {}, vouches = {} }) {
  const c = profile.content || emptyContent();
  const a = cleanAppearance(appearance);
  const roleStates = verification.roles || {};
  const approved = Array.isArray(vouches.approved) ? vouches.approved : [];
  const verifiedCount = c.roles.filter((r) => roleStates[r.id] === 'verified').length;
  const av = AVAILABILITY[c.availability] || AVAILABILITY.open;
  const rating = approved.length ? approved.reduce((s, v) => s + (+v.rating || 0), 0) / approved.length : null;
  const stars = (n) => `<span class="pc-stars" aria-hidden="true">${'★'.repeat(n)}<i>${'★'.repeat(5 - n)}</i></span>`;

  const roles = c.roles.length ? c.roles.map((r) => {
    const st = VERIFY_STATES[roleStates[r.id]] || VERIFY_STATES.none;
    const when = [fmtMonth(r.start), r.end ? fmtMonth(r.end) : (r.start ? 'now' : '')].filter(Boolean).join(' to ');
    const meta = [when, r.members ? `${fmtMembers(r.members)} members` : ''].filter(Boolean).join(' · ');
    return `<div class="role${r.end ? '' : ' current'}">
      <div class="role-ico" style="--h:${hue(r.server)}">${esc(initials(r.server))}</div>
      <div><b>${esc(r.server)}</b><span class="role-title">${esc(r.role)}</span><span>${esc(meta)}</span>${r.summary ? `<p>${esc(r.summary)}</p>` : ''}</div>
      <em class="${st.cls}">${st.label}</em>
    </div>`;
  }).join('') : `<p class="empty">No staff roles added yet.</p>`;

  const vouchList = approved.length ? approved.slice(0, 6).map((v) => `<figure class="vouch">
      <blockquote>${esc(v.text)}</blockquote>
      <figcaption><b>${esc(v.author)}</b>${stars(Math.max(0, Math.min(5, Math.round(+v.rating))))}</figcaption>
    </figure>`).join('') : `<p class="empty">No approved vouches yet. They appear here once StaffCard's team approves them.</p>`;

  return `<article class="dashboard pc" data-theme="${a.theme}" style="${themeStyle(a.theme)}" aria-label="${esc(c.displayName)}'s StaffCard">
    <div class="pc-banner" aria-hidden="true"><i></i><i></i><span>STAFFCARD</span></div>
    <div class="pc-head">
      <div class="pc-ring"><img class="pc-avatar" src="${esc(profile.avatarUrl)}" alt="" width="88" height="88"></div>
      <div class="pc-badges">
        <span class="pc-avail tone-${av.tone}"><i></i>${esc(av.label)}</span>
        ${verifiedCount ? `<span class="pc-pill"><svg class="ico" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>Verified</span>` : ''}
      </div>
    </div>
    <div class="pc-id">
      <h1 class="pc-name">${esc(c.displayName || 'Your name')}</h1>
      <div class="pc-handle">@${esc(profile.handle || 'handle')}${c.headline ? ` <b>·</b> ${esc(c.headline)}` : ''}</div>
    </div>
    ${c.bio ? `<p class="pc-bio">${esc(c.bio).replace(/\n/g, '<br>')}</p>` : ''}
    ${c.specialties.length ? `<ul class="chips">${c.specialties.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
    ${c.links.length ? `<div class="pc-links">${c.links.map((l) => `<a href="${esc(l.url)}" rel="nofollow noopener ugc" target="_blank">${esc(l.label)} ↗</a>`).join('')}</div>` : ''}

    <div class="pc-stats">
      <div><b>${verifiedCount}<small>/${c.roles.length}</small></b><span>Verified roles</span></div>
      <div><b>${approved.length}</b><span>Approved vouches</span></div>
      <div><b>${rating ? rating.toFixed(1) : 'New'}</b><span>${rating ? 'Rating' : 'No rating yet'}</span></div>
    </div>

    <h2 class="dash-label"><span>Staff history</span><span>${verifiedCount} of ${c.roles.length} verified</span></h2>
    <div class="dash-rows">${roles}</div>

    <h2 class="dash-label"><span>Approved vouches</span>${rating ? `<span class="pc-rate">${rating.toFixed(1)} ${stars(Math.round(rating))}</span>` : `<span>${approved.length}</span>`}</h2>
    <div class="vouches">${vouchList}</div>

    <footer class="pc-foot"><span>${esc((profile.url || `staffcard/u/${profile.handle || 'handle'}`).replace(/^https?:\/\//, ''))}</span><span class="pc-mark">Roles and vouches checked by StaffCard</span></footer>
  </article>`;
}
