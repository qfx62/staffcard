# StaffCard

StaffCard is a verified staff CV for Discord. You get one link that proves your staff experience.

- **Live site:** https://staffcard.me (old address https://staffcard.pages.dev forwards there once `CANONICAL_HOST=staffcard.me` is set)
- **Design preview (static):** https://qfx62.github.io/staffcard/
- **Build plan:** [BUILD-PLAN.md](BUILD-PLAN.md)

## What's built

| Page | Path | Notes |
|---|---|---|
| Homepage | `/` | WebGL planet landing page |
| Sign in | `/signup/` | Discord sign-in, `identify` scope only |
| Onboarding | `/welcome/` | First-time setup in 5 steps (see below). It saves a **draft** and never publishes on its own. |
| Editor | `/edit/` | Live preview, card style, avatar upload, publish and unpublish, copy link |
| Public card | `/u/{handle}` | Shows published cards only. Includes link-preview tags for Discord. |

The 5 onboarding steps:
1. How you'll use StaffCard
2. Specialties
3. Your latest role and availability
4. Card style (gradient)
5. Display name and handle

## Hosting: Cloudflare Pages + D1

- Static pages are served from `public/`.
- The API and public profiles run as Pages Functions in `functions/`. Each one is a thin wrapper around the platform-neutral handlers in `server/`.
- Data lives in one **D1** (SQLite) table. Handle claims are atomic (`INSERT OR IGNORE`).
- Avatars are stored in the same table, each under 400 KB.
- Everything fits Cloudflare's free tier.

### First-time setup

1. Create a free Cloudflare account, then log in from this folder:
   ```powershell
   npx wrangler login
   ```

2. Create the database. Paste the `database_id` it prints into `wrangler.toml`, then create the table:
   ```powershell
   npx wrangler d1 create staffcard
   ```
   ```powershell
   npm run db:init
   ```

3. Create the Pages project and deploy:
   ```powershell
   npx wrangler pages project create staffcard --production-branch main
   ```
   ```powershell
   npm run deploy
   ```

4. Add the secrets. Each command prompts you for the value, so it never appears in a file:
   ```powershell
   npx wrangler pages secret put DISCORD_CLIENT_ID
   ```
   ```powershell
   npx wrangler pages secret put DISCORD_CLIENT_SECRET
   ```
   ```powershell
   npx wrangler pages secret put SESSION_SECRET
   ```

   Generate a `SESSION_SECRET` with:
   ```powershell
   $b = New-Object byte[] 48; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
   ```

5. In the Discord Developer Portal, open your app, go to **OAuth2 → Redirects**, and add:
   `https://staffcard.me/api/auth/callback` (keep the pages.dev one too)
   If you add a custom domain later, add a redirect for that domain too.

6. Optional variables: set these in the Cloudflare dashboard, then redeploy.

   | Variable | Value |
   |---|---|
   | `PUBLIC_ORIGIN` | Your site's address, for example `https://staffcard.gg` |
   | `PROFILE_URL_MODE` | `path` (the default) or `subdomain`. Set `subdomain` only after the subdomain checklist in BUILD-PLAN.md passes. |
   | `STAFFCARD_BASE_DOMAIN` | Required for subdomain mode, for example `staffcard.gg` |

After that, `npm run deploy` publishes changes. You can also connect the GitHub repo in the Cloudflare dashboard so every push deploys automatically.

### Run it locally

```powershell
npm install
```
```powershell
npx wrangler d1 execute staffcard --local --persist-to $env:TEMP\scw --file=schema.sql
```
```powershell
npx wrangler pages dev --persist-to $env:TEMP\scw
```

Local secrets go in `.dev.vars`, which git ignores. On Windows, keep `--persist-to` pointed at a short path like this one. A deep project folder makes the local database fail with `SQLITE_CANTOPEN`.

## Run the tests

```powershell
npm test
```

The tests run the real handlers against an in-memory store, and run the D1 store against real SQLite. They cover:
- sign-in
- claiming a handle, including handles that are taken or reserved
- onboarding
- card style
- editing, publishing and unpublishing
- the public page
- avatar uploads
- blocking cross-site requests
- making sure members can't mark their own roles as verified

## Layout

```
public/              static pages (homepage, signup, welcome, edit, 404, css, js, _redirects)
public/js/shared.mjs handle rules, profileUrl(), content cleaning, themes, card renderer (browser + server)
functions/           Cloudflare Pages routes, one thin file per route
server/              handlers (auth, account, avatar, profile-page), sessions, D1 store, Cloudflare adapter
schema.sql           D1 table
tests/               flow tests and D1 store tests
```
