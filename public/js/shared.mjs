// Shared by the browser (editor preview) and the Netlify functions (public page, validation).
// Keep it dependency-free.

/* ---------------- handles ---------------- */

export const RESERVED_HANDLES = new Set(`
www api admin administrator support app apps dashboard mail email smtp help status docs blog cdn static assets
auth login logout signin signout signup register account accounts settings billing staff team about legal privacy
terms security directory jobs job hire hiring careers discord bot bots staffcard rycp root system official
moderator mod mods owner u user users profile profiles edit claim preview test dev staging beta null undefined
explore servers server featured feature pricing price pro premium plus plans plan upgrade checkout pay payment payments
shop store invoice invoices refund notifications notification inbox messages message reports report moderation
verify verified verification apply applications application review reviews queue vouch vouches like likes
contact news home index search webhook webhooks oauth callback session sessions robots sitemap favicon
img images js css vendor media upload uploads download downloads error errors tos imprint impressum dmca abuse
safety trust partners partner press brand everyone here anonymous guest nobody deleted banned suspended
ticket tickets appeal appeals panel console analytics stats leaderboard top new hot trending random
`.split(/\s+/).filter(Boolean));

// Words a handle may not contain anywhere (impersonation of StaffCard or Discord staff, links, slurs).
const BLOCKED_PARTS = ['staffcard', 'official', 'administrator', 'discordstaff', 'discord-staff', 'trustandsafety', 'trust-and-safety',
  'discordgg', 'netlifyapp', 'youtubecom', 'nigger', 'nigga', 'faggot', 'retard', 'hitler', 'nazi', 'rapist', 'pedophile', 'porn', 'hentai', 'cunt', 'whore'];
// Handles that start like a link, an admin page or a Discord team account.
const BLOCKED_START = /^(https?|www-|www\d|admin|mod-|mods-|staff-|support-team|discord-|discordapp|api-)/;

const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;

export const handleKey = (h) => String(h || '').trim().toLowerCase();

/** Format only (length, characters). Used to look up existing cards, so older handles keep working. */
export function handleFormatProblem(raw) {
  const h = handleKey(raw);
  if (h.length < 3) return 'Use at least 3 characters.';
  if (h.length > 32) return 'Use 32 characters or fewer.';
  if (!/^[a-z0-9-]+$/.test(h)) return 'Use only letters, numbers and hyphens.';
  if (h.startsWith('-') || h.endsWith('-')) return "Can't start or end with a hyphen.";
  if (h.includes('--')) return "Can't contain two hyphens in a row.";
  if (!HANDLE_RE.test(h)) return "That handle isn't valid.";
  return null;
}

