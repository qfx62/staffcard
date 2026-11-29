# StaffCard build plan

**StaffCard** replaces **RYCP**. It's a verified staff CV for Discord: one link that proves your experience.
The visual reference is the live test homepage at https://staffcard-test.netlify.app/.

## Scope we keep

- **Staff directory:** public profiles you can search and filter.
- **Service listings:** staff offer services, and each listing links to its owner's portfolio.
- **Hiring board:** servers post roles, staff apply, recruiters review.
- **Reputation:** approved vouches, a rating built only from approved reviews, and role verification.
- **Moderation:** staff review for vouches, roles, reports and listings.
- **Discord integration:** sign-in, the vouch panel, embeds and the marketplace.

> The details of the directory, listings, hiring board and moderation were agreed outside this document. Merge them in here so this stays the single source of truth.

---

## 1. Match the current design

The product pages extend the homepage. They're not a new design.

- **Keep:**
  - the homepage
  - the "Your Staff History, Finally Proven" headline
  - the glossy purple S mark
- **Design tokens.** Lift them from `index.html` `:root` into one shared stylesheet:
  - near-black surfaces (`--bg #05040f`, `--bg-2 #0a0718`)
  - glass panels (`--glass`, `--glass-2`)
  - soft borders (`--line`, `--line-strong`)
  - white text (`--ink #f5f3ff`)
  - muted lavender text (`--muted #a7a2c8`, `--muted-2 #736d99`)
  - violet accents (`--accent #a78bfa`, `--accent-2 #6d3df5`)
  - green for "Verified" (`--ok #5ee0a6`)
- **Components to reuse:**
  - buttons: `.btn-primary` (violet gradient), `.btn-outline`, `.btn-ghost`
  - surfaces: `.card`, `.dashboard`
  - small parts: `.pc-pill` (status pill), `.role` row, `.stat`, `.eyebrow`, the section header
- **Planet scene:** keep the WebGL planet on the homepage only. Product pages use the static near-black background with the soft violet radial glow, so they stay fast.
- **Nova example card:** this is the starting point for real portfolios. Keep its order:
  1. **Identity and availability:** avatar, display name, `@handle`, profile type, availability status, Verified pill.
  2. **Staff history:** role rows with server, role, dates and member count.
  3. **Role verification:** each role shows Verified, In review or Unverified.
  4. **Approved vouches:** the rating, the count, the vouch activity chart, then the vouch list.
- **"Create your card"** goes to `/signup`, which starts the real Discord sign-in flow (section 4, step 1). Every "Create your card" button on the homepage points there.
- **Example avatars:** the homepage card uses generated DiceBear avatars, which are CC0: `lorelei` for people and `shapes` for server icons. Real profiles use the member's own upload, falling back to their Discord avatar.

## 2. Every profile gets its own subdomain

### URLs

| What | URL |
|---|---|
| Public portfolio (canonical) | `https://{handle}.staffcard.{domain}/` |
| Main site, dashboard, directory, hiring board | `https://staffcard.{domain}/...` |
| Local development and Netlify deploy previews | `{origin}/u/{handle}` |

- **The base domain is configuration, not code.** Set it with an env var: `STAFFCARD_BASE_DOMAIN` and `PROFILE_URL_MODE=subdomain|path`.
- **Keep the path form `/u/{handle}` working everywhere, permanently.** In production it 301-redirects to the subdomain.
- Shared links switch to subdomains only after the production routing checklist below passes.

### One URL builder

All profile links come from a single function. Nothing else builds profile URLs.

```ts
profileUrl(handle: string, opts?: { mode?: 'subdomain' | 'path'; origin?: string }): string
```

Everything that links to a profile uses it:
- the Share / copy link button
- directory cards
- service listings
- hiring board applications
- Discord embeds and the bot
- sitemaps
- the `canonical` and `og:url` tags

### Handles

- A handle is unique, **case-insensitive** and **DNS-safe**:
  - pattern `^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])?$`, so 3–32 characters
  - no leading or trailing hyphen, and no `--`
