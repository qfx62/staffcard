// Public portfolio: GET /u/:handle
// Serves published profiles only. Drafts, unknown and reserved handles get the 404 page.
import { AVAILABILITY, cardColors, esc, handleKey, handleFormatProblem, renderBadgeBlock, renderDetails } from '../public/js/shared.mjs';
import { coverUrl } from './cover.mjs';
import { SECURITY_HEADERS, avatarUrl, loadAccount, ownerOfHandle, siteConfig, urlFor } from './server.mjs';
import { withAuthors } from './vouch-authors.mjs';
import { countLikes } from './like.mjs';
import { REPORT_REASONS } from './report.mjs';

// JSON-LD inside <script>: escape '<' so text from a card can never close the tag.
const ldJson = (o) => JSON.stringify(o).replace(/</g, '\\u003c');

// base: set when the page is served on a card subdomain (name.staffcard.me). Every relative link, script, picture and
// API call then goes to the main site, which is the only place with assets and the login cookie.
const shell = ({ title, description, canonical, image, body, status = 200, noindex = false, sky = null, ld = null, base = null }) =>
  new Response(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
${base ? `<base href="${esc(base)}/">` : ''}
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="#05040f">
${noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${esc(canonical)}">`}
<meta property="og:type" content="profile">
<meta property="og:site_name" content="StaffCard">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
${canonical ? `<meta property="og:url" content="${esc(canonical)}">` : ''}
${image ? `<meta property="og:image" content="${esc(image)}"><meta name="twitter:card" content="summary">` : ''}
${ld ? `<script type="application/ld+json">${ldJson(ld)}</script>` : ''}
<link rel="icon" type="image/png" href="/favicon.png">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/css/app.css?v=25">
${sky ? `<script type="importmap">{"imports":{"three":"/vendor/three@0.143.0/build/three.module.js","three/examples/jsm/":"/vendor/three@0.143.0/examples/jsm/"}}</script>` : ''}
</head>
<body class="app${sky ? ' has-sky' : ''}">
${sky ? `<canvas class="sky" aria-hidden="true" data-from="${esc(sky.from)}" data-via="${esc(sky.via)}" data-to="${esc(sky.to)}"></canvas><div class="sky-veil" aria-hidden="true"></div>` : ''}
<nav class="nav">
  <a class="brand" href="/"><img class="brand-mark" src="/logo.png" alt="" width="30" height="30"><b>Staff<span>Card</span></b></a>
  <div class="nav-right"><a class="btn btn-ghost btn-sm" href="/explore/">Explore</a><a class="btn btn-ghost btn-sm" href="/signup">Create your card</a></div>
</nav>
<main class="profile-main">${body}</main>
<footer class="app-foot">Roles and vouches marked verified are checked by StaffCard's team. <a href="/">What is StaffCard?</a></footer>
<script type="module" src="/js/profile.mjs?v=20"></script>
</body>
</html>`, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': status === 200 ? 'no-cache' : 'no-store',
      ...SECURITY_HEADERS,
      ...(base ? { 'content-security-policy': `frame-ancestors 'none'; base-uri ${base}; object-src 'none'` } : {}),
    },
  });

// "Leave a vouch" panel + form. State (signed in, own card, already vouched) is filled in by the page script.
const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2.8 2.8 5.8 6.3.9-4.6 4.4 1.1 6.3L12 17.3l-5.6 2.9 1.1-6.3L2.9 9.5l6.3-.9z"/></svg>';
const RATING_WORDS = ['', 'Poor', 'Below average', 'Good', 'Great', 'Outstanding'];
const vouchSection = (h, name, avatar) => `
<section class="vouch-cta" id="vouchCta" data-handle="${esc(h)}">
  <div><b>Worked with ${esc(name)}?</b><span id="vouchMsg">Leave a vouch. StaffCard reviews every vouch before it counts.</span></div>
  <a class="btn btn-primary" id="vouchBtn" href="/api/auth/login?next=${encodeURIComponent('/u/' + h)}">Leave a vouch</a>
</section>
<dialog class="vdlg vx" id="vouchDlg" aria-labelledby="vdTitle">
  <form id="vouchForm" novalidate>
    <header class="vx-head">
      <img class="vx-av" src="${esc(avatar)}" alt="" width="46" height="46" referrerpolicy="no-referrer">
      <div><h2 id="vdTitle">Vouch for ${esc(name)}</h2><p>@${esc(h)}</p></div>
      <button type="button" class="vx-x" id="vdClose" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
    </header>
    <div class="vx-body" id="vxBody">
      <fieldset class="vx-stars" id="vxStars">
        <legend>How was it working with them?</legend>
        <div class="vx-rate">
          <div class="vx-row">${[1, 2, 3, 4, 5].map((n) => `<input type="radio" name="rating" id="r${n}" value="${n}"><label for="r${n}" data-n="${n}" title="${RATING_WORDS[n]}">${STAR}<span class="sr">${n} star${n > 1 ? 's' : ''}, ${RATING_WORDS[n]}</span></label>`).join('')}</div>
          <output class="vx-score" id="vxScore" aria-live="polite"><b></b><span>Tap a star</span></output>
        </div>
      </fieldset>
      <label class="vx-field" for="vxText"><span>Your vouch</span><small>What did you work on together, and how was it?</small></label>
      <div class="vx-text">
        <textarea id="vxText" name="text" maxlength="500" rows="5" placeholder="Handled our reports for 6 months, always fair and quick to respond…"></textarea>
        <small class="vx-count" id="vdCount">0/500</small>
      </div>
      <p class="vx-err" id="vdErr" role="alert" hidden></p>
    </div>
    <div class="vx-done" id="vxDone" hidden>
      <span class="vx-check"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span>
      <b>Vouch sent</b>
      <p>The StaffCard team checks every vouch. It shows on ${esc(name)}'s card once it's approved, and you'll get a notification.</p>
    </div>
    <footer class="vx-foot">
      <span class="vx-note"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 5 6v5c0 4.4 3 8.3 7 9.5 4-1.2 7-5.1 7-9.5V6z"/></svg>Reviewed before it appears</span>
      <button type="button" class="btn btn-ghost vx-cancel" id="vdCancel">Cancel</button>
      <button type="submit" class="btn vx-send" id="vdSend">Send vouch</button>
    </footer>
  </form>
</dialog>`;

// Like button: the count is rendered here; the page script fills in whether the visitor liked it.
const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.3-9.2C1.5 8.1 3.6 4.5 7.2 4.5c2 0 3.6 1.1 4.8 2.8 1.2-1.7 2.8-2.8 4.8-2.8 3.6 0 5.7 3.6 4.5 6.8-1.8 4.6-9.3 9.2-9.3 9.2z"/></svg>';
const likeBar = (h, count) => `
<div class="like-bar" id="likeBar" data-handle="${esc(h)}">
  <a class="like-btn" id="likeBtn" role="button" data-sfx="off" href="/api/auth/login?next=${encodeURIComponent('/u/' + h)}" aria-pressed="false" aria-label="Like this card (${count} ${count === 1 ? 'like' : 'likes'})">
    <span class="like-heart">${HEART}</span><span class="like-label">Like</span><b class="like-count" id="likeCount">${count}</b>
  </a>
</div>`;

const notFound = (base = null) => shell({
  base,
  title: 'Card not found · StaffCard',
  description: 'This StaffCard does not exist or is not published.',
  noindex: true, status: 404,
  body: `<section class="nf">
    <div class="nf-orbit" aria-hidden="true"><span class="nf-ring"></span><span class="nf-ring r2"></span><span class="nf-moon"></span>
      <b class="nf-code">4<i class="nf-zero"><img src="/logo.png" alt="" width="64" height="64"></i>4</b></div>
    <h1>No card here</h1>
    <p>This StaffCard doesn't exist, isn't published yet, or was taken down.</p>
    <div class="nf-links">
      <a class="btn btn-primary btn-sm" href="/explore/">Explore staff</a>
      <a class="btn btn-ghost btn-sm" href="/signup">Create your own card</a>
      <a class="btn btn-ghost btn-sm" href="/">Home</a>
    </div>
  </section>`,
});

const FLAG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4m0 0h11l-2 4 2 4H5"/></svg>';
const reportSection = (h, name, reasons) => `
<div class="report-link"><a id="reportBtn" href="/api/auth/login?next=${encodeURIComponent('/u/' + h)}">${FLAG}Report this card</a></div>
<dialog class="vdlg" id="reportDlg" aria-labelledby="rpTitle">
  <form id="reportForm" novalidate data-handle="${esc(h)}">
    <h2 id="rpTitle">Report ${esc(name)}</h2>
    <p class="vd-sub">Only StaffCard admins see reports. ${esc(name)} won't know who reported them.</p>
    <fieldset class="rp-reasons"><legend>What's wrong?</legend>
      ${Object.entries(reasons).map(([k, v]) => `<label><input type="radio" name="reason" value="${k}">${esc(v)}</label>`).join('')}
    </fieldset>
    <label class="field"><span>Details <small id="rpCount">0/1000</small></span>
      <textarea class="textarea" name="text" maxlength="1000" placeholder="What did you notice? Links or names help us check it."></textarea></label>
    <p class="alert" id="rpErr" hidden></p>
    <div class="vd-actions"><button type="button" class="btn btn-ghost" id="rpCancel">Cancel</button><button type="submit" class="btn rp-send" id="rpSend">Send report</button></div>
  </form>
</dialog>`;

export default async (req, context) => {
  const raw = context.params.handle || '';
  const h = handleKey(raw);
  const cfg = siteConfig(req), { origin } = cfg;
  // The subdomain worker asks for /u/<handle> with this header and serves the answer on <handle>.staffcard.me.
  const viaSubdomain = cfg.mode === 'subdomain' && req.headers.get('x-staffcard-card') === h;
  const base = viaSubdomain ? origin : null;
  if (handleFormatProblem(h)) return notFound(base);
  if (raw !== h) return new Response(null, { status: 301, headers: { location: `/u/${h}` } });

  const id = await ownerOfHandle(h);
  if (!id) return notFound(base);
  const acc = await loadAccount(id);
  if (!acc || acc.user.status !== 'published' || acc.user.suspended || acc.user.handle !== h) return notFound(base);
  // Subdomain mode: staffcard.me/u/nova → nova.staffcard.me (old links and shares keep working).
  if (cfg.mode === 'subdomain' && !viaSubdomain) {
    return new Response(null, { status: 301, headers: { location: urlFor(h, req), 'cache-control': 'public, max-age=300' } });
  }

  const c = acc.content;
  const verified = c.roles.filter((r) => acc.verification.roles?.[r.id] === 'verified').length;
  const description = [
    c.headline || 'Discord staff member',
    `${verified} verified role${verified === 1 ? '' : 's'}`,
    `${acc.vouches.approved?.length || 0} approved vouches`,
    (AVAILABILITY[c.availability] || AVAILABILITY.open).label,
  ].join(' · ');
  const image = avatarUrl(acc.user, c, origin);

  // Voucher names, handles and pictures for the card and the "All vouches" pop-up.
  const vouches = { ...acc.vouches, approved: await withAuthors(acc.vouches?.approved, origin, 200) };
  const card = { profile: { handle: h, avatarUrl: image, content: c, url: urlFor(h, req), coverUrl: coverUrl(id, acc.appearance) }, appearance: acc.appearance, verification: acc.verification, vouches };

  const t = cardColors(acc.appearance);
  const url = urlFor(h, req), img = image.startsWith('http') ? image : `${origin}${image}`;
  const likes = await countLikes(id);
  const ld = {
    '@context': 'https://schema.org', '@type': 'ProfilePage', url, name: `${c.displayName} (@${h}) · StaffCard`,
    ...(acc.user.updatedAt ? { dateModified: acc.user.updatedAt } : {}),
    isPartOf: { '@type': 'WebSite', name: 'StaffCard', url: `${origin}/` },
    mainEntity: {
      '@type': 'Person', name: c.displayName, alternateName: `@${h}`, identifier: h, url, image: img, description,
      ...(c.headline ? { jobTitle: c.headline } : {}),
      interactionStatistic: { '@type': 'InteractionCounter', interactionType: 'https://schema.org/LikeAction', userInteractionCount: likes },
    },
  };
  return shell({
    base,
    ld,
    sky: { from: t.from, via: t.via, to: t.to },
    title: `${c.displayName} (@${h}) · StaffCard`,
    description,
    canonical: url,
    image: img,
    body: renderBadgeBlock({ ...card, interactive: true }) + likeBar(h, likes) + renderDetails(card) + vouchSection(h, c.displayName, img) + reportSection(h, c.displayName, REPORT_REASONS),
  });
};