/** Returns null when the handle can be claimed, otherwise a human message. */
export function handleProblem(raw) {
  const format = handleFormatProblem(raw);
  if (format) return format;
  const h = handleKey(raw), flat = h.replace(/-/g, '');
  if (RESERVED_HANDLES.has(h) || RESERVED_HANDLES.has(flat)) return 'That name is reserved for a StaffCard page. Pick another one.';
  if (BLOCKED_START.test(h)) return "Handles can't start like a link or a staff account. Pick another one.";
  if (BLOCKED_PARTS.some((w) => flat.includes(w.replace(/-/g, '')))) return "That handle isn't allowed. Pick another one.";
  if (/^\d+$/.test(h) && h.length > 8) return "Handles can't be only a long number (that looks like a Discord ID).";
  if (/(com|net|org|gg|app|io)$/.test(flat) && /(discord|netlify|youtube|github|vercel|gmail)/.test(flat)) return 'Use a name, not a link.';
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
// Role dates: a month ("2026-02"), or a month with an optional day ("2026-02-20").
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$/;
export const isRoleDate = (v) => {
  if (!MONTH_RE.test(v || '')) return false;
  if (v.length === 7) return true;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === v; // rejects 2026-02-31
};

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
      start: isRoleDate(r?.start) ? r.start : '',
      end: isRoleDate(r?.end) ? r.end : '',
      members: Number.isFinite(+r?.members) && +r.members > 0 ? Math.min(Math.round(+r.members), 50_000_000) : null,
      summary: str(r?.summary, LIMITS.summary),
      logo: /^l[a-z0-9]{10,30}$/.test(r?.logo || '') ? r.logo : null, // uploaded server logo (see server/server-logo.mjs)
      // Invite to the server (code only). The server's real details are filled in by StaffCard from Discord
      // (server/role-invites.mjs); whatever a browser sends for them is replaced on save.
      invite: inviteCodeOf(r?.invite),
      guildId: /^\d{15,25}$/.test(r?.guildId || '') ? r.guildId : null,
      guildName: r?.guildName ? str(r.guildName, 100) : null,
      guildIcon: /^(a_)?[a-f0-9]{32}$/.test(r?.guildIcon || '') ? r.guildIcon : null,
    };
    const n = i + 1;
    if (!role.server) errors.push(`Role ${n}: add the server name.`);
    if (!role.role) errors.push(`Role ${n}: add your role.`);
    if (!role.start) errors.push(`Role ${n}: add a start month.`);
    if (role.start && role.end && endsBeforeStart(role.start, role.end)) errors.push(`Role ${n}: the end date is before the start.`);
    c.roles.push(role);
  });

  let pinned = false;
  (Array.isArray(input.links) ? input.links : []).slice(0, LIMITS.links).forEach((l, i) => {
    const label = str(l?.label, LIMITS.linkLabel);
    let raw = str(l?.url, LIMITS.linkUrl);
    if (!label && !raw) return;
    // Email links: a plain address (or mailto:) becomes mailto:address.
    const email = raw.replace(/^mailto:/i, '');
    // A plain address counts as email too (the dashboard shows email links without "mailto:").
    const isMail = (l?.icon === 'email' || /^mailto:/i.test(raw) || !/^[a-z]+:/i.test(raw)) && /^[^\s@<>"'/:]+@[^\s@<>"'/:]+\.[a-z]{2,}$/i.test(email);
    if (isMail) raw = `mailto:${email}`;
    let ok = isMail;
    if (!ok) try { const u = new URL(raw); ok = u.protocol === 'https:' && !u.username && !u.password; } catch {}
    if (!ok) { errors.push(l?.icon === 'email' ? `Link ${i + 1}: enter a valid email address.` : `Link ${i + 1}: use a full https:// address.`); return; }
    const icon = Object.hasOwn(LINK_ICONS, l?.icon) ? l.icon : detectLinkIcon(raw);
    const pin = !!l?.pinned && !pinned;
    if (pin) pinned = true;
    c.links.push({ label: label || (isMail ? 'Email' : LINK_ICONS[icon]?.hosts ? LINK_ICONS[icon].name : new URL(raw).hostname.replace(/^www\./, '')), url: raw, icon, pinned: pin });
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
    ? [{ id: answers.role.id || 'rfirst0001', server: answers.role.server, role: answers.role.role, start: answers.role.start, end: answers.role.end || '', invite: answers.role.invite }]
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
/** Compares by day when both dates have one, otherwise by month ("Feb 2026" includes 20 Feb). */
export const endsBeforeStart = (start, end) => (start.length > 7 && end.length > 7 ? end < start : end.slice(0, 7) < start.slice(0, 7));
export const fmtMonth = (m) => (isRoleDate(m) ? `${m.length > 7 ? `${+m.slice(8)} ` : ''}${MONTHS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}` : '');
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
  nebula:  { name: 'Nebula',  from: '#c4b5fd', via: '#7c4dff', to: '#3b1d9e' },
  aurora:  { name: 'Aurora',  from: '#34d399', via: '#3b82f6', to: '#6d28d9' },
  sunset:  { name: 'Sunset',  from: '#fb923c', via: '#f43f5e', to: '#7e22ce' },
  ocean:   { name: 'Ocean',   from: '#38bdf8', via: '#2563eb', to: '#172554' },
  ember:   { name: 'Ember',   from: '#fbbf24', via: '#ea580c', to: '#7f1d1d' },
  rose:    { name: 'Rose',    from: '#f9a8d4', via: '#ec4899', to: '#6b21a8' },
  mint:    { name: 'Mint',    from: '#a7f3d0', via: '#10b981', to: '#134e4a' },
  graphite:{ name: 'Graphite',from: '#e5e7eb', via: '#6b7280', to: '#111827' },
};
export const DEFAULT_THEME = 'nebula';

/* ---------------- cosmetics ----------------
 * Every option has a default that matches how cards looked before it existed, so old cards never change by themselves. */
export const COVER_PRESETS = {
  theme:   { name: 'Theme' },
  nebula:  { name: 'Nebula',  css: 'radial-gradient(120% 140% at 15% 0%,#8b5cf6 0%,transparent 55%),radial-gradient(90% 120% at 100% 100%,#312e81 0%,transparent 60%),#140c2e' },
  aurora:  { name: 'Aurora',  css: 'linear-gradient(120deg,#0f766e,#2563eb 45%,#7c3aed)' },
  sunset:  { name: 'Sunset',  css: 'linear-gradient(120deg,#f97316,#e11d48 50%,#6d28d9)' },
  ocean:   { name: 'Ocean',   css: 'linear-gradient(160deg,#0ea5e9,#1e3a8a 60%,#0b1026)' },
  ember:   { name: 'Ember',   css: 'radial-gradient(100% 140% at 80% 0%,#f59e0b,transparent 55%),linear-gradient(120deg,#7f1d1d,#ea580c)' },
  midnight:{ name: 'Midnight',css: 'radial-gradient(60% 120% at 50% 120%,#4c1d95,transparent 70%),linear-gradient(180deg,#0b0720,#120a2e)' },
  mono:    { name: 'Mono',    css: 'linear-gradient(135deg,#27272a,#09090b)' },
};
export const COSMETICS = {
  mode:   { dark: 'Dark', light: 'Light' },
  frame:  { orbit: 'Orbit', ring: 'Thin ring', glow: 'Soft glow', glass: 'Glass rim' },
  finish: { frosted: 'Frosted glass', matte: 'Matte', holo: 'Holographic' },
  motion: { sweep: 'Tilt + light sweep', tilt: 'Soft tilt', still: 'Still' },
  layout: { split: 'Split portfolio', compact: 'Compact card', timeline: 'Career timeline' },
};
/** Illustrated avatar decorations (public/img/frames, 512x512 with a see-through middle). */
export const DECORATIONS = {
  'evergreen-lights': 'Evergreen Lights', frostbite: 'Frostbite', 'violet-glass': 'Violet Glass', 'copper-circuit': 'Copper Circuit',
  'maple-drift': 'Maple Drift', 'night-orbit': 'Night Orbit', 'koi-current': 'Koi Current', 'cloud-nine': 'Cloud Nine',
  'ember-forge': 'Ember Forge', afterglow: 'Afterglow',
};
export const decorationUrl = (key) => (Object.hasOwn(DECORATIONS, key) ? `/img/frames/${key}.webp` : '');
const pick = (v, options, fallback) => (Object.hasOwn(options, v) ? v : fallback);
const pct = (v, fallback = 50) => (Number.isFinite(+v) ? Math.max(0, Math.min(100, Math.round(+v))) : fallback);
export const isHex = (v) => /^#[0-9a-f]{6}$/i.test(String(v || ''));

/** Cleans appearance settings. New options get added here with defaults, so old cards keep working. */
export function cleanAppearance(input = {}) {
  const c = input?.cover || {};
  const kind = pick(c.kind, { none: 1, gradient: 1, image: 1 }, 'none');
  return {
    layoutVersion: 1,
    theme: Object.hasOwn(THEMES, input?.theme) ? input.theme : DEFAULT_THEME,
    mode: pick(input?.mode, COSMETICS.mode, 'dark'),
    accent: isHex(input?.accent) ? input.accent.toLowerCase() : '',
    cover: {
      kind,
      preset: pick(c.preset, COVER_PRESETS, 'theme'),
      v: Number.isInteger(c.v) && c.v > 0 ? c.v : 0, // uploaded image version, owned by /api/cover
      yDesktop: pct(c.yDesktop), yMobile: pct(c.yMobile),
    },
    frame: pick(input?.frame, COSMETICS.frame, 'orbit'),
    decoration: Object.hasOwn(DECORATIONS, input?.decoration) ? input.decoration : '',
    finish: pick(input?.finish, COSMETICS.finish, 'frosted'),
    motion: pick(input?.motion, COSMETICS.motion, 'sweep'),
    layout: pick(input?.layout, COSMETICS.layout, 'split'),
  };
}

/** The three card colours: the theme's, or ones derived from a custom accent. */
export function cardColors(appearance = {}) {
  const a = cleanAppearance(appearance);
  const t = THEMES[a.theme] || THEMES[DEFAULT_THEME];
  if (!a.accent) return { from: t.from, via: t.via, to: t.to };
  const n = parseInt(a.accent.slice(1), 16), ch = [n >> 16, (n >> 8) & 255, n & 255];
  const hex = (k) => `#${ch.map((x) => Math.round(k > 0 ? x + (255 - x) * k : x * (1 + k)).toString(16).padStart(2, '0')).join('')}`;
  return { from: hex(0.55), via: a.accent, to: hex(-0.55) };
}
const themeStyle = (key, appearance = null) => {
  const t = appearance ? cardColors(appearance) : (THEMES[key] || THEMES[DEFAULT_THEME]);
  return `--t1:${t.from};--t2:${t.via};--t3:${t.to}`;
};
const coverStyle = (a, coverUrl) => {
  const { cover } = a;
  if (cover.kind === 'image' && coverUrl) return `background-image:url('${esc(coverUrl)}');--cy-d:${cover.yDesktop}%;--cy-m:${cover.yMobile}%`;
  if (cover.preset === 'theme' || !COVER_PRESETS[cover.preset]?.css) return 'background:linear-gradient(120deg,var(--t1),var(--t2) 45%,var(--t3))';
  return `background:${COVER_PRESETS[cover.preset].css}`;
};

/* ---------------- link icons (public/img/links) ---------------- */
export const LINK_ICONS = {
  website:    { name: 'Website' },
  portfolio:  { name: 'Portfolio' },
  discord:    { name: 'Discord',    hosts: ['discord.gg', 'discord.com', 'discordapp.com'] },
  github:     { name: 'GitHub',     hosts: ['github.com'] },
  x:          { name: 'X',          hosts: ['x.com', 'twitter.com'] },
  youtube:    { name: 'YouTube',    hosts: ['youtube.com', 'youtu.be'] },
  twitch:     { name: 'Twitch',     hosts: ['twitch.tv'] },
  tiktok:     { name: 'TikTok',     hosts: ['tiktok.com'] },
  instagram:  { name: 'Instagram',  hosts: ['instagram.com'] },
  telegram:   { name: 'Telegram',   hosts: ['t.me', 'telegram.me', 'telegram.org'] },
  reddit:     { name: 'Reddit',     hosts: ['reddit.com'] },
  builtbybit: { name: 'BuiltByBit', hosts: ['builtbybit.com'] },
  modrinth:   { name: 'Modrinth',   hosts: ['modrinth.com'] },
  curseforge: { name: 'CurseForge', hosts: ['curseforge.com'] },
  email:      { name: 'Email' },
};
/** Best icon for a URL (used when someone leaves the icon on "Automatic"). */
export function detectLinkIcon(url) {
  if (/^mailto:/i.test(url || '')) return 'email';
  let host = '';
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { return 'website'; }
  for (const [key, v] of Object.entries(LINK_ICONS)) if (v.hosts?.some((h) => host === h || host.endsWith(`.${h}`))) return key;
  return 'website';
}
export const linkIconUrl = (key, style = 'glyph') => `/img/links/${style}/${Object.hasOwn(LINK_ICONS, key) ? key : 'website'}.png`;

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
  const allVouches = Array.isArray(vouches.approved) ? vouches.approved : [];
  // Imported (legacy) vouches are shown but never count towards the rating or the approved total.
  const approved = allVouches.filter((v) => !v.imported);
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

    <footer class="pc-foot"><span>${esc((profile.url || `staffcard/u/${profile.handle || 'handle'}`).replace(/^https?:\/\//, '').replace(/\/$/, ''))}</span><span class="pc-mark">Roles and vouches checked by StaffCard</span></footer>
  </article>`;
}


/* ---------------- ID badge layout (onboarding preview) ----------------
 * Same data as renderCard, laid out as a hanging staff badge:
 * overview (identity, main role, availability, stats, share), then About,
 * Staff history + Approved vouches (side by side when the card is wide), then links.
 */
const ICON = {
  role: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18"/>',
  vouch: '<path d="M7 11H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v6c0 2.5-1.5 4-4 4.5M17 11h-3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v6c0 2.5-1.5 4-4 4.5"/>',
  about: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1"/>',
  share: '<path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v13"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  discord: '<path d="M8.5 15.5c2 1 5 1 7 0M9 11.5h.01M15 11.5h.01"/><path d="M7.5 6.5a14 14 0 0 1 9 0c1.6 2.3 2.6 5 2.5 8.5a11 11 0 0 1-4 2l-1-1.8M9 15.2 8 17a11 11 0 0 1-4-2C3.9 11.5 4.9 8.8 6.5 6.5"/>',
  link: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
};
const icon = (k, cls = 'bc-ico') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>`;
const isDiscord = (url) => { try { return /(^|\.)(discord\.gg|discord\.com|discordapp\.com)$/.test(new URL(url).hostname); } catch { return false; } };

export function mainRole(c) {
  if (c.headline) return c.headline;
  const r = c.roles.find((x) => !x.end) || c.roles[0];
  if (r) return `${r.role} at ${r.server}`;
  return c.specialties[0] ? `${c.specialties[0]} staff` : 'Discord staff';
}

export function renderBadge({ profile, appearance = {}, verification = {}, vouches = {}, interactive = true }) {
  const look = cleanAppearance(appearance);
  const c = profile.content || emptyContent();
  const a = cleanAppearance(appearance);
  const states = verification.roles || {};
  const allVouches = Array.isArray(vouches.approved) ? vouches.approved : [];
  // Imported (legacy) vouches are shown but never count towards the rating or the approved total.
  const approved = allVouches.filter((v) => !v.imported);
  const verified = c.roles.filter((r) => states[r.id] === 'verified').length;
  const av = AVAILABILITY[c.availability] || AVAILABILITY.open;
  const rating = approved.length ? approved.reduce((s, v) => s + (+v.rating || 0), 0) / approved.length : null;
  const url = profile.url || `staffcard/u/${profile.handle || 'handle'}`;
  const stars = (n) => `<span class="pc-stars" aria-label="${n} of 5 stars">${'★'.repeat(n)}<i>${'★'.repeat(5 - n)}</i></span>`;

  // Public cards show the first few items; "View all" opens a pop-up with every role / vouch (see renderDetails).
  const compact = look.layout === 'compact';
  const timeline = look.layout === 'timeline';
  const ROLE_LIMIT = interactive ? (compact ? 2 : timeline ? 5 : 3) : Infinity;
  const VOUCH_LIMIT = interactive ? (compact ? 2 : 3) : 4;
  const arrow = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const viewAll = (dlg, n, what) => (interactive && n > 0 ? `<button type="button" class="bc-all" data-open="${dlg}">View all ${n} ${what}${arrow}</button>` : '');
  const roles = c.roles.length
    ? `<ul class="bc-list bc-timeline">${c.roles.slice(0, ROLE_LIMIT).map((r) => roleItem(r, states[r.id], { dated: timeline })).join('')}</ul>${viewAll('rolesDlg', c.roles.length, c.roles.length === 1 ? 'server' : 'servers')}`
    : `<p class="bc-empty">No roles yet. Roles you add appear here and show <b>Verified</b> once StaffCard confirms them with the server.</p>`;

  const ordered = [...approved, ...allVouches.filter((v) => v.imported)];
  const vouchList = ordered.length
    ? `<ul class="bc-list bc-vouches">${ordered.slice(0, VOUCH_LIMIT).map((v) => vouchItem(v, { interactive })).join('')}</ul>${viewAll('vouchesDlg', ordered.length, ordered.length === 1 ? 'vouch' : 'vouches')}`
    : `<p class="bc-empty">No approved vouches yet. People you've worked with can vouch for you, and each vouch is reviewed before it counts.</p>`;

  const tab = interactive ? '' : ' tabindex="-1"';
  const linkAttrs = (l) => `href="${esc(l.url)}"${/^mailto:/i.test(l.url) ? '' : ' rel="nofollow noopener ugc" target="_blank"'}${tab}`;
  const linkIcon = (l, cls, style = 'glyph') => `<img class="${cls}" src="${linkIconUrl(l.icon || detectLinkIcon(l.url), style)}" alt="" width="20" height="20" loading="lazy">`;
  const linkHost = (l) => (/^mailto:/i.test(l.url) ? l.url.slice(7) : (() => { try { return new URL(l.url).hostname.replace(/^www\./, ''); } catch { return ''; } })());
  const showcase = c.links.find((l) => l.pinned);
  const showcaseHtml = showcase ? `<a class="bc-showcase" ${linkAttrs(showcase)}>${linkIcon(showcase, 'bc-show-ico', 'tile')}
      <span class="bc-show-text"><b>${esc(showcase.label)}</b><small>${esc(linkHost(showcase))}</small></span>
      <svg class="bc-show-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M8 7h9v9"/></svg></a>` : '';
  const others = c.links.filter((l) => l !== showcase);
  const links = others.length ? `<footer class="bc-links">${others.map((l) => `<a class="bc-link" ${linkAttrs(l)}>${linkIcon(l, 'bc-link-ico')}<span>${esc(l.label || LINK_ICONS[l.icon]?.name || 'Link')}</span></a>`).join('')}</footer>` : '';
  const aboutSec = `<section class="bc-sec">
      <h2>${icon('about')}About</h2>
      ${c.bio ? `<p class="bc-bio"${interactive ? ' data-clamp' : ''}>${esc(c.bio).replace(/\n/g, '<br>')}</p>` : `<p class="bc-empty">No bio yet.</p>`}
      ${c.specialties.length ? `<ul class="chips">${c.specialties.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
    </section>`;
  // Career timeline: staff history comes first, full width, with the dates down the left of the line.
  const exp = fmtDuration(c.roles.reduce((n, r) => n + roleMonths(r.start, r.end), 0));
  const historySec = `<section class="bc-sec${timeline ? ' bc-tl' : ''}">
        <h2>${icon('role')}${timeline ? 'Career timeline' : 'Staff history'}<span>${timeline && exp ? `${exp} · ` : ''}${verified} of ${c.roles.length} verified</span></h2>
        ${roles}
      </section>`;
  const vouchSec = `<section class="bc-sec">
        <h2>${icon('vouch')}Vouches<span>${rating ? `<b class="bc-h-rate">${rating.toFixed(1)}</b>${stars(Math.round(rating))}` : `${approved.length}`}</span></h2>
        ${vouchList}
      </section>`;
  const cover = look.cover.kind === 'none' ? '' : `<div class="bc-cover" style="${coverStyle(look, profile.coverUrl)}" aria-hidden="true"></div>`;

  return `<article class="bc${cover ? ' has-cover' : ''}" data-theme="${a.theme}" data-mode="${look.mode}" data-finish="${look.finish}" data-motion="${look.motion}" data-layout="${look.layout}" style="${themeStyle(a.theme, look)}" aria-label="${esc(c.displayName)}'s StaffCard">
    ${cover}
    <header class="bc-overview">
      <div class="bc-id">
        <span class="bc-ring${look.decoration ? ' has-deco' : ''}"><img class="bc-avatar" src="${esc(profile.avatarUrl)}" alt="" width="76" height="76">${look.decoration ? `<img class="bc-deco" src="${decorationUrl(look.decoration)}" alt="" aria-hidden="true">` : ''}</span>
        <div class="bc-who">
          <h1 class="bc-name">${esc(c.displayName || 'Your name')}${verified ? `<span class="bc-verified" title="Has verified roles">${icon('check', 'bc-tick')}</span>` : ''}</h1>
          <p class="bc-handle">@${esc(profile.handle || 'handle')}</p>
          <p class="bc-role">${esc(mainRole(c))}</p>
          <span class="pc-avail tone-${av.tone}"><i></i>${esc(av.label)}</span>
        </div>
        <button class="bc-share" type="button" data-share="${esc(url)}"${interactive ? '' : ' tabindex="-1"'}>${icon('share')}<span>Share profile</span></button>
      </div>
      <ul class="bc-stats">
        <li><b>${verified}</b><span>${verified === 1 ? 'Verified role' : 'Verified roles'}</span></li>
        <li><b>${approved.length}</b><span>${approved.length === 1 ? 'Vouch' : 'Vouches'}</span></li>
        <li>${rating ? `<b>${rating.toFixed(1)}</b><span>${stars(Math.round(rating))}</span>` : '<b>–</b><span>No rating yet</span>'}</li>
      </ul>
      ${showcaseHtml}
    </header>

    ${timeline
    ? `${historySec}
    <div class="bc-cols">${aboutSec}${vouchSec}</div>`
    : `${aboutSec}
    <div class="bc-cols">${historySec}${vouchSec}</div>`}
    ${links}
    <div class="bc-foot"><span>${esc(url.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</span><span>Roles and vouches checked by StaffCard</span></div>
    <span class="bc-edge" aria-hidden="true"></span><span class="bc-glare" aria-hidden="true"></span>${look.finish === 'holo' ? '<span class="bc-holo" aria-hidden="true"></span>' : ''}
  </article>`;
}

/* ---------------- card list items + "View all" pop-ups ---------------- */
const clampStars = (n) => Math.max(0, Math.min(5, Math.round(+n || 0)));
const starRow = (n) => `<span class="pc-stars" aria-label="${n} of 5 stars">${'★'.repeat(n)}<i>${'★'.repeat(5 - n)}</i></span>`;

/** Months between a role's start and its end (or today), counting both months. */
export function roleMonths(start, end, now = new Date()) {
  if (!isRoleDate(start)) return 0;
  const to = isRoleDate(end) ? end : now.toISOString().slice(0, 10);
  return Math.max(0, (+to.slice(0, 4) - +start.slice(0, 4)) * 12 + (+to.slice(5, 7) - +start.slice(5, 7)) + 1);
}
export function fmtDuration(m, { short = false } = {}) {
  if (!m) return '';
  const y = Math.floor(m / 12), mo = m % 12;
  if (short && y) return `${y}${mo >= 6 ? '.5' : ''} yr${y > 1 || mo >= 6 ? 's' : ''}`;
  return [y ? `${y} yr${y > 1 ? 's' : ''}` : '', mo ? `${mo} mo${mo > 1 ? 's' : ''}` : ''].filter(Boolean).join(' ');
}
export const SERVER_LOGO_FALLBACK = '/logo.png';
/** discord.gg/abc, discord.com/invite/abc or just abc → "abc" (or null). */
export function inviteCodeOf(raw) {
  const m = String(raw || '').trim().match(/^(?:https?:\/\/)?(?:www\.)?(?:discord(?:app)?\.(?:gg|com\/invite)\/)?([a-zA-Z0-9-]{2,40})\/?$/);
  return m ? m[1] : null;
}
/** The server's icon on Discord (from the role's invite), or ''. */
export const guildIconUrl = (r) => (r?.guildId && r?.guildIcon
  ? `https://cdn.discordapp.com/icons/${r.guildId}/${r.guildIcon}.${r.guildIcon.startsWith('a_') ? 'gif' : 'png'}?size=128` : '');
const serverLogoUrl = (r) => (r.logoUrl || (r.logo ? `/api/server-logo/${r.logo}` : '') || guildIconUrl(r));
/** The server's uploaded logo, or the StaffCard "S" when there isn't one. */
const monogram = (r) => {
  const url = serverLogoUrl(r);
  return `<span class="bc-mono${url ? '' : ' is-default'}" aria-hidden="true"><img class="bc-logo" src="${esc(url || SERVER_LOGO_FALLBACK)}" alt="" width="38" height="38" loading="lazy"></span>`;
};

function roleItem(r, state, { full = false, dated = false } = {}) {
  const st = VERIFY_STATES[state] || VERIFY_STATES.none;
  const current = !r.end && !!r.start;
  const when = [fmtMonth(r.start), r.end ? fmtMonth(r.end) : (r.start ? 'Present' : '')].filter(Boolean).join(' – ');
  const dur = fmtDuration(roleMonths(r.start, r.end));
  return `<li class="bc-item bc-role-item${state === 'verified' ? ' is-verified' : ''}${current ? ' is-current' : ''}" data-state="${esc(state || 'none')}" data-current="${current ? 1 : 0}">
      ${dated ? `<div class="bc-tl-when" aria-hidden="true"><b>${esc(fmtMonth(r.start) || '–')}</b><span>${current ? 'Present' : esc(r.end ? fmtMonth(r.end) : '')}</span></div>` : ''}${monogram(r)}
      <div class="bc-item-main">
        <b>${esc(r.role)}</b><span>${esc(r.server)}${r.members ? ` · ${fmtMembers(r.members)} members` : ''}</span>
        <small><span class="bc-when-txt">${esc(when)}</span>${dur ? `<i class="bc-dur">${dur}</i>` : ''}</small>
        ${r.summary ? `<p${full ? '' : ' class="bc-clip"'}>${esc(r.summary)}</p>` : ''}
      </div>
      <em class="bc-state ${st.cls}">${state === 'verified' ? icon('check', 'bc-tick') : ''}${st.label}</em>
    </li>`;
}

export const DEFAULT_AVATAR = '/img/default-avatar.png';

/** The voucher's picture, or the default one when we don't have it (broken links are swapped by wireAvatarFallback). */
const voucherAvatar = (v) => `<img class="bc-vav" src="${esc(v.avatar || DEFAULT_AVATAR)}" alt="" width="40" height="40" loading="lazy" referrerpolicy="no-referrer">`;

/** Any profile picture that fails to load (deleted or changed on Discord) shows the default picture instead. */
export function wireAvatarFallback(root = document) {
  const SEL = 'img.bc-vav, img.bc-avatar, img.avatar-fallback, img.bc-logo';
  const swap = (img) => {
    if (img.dataset.fallback) return;
    img.dataset.fallback = '1';
    if (img.classList.contains('bc-logo')) { img.closest('.bc-mono')?.classList.add('is-default'); img.src = SERVER_LOGO_FALLBACK; } else img.src = DEFAULT_AVATAR;
  };
  root.addEventListener('error', (e) => { if (e.target instanceof HTMLImageElement && e.target.matches(SEL)) swap(e.target); }, true);
  // Images that already failed before this script ran.
  root.querySelectorAll(SEL).forEach((img) => { if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) swap(img); });
}

function vouchItem(v, { interactive = true, full = false } = {}) {
  const n = clampStars(v.rating);
  const who = v.authorHandle && interactive
    ? `<a class="bc-vname" href="/u/${esc(v.authorHandle)}">${esc(v.author || 'Discord user')}</a>`
    : `<b class="bc-vname">${esc(v.author || 'Discord user')}</b>`;
  const sub = v.authorHandle ? `@${v.authorHandle}` : (v.username ? `@${v.username}` : '');
  const date = typeof v.date === 'string' && isRoleDate(v.date.slice(0, 7)) ? fmtMonth(v.date.slice(0, 7)) : '';
  return `<li class="bc-vouch${v.imported ? ' is-imported' : ''}" data-rating="${n}" data-imported="${v.imported ? 1 : 0}" data-date="${esc(v.date || '')}">
      <div class="bc-vhead">${voucherAvatar(v)}
        <div class="bc-vwho">${who}<small>${esc(sub)}${sub && date ? ' · ' : ''}${esc(date)}</small></div>
        <span class="bc-vrate">${starRow(n)}</span>
      </div>
      <p class="bc-vtext${full ? '' : ' bc-clip'}">${esc(v.text)}</p>
      ${v.imported ? '<em class="bc-tag" title="Imported from RYCP. Not counted in the rating.">Imported from RYCP</em>' : ''}
    </li>`;
}

/**
 * The two "View all" pop-ups on public profiles: every vouch (rating breakdown, filters, sorting)
 * and every server (experience summary, filters). Opened by the card's [data-open] buttons.
 */
export function renderDetails({ profile, appearance = {}, verification = {}, vouches = {} }) {
  const c = profile.content || emptyContent();
  const states = verification.roles || {};
  const all = Array.isArray(vouches.approved) ? vouches.approved : [];
  const counted = all.filter((v) => !v.imported), imported = all.filter((v) => v.imported);
  const ordered = [...counted, ...imported];
  const rating = counted.length ? counted.reduce((s, v) => s + (+v.rating || 0), 0) / counted.length : 0;
  const dist = [5, 4, 3, 2, 1].map((k) => ({ k, n: ordered.filter((v) => clampStars(v.rating) === k).length }));
  const maxN = Math.max(1, ...dist.map((d) => d.n));
  const close = '<button type="button" class="xd-close" data-close aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>';
  const chip = (f, label, on = false) => `<button type="button" class="xd-chip${on ? ' on' : ''}" data-filter="${f}" aria-pressed="${on}">${label}</button>`;

  const vouchDlg = ordered.length ? `<dialog class="xdlg" id="vouchesDlg" aria-labelledby="xdVTitle" style="${themeStyle(null, appearance)}">
  <header class="xd-head"><div><p class="xd-kicker">${esc(c.displayName)}</p><h2 id="xdVTitle">All vouches</h2></div>${close}</header>
  <div class="xd-body">
    <section class="xd-summary">
      <div class="xd-score"><b>${rating ? rating.toFixed(1) : '–'}</b>${starRow(Math.round(rating))}<span>${counted.length} approved${imported.length ? ` · ${imported.length} imported` : ''}</span></div>
      <ul class="xd-bars">${dist.map((d) => `<li><span>${d.k}★</span><i><s style="width:${(d.n / maxN * 100).toFixed(1)}%"></s></i><b>${d.n}</b></li>`).join('')}</ul>
    </section>
    <div class="xd-tools" data-list="xdVList">
      <div class="xd-chips">${chip('all', `All <span>${ordered.length}</span>`, true)}${chip('r5', '5★')}${chip('r4', '4★')}${chip('low', '3★ and below')}${imported.length ? chip('imported', 'Imported') : ''}</div>
      <label class="xd-sort"><span class="sr">Sort vouches</span><select data-sort><option value="new">Newest first</option><option value="high">Highest rated</option><option value="low">Lowest rated</option></select></label>
    </div>
    <ul class="xd-grid" id="xdVList">${ordered.map((v) => vouchItem(v, { full: true })).join('')}</ul>
    <p class="xd-none" hidden>No vouches match this filter.</p>
  </div>
</dialog>` : '';

  const months = c.roles.reduce((s, r) => s + roleMonths(r.start, r.end), 0);
  const verified = c.roles.filter((r) => states[r.id] === 'verified').length;
  const current = c.roles.filter((r) => r.start && !r.end).length;
  const rolesDlg = c.roles.length ? `<dialog class="xdlg" id="rolesDlg" aria-labelledby="xdRTitle" style="${themeStyle(null, appearance)}">
  <header class="xd-head"><div><p class="xd-kicker">${esc(c.displayName)}</p><h2 id="xdRTitle">Staff history</h2></div>${close}</header>
  <div class="xd-body">
    <ul class="xd-stats">
      <li><b>${c.roles.length}</b>${c.roles.length === 1 ? 'server' : 'servers'}</li>
      <li class="ok"><b>${verified}</b>verified</li>
      <li><b>${current}</b>current</li>
      <li><b>${months ? fmtDuration(months, { short: true }) : '–'}</b>total experience</li>
    </ul>
    <div class="xd-tools" data-list="xdRList"><div class="xd-chips">${chip('all', `All <span>${c.roles.length}</span>`, true)}${verified ? chip('verified', 'Verified') : ''}${current ? chip('current', 'Current') : ''}</div></div>
    <ul class="bc-list bc-timeline xd-roles" id="xdRList">${c.roles.map((r) => roleItem(r, states[r.id], { full: true })).join('')}</ul>
    <p class="xd-none" hidden>No roles match this filter.</p>
  </div>
</dialog>` : '';
  return vouchDlg + rolesDlg;
}

/** Opens / closes the pop-ups and runs their filters and sorting. */
export function wireDetails(root = document) {
  root.addEventListener('click', (e) => {
    const open = e.target.closest('[data-open]');
    if (open) {
      const d = document.getElementById(open.dataset.open);
      if (d) { d.showModal(); d.querySelector('.xd-body').scrollTop = 0; }
      return;
    }
    if (e.target.closest('[data-close]')) { e.target.closest('dialog')?.close(); return; }
    if (e.target.matches?.('dialog.xdlg')) { e.target.close(); return; } // click on the dimmed backdrop
    const chip = e.target.closest('.xd-chip');
    if (!chip) return;
    const tools = chip.closest('.xd-tools');
    tools.querySelectorAll('.xd-chip').forEach((b) => { b.classList.toggle('on', b === chip); b.setAttribute('aria-pressed', String(b === chip)); });
    const f = chip.dataset.filter, list = document.getElementById(tools.dataset.list);
    let shown = 0;
    list.querySelectorAll(':scope > li').forEach((li) => {
      const r = +li.dataset.rating;
      const ok = f === 'all' || (f === 'r5' && r === 5) || (f === 'r4' && r === 4) || (f === 'low' && r <= 3)
        || (f === 'imported' && li.dataset.imported === '1') || (f === 'verified' && li.dataset.state === 'verified')
        || (f === 'current' && li.dataset.current === '1');
      li.hidden = !ok;
      if (ok) shown++;
    });
    list.nextElementSibling.hidden = shown > 0;
  });
  root.addEventListener('change', (e) => {
    const sel = e.target.closest?.('[data-sort]');
    if (!sel) return;
    const list = document.getElementById(sel.closest('.xd-tools').dataset.list);
    const by = {
      new: (a, b) => (b.dataset.imported - a.dataset.imported) * -1 || (b.dataset.date || '').localeCompare(a.dataset.date || ''),
      high: (a, b) => b.dataset.rating - a.dataset.rating,
      low: (a, b) => a.dataset.rating - b.dataset.rating,
    }[sel.value];
    [...list.children].sort(by).forEach((li) => list.append(li));
  });
}

/** Wraps the badge with the theme's soft glow behind it. Used by the public page, editor and onboarding. */
export function renderBadgeBlock(opts) {
  const t = cardColors(opts.appearance);
  // Interactive cards (public profiles) get the 3D tilt + entrance; previews stay still while you edit.
  return `<div class="badge-wrap"${opts.interactive ? ' data-tilt' : ''} style="--glow:color-mix(in srgb, ${t.via} 55%, transparent)">${renderBadge(opts)}</div>`;
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  // Older or locked-down browsers: copy through a temporary text field.
  const ta = Object.assign(document.createElement('textarea'), { value: text, readOnly: true });
  ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
  document.body.append(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch {}
  ta.remove();
  return ok;
}

/** Small toast at the bottom of the screen. With `link`, shows the link in a selectable field. */
export function toast(message, { link, ms = 2600 } = {}) {
  document.querySelector('.sc-toast')?.remove();
  document.dispatchEvent(new CustomEvent('sc:sfx', { detail: 'success' }));
  const el = document.createElement('div');
  el.className = 'sc-toast';
  el.setAttribute('role', 'status');
  el.innerHTML = `<span>${esc(message)}</span>${link ? `<input readonly value="${esc(link)}" aria-label="Profile link">` : ''}`;
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add('show'));
  const input = el.querySelector('input');
  if (input) { input.focus(); input.select(); }
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); }, link ? 8000 : ms);
}

/** Share button behaviour: native share sheet on phones, otherwise copy the link, always with feedback. */
export function wireShare(root = document) {
  root.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-share]');
    if (!btn) return;
    const url = btn.dataset.share;
    const label = btn.querySelector('span');
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      try { await navigator.share({ title: document.title, url }); return; } catch (err) { if (err?.name === 'AbortError') return; }
    }
    if (await copyText(url)) {
      toast('Link copied to clipboard');
      if (label) { label.textContent = 'Copied'; btn.classList.add('done'); setTimeout(() => { label.textContent = 'Share profile'; btn.classList.remove('done'); }, 2000); }
    } else {
      toast('Copy this link:', { link: url });
    }
  });
}

/* ---------------- vouches ---------------- */
export const VOUCH = { min: 20, max: 500, perDay: 5 };

/** Validates a vouch someone writes about another member. Returns { vouch, error }. */
export function cleanVouch(input = {}) {
  const rating = Number(input.rating);
  const text = String(input.text ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { error: 'Pick a rating from 1 to 5 stars.' };
  if (text.length < VOUCH.min) return { error: `Write at least ${VOUCH.min} characters so it's useful to others.` };
  if (text.length > VOUCH.max) return { error: `Keep it under ${VOUCH.max} characters.` };
  return { vouch: { rating, text } };
}

/* ---------------- card motion (public profiles) ---------------- */
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * 3D tilt that follows the cursor, with eased (spring-like) motion, a glare and foil
 * that track the pointer, and a shadow that shifts with the tilt. Mouse/trackpad only.
 */
export function wireTilt(root = document) {
  if (reducedMotion() || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  root.querySelectorAll('.badge-wrap[data-tilt]').forEach((wrap) => {
    const card = wrap.querySelector('.bc');
    if (!card || card.dataset.motion === 'still') return;
    const MAX_X = 7, MAX_Y = 5; // degrees; tall cards tilt less vertically
    let tx = 0, ty = 0, x = 0, y = 0, gx = 50, gy = 30, tgx = 50, tgy = 30, raf = 0, over = false;
    const step = () => {
      x += (tx - x) * 0.12; y += (ty - y) * 0.12;
      gx += (tgx - gx) * 0.18; gy += (tgy - gy) * 0.18;
      card.style.setProperty('--ry', `${x.toFixed(2)}deg`);
      card.style.setProperty('--rx', `${y.toFixed(2)}deg`);
      card.style.setProperty('--sx', (-x * 2.2).toFixed(1));
      card.style.setProperty('--sy', (y * 2.2).toFixed(1));
      card.style.setProperty('--gx', `${gx.toFixed(1)}%`);
      card.style.setProperty('--gy', `${gy.toFixed(1)}%`);
      card.style.setProperty('--hover-ang', `${(Math.atan2(gy - 50, gx - 50) * 180 / Math.PI + 90).toFixed(1)}deg`);
      const moving = Math.abs(tx - x) > 0.004 || Math.abs(ty - y) > 0.004
        || Math.abs(tgx - gx) > 0.05 || Math.abs(tgy - gy) > 0.05;
      raf = moving ? requestAnimationFrame(step) : 0;
    };
    const kick = () => { if (!raf) raf = requestAnimationFrame(step); };
    wrap.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      // Measure the wrapper so rotating the card cannot move the tracking bounds.
      const r = wrap.getBoundingClientRect();
      const px = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      const py = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
      tx = (px - 0.5) * 2 * MAX_X; ty = (0.5 - py) * 2 * MAX_Y;
      tgx = px * 100; tgy = py * 100;
      if (!over) { over = true; wrap.classList.add('hovering'); }
      kick();
    });
    const reset = () => {
      over = false; tx = 0; ty = 0;
      // Fade the highlights in place while the card settles back to level.
      tgx = gx; tgy = gy;
      wrap.classList.remove('hovering');
      kick();
    };
    wrap.addEventListener('pointerleave', reset);
    wrap.addEventListener('pointercancel', reset);
  });
}

/** Counts the overview stats up from zero when the card first appears. */
export function animateStats(root = document) {
  if (reducedMotion()) return;
  root.querySelectorAll('.badge-wrap[data-tilt] .bc-stats b').forEach((el, i) => {
    const end = parseFloat(el.textContent);
    if (!end) return;
    const decimals = el.textContent.includes('.') ? 1 : 0;
    const start = performance.now() + 450 + i * 120, dur = 900;
    el.textContent = (0).toFixed(decimals);
    const tick = (t) => {
      const k = Math.min(1, Math.max(0, (t - start) / dur));
      el.textContent = (end * (1 - Math.pow(1 - k, 3))).toFixed(decimals);
      if (k < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/**
 * Public profiles: if the card is taller than the window on a laptop/desktop, scale it down
 * a little (never below MIN, so text stays comfortable) to help the whole card show on open. Phones keep normal scrolling.
 */
export function fitCard(root = document, { MIN = 0.88, gap = 16 } = {}) {
  const wrap = root.querySelector('.badge-wrap[data-tilt]');
  const card = wrap?.querySelector('.bc');
  if (!card) return () => {};
  const fit = () => {
    if (wrap.dataset.expanded || innerWidth < 640) { wrap.style.removeProperty('--fit'); wrap.style.marginBottom = ''; return; }
    const natural = card.offsetHeight;
    const top = wrap.getBoundingClientRect().top + scrollY;
    const room = innerHeight - top - gap;
    const k = Math.max(MIN, Math.min(1, room / natural));
    wrap.style.setProperty('--fit', k.toFixed(3));
    wrap.style.marginBottom = k < 1 ? `${(-natural * (1 - k)).toFixed(0)}px` : '';
  };
  fit();
  // First fit is instant (no visible shrink on load); later changes (resize, fonts) animate.
  requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.add('fit-ready')));
  addEventListener('resize', fit);
  if (document.fonts?.ready) document.fonts.ready.then(fit);
  return fit;
}

/** "Show all" for collapsed lists and "Read more" for clamped text on public cards. */
export function wireExpanders(root = document, onChange = () => {}) {
  root.addEventListener('click', (e) => {
    const more = e.target.closest('[data-more]');
    const clamp = e.target.closest('[data-clamp]');
    if (more) {
      more.previousElementSibling?.classList.add('open');
      more.remove();
    } else if (clamp && clamp.scrollHeight > clamp.clientHeight + 2) {
      clamp.removeAttribute('data-clamp');
    } else return;
    const wrap = root.querySelector('.badge-wrap[data-tilt]');
    if (wrap) wrap.dataset.expanded = '1'; // they asked for more: let the page scroll instead of shrinking
    onChange();
  });
}