- Store it as entered for display, plus a lowercase `handle_key` with a unique index.
- The handle is **separate** from the display name and the Discord username. Changing either one never changes the URL.
- **Reserved handles.** Seed this list, kept in config, and expand it before launch: `www, api, admin, support, app, dashboard, mail, help, status, docs, blog, cdn, static, assets, auth, login, signup, staff, team, about, legal, privacy, terms, security, directory, jobs, hire, hiring, discord, bot, staffcard, rycp`.
- **Handle changes:** rate-limit them, for example one per 30 days. The old handle redirects for a grace period, then it's released.

### Publishing rules

- Public URLs serve only **published** profiles.
- Drafts, unpublished, suspended and deleted profiles return a 404 page in the StaffCard style, never a partial profile.
- The editor preview uses an authenticated preview route, not the public URL.

### Production routing checklist

Wildcard subdomains stay off until every item passes:
- [ ] Wildcard DNS `*.staffcard.{domain}` points to the host.
- [ ] A wildcard TLS certificate is issued and renews automatically. On Cloudflare, wildcard subdomains need the domain on Cloudflare DNS and a Worker route for `*.staffcard.{domain}`. Confirm before enabling.
- [ ] Hostname routing maps `{handle}.staffcard.{domain}` to the profile renderer, for example an edge function reading the `Host` header.
- [ ] Reserved handles and unknown or unpublished hosts return a 404, not the homepage.
- [ ] Cookies for the dashboard and auth are scoped to the main domain only, never to `*.staffcard.{domain}`, so user-controlled subdomains can't read sessions.
- [ ] Cache headers and purge-on-publish work per host.
- [ ] `/u/{handle}` 301-redirects to the subdomain, and canonical tags point at the subdomain.

## 3. Profile customization

### At launch

- One polished layout, the Nova card hierarchy, for everyone.
- **Editable fields:**
  - avatar
  - bio
  - specialties
  - role history
  - availability
  - links

### Content and appearance are stored separately

| Table / object | Holds | Who writes it |
|---|---|---|
| `profile_content` | bio, specialties, role history entries, availability, links, avatar | the member |
| `profile_appearance` | `layout_version`, theme preset, accent colour, cover image, section visibility and order | the member (launch: defaults only) |
| `verification` / `vouches` | role verification states, approved vouches, rating | StaffCard only |

- The renderer reads content and appearance independently. New appearance options are added as fields with defaults, so the editor and URLs never need to change.
- Verification badges, vouch counts and the rating always come from StaffCard's own records. Members can't edit or override them through content or appearance.

### Later

Add these without changing URLs or the editor:
- cover images
- theme presets
- accent colours, restricted to a palette that keeps contrast
- optional sections
- section reordering

## 4. Build order

**Step 1: profiles end to end.**
Discord sign-in → claim handle → edit with live preview → publish → copy link.
- Done when a new member can go from the homepage button to a published `/u/{handle}` link in one session.

**Step 2: directory and service listings.**
- Each listing attaches its owner's portfolio automatically, using `profileUrl()`.
- The directory supports search and filters by specialty, availability and verified roles.

**Step 3: hiring board.**
- Includes applications and the recruiter dashboard.
- Applying attaches the applicant's StaffCard automatically.

**Step 4: Discord marketplace.**
- Connect it to the same profiles and listings. Discord is a view onto StaffCard data, not a second copy.
- Embeds and the vouch panel use `profileUrl()`.

## 5. RYCP migration (before launch)

- **Map accounts.** For each RYCP user:
  - match the account by Discord ID
  - create the StaffCard account and seed the handle from the RYCP username
  - resolve conflicts with the reserved list or with case-insensitive duplicates by hand
- **Preserve history, with the original dates:**
  - approved vouches
  - imported (legacy) vouches, kept separate so they don't count towards the rating, same as RYCP
  - role verification states (Verified, In review, Unverified, Rejected)
  - reports and moderation records
- **Redirect old URLs:** `rycp.pro/{username}` gets a 301 to the new canonical profile URL. Keep rycp.pro pointing at the redirect map.
- **The bot:** update it to the new API base and `profileUrl()`. Existing Components v2 cards keep working.
- **Dry run first:** migrate into staging, then compare counts per user (vouches, roles, rating) against RYCP before cutting over.

## Open decisions

- The base domain and DNS provider, which decide whether wildcard subdomains work on Netlify.
- The rate limit and grace period for handle changes.
- Whether imported legacy vouches show on StaffCard profiles at launch or later.
