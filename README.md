# StaffCard

StaffCard is a verified staff CV for Discord. You get one link that proves your staff experience.

- **Design preview (static):** https://qfx62.github.io/staffcard/
- **Build plan:** [BUILD-PLAN.md](BUILD-PLAN.md)

## What's built

| Page | Path | Notes |
|---|---|---|
| Homepage | `/` | WebGL planet landing page |
| Sign in | `/signup/` | Discord sign-in, `identify` scope only |
| Onboarding | `/welcome/` | First-time setup in 4 steps (see below). It saves a **draft** and never publishes on its own. |
| Editor | `/edit/` | Live preview, avatar upload, publish and unpublish, copy link |
| Public card | `/u/{handle}` | Shows published cards only. Includes link-preview tags for Discord. |

The 4 onboarding steps:
1. How you'll use StaffCard
2. Specialties
3. Your latest role and availability
4. Display name and handle

## Run the tests

```powershell
npm install
npm test
```

The tests run the real backend code against an in-memory store. They cover:
- sign-in
- claiming a handle, including handles that are taken or reserved
- onboarding
- editing, publishing and unpublishing
- the public page
- avatar uploads
- blocking cross-site requests
- making sure members can't mark their own roles as verified

## Going live (full product)

The backend uses **Netlify Functions** and **Netlify Blobs**. GitHub Pages can't run it, so it only serves the design preview. On Pages, the signup button opens the onboarding in preview mode, and nothing is saved.

1. In Netlify, create a site from this repo. `netlify.toml` already sets the publish folder and the build command.
2. In the Discord Developer Portal, open your app, go to **OAuth2**, and add this redirect:
   `https://YOUR-SITE/api/auth/callback`
3. In Netlify, go to **Site configuration → Environment variables** and add:

   | Variable | Value |
   |---|---|
   | `DISCORD_CLIENT_ID` | Your Discord app's client ID |
   | `DISCORD_CLIENT_SECRET` | Your Discord app's client secret. Keep it in Netlify only, never in this repo. |
   | `SESSION_SECRET` | A random string of 32 characters or more |
   | `PUBLIC_ORIGIN` | Optional. Your site's address, for example `https://staffcard.gg` |
   | `PROFILE_URL_MODE` | `path` (the default) or `subdomain`. Set `subdomain` only after the subdomain checklist in BUILD-PLAN.md passes. |
   | `STAFFCARD_BASE_DOMAIN` | Required for subdomain mode, for example `staffcard.gg` |

   To generate a `SESSION_SECRET` in PowerShell:
   ```powershell
   [Convert]::ToBase64String((1..48 | ForEach-Object { Get-Random -Maximum 256 }))
   ```

4. Deploy. Every deploy uses Netlify credits on the free plan, so push changes in batches.

## Layout

```
public/              static pages (homepage, signup, welcome, edit, 404, css, js)
public/js/shared.mjs handle rules, profileUrl(), content cleaning, card renderer (browser + server)
netlify/functions/   auth, account (me/handle/onboarding/profile), avatar, profile-page
netlify/lib/         sessions, storage, responses
tests/               end-to-end flow tests
```
