# StaffCard Discord bot

Shows StaffCards in Discord, lets people vouch without leaving Discord, and runs StaffCard's review queue, notifications and hiring posts. Every message uses Components v2 in the website's style.

## What it does

| | Command / feature | Who |
|---|---|---|
| 🪪 | `/card [user] [handle]`: the full card, with a **Leave a vouch** button | everyone |
| 🔎 | `/check user`: private recruiter summary (verified roles, vouches, rating) | everyone |
| 🖱️ | Right-click a member → Apps → **View StaffCard** | everyone |
| ✍️ | `/vouch user` and the **vouch panel** (`/vouch-panel`): vouches go into StaffCard's review | everyone / admins |
| ✅ | **Review queue**: new roles and vouches are posted in your staff server and ping the reviewer role, with a **Review on dashboard** button. Decisions happen only on the website (`/admin/`); the Discord message then shows who approved or rejected it | StaffCard staff |
| 🔔 | **DMs** when a role is verified or rejected and when a vouch is approved (`/notifications off` to stop) | everyone |
| 📜 | **Activity log**: new cards, verified roles and vouches posted to a channel | admins pick the channel |
| 🎖️ | **Auto roles**: "card holder" and "verified staff" roles, kept in sync (`/sync-roles` to force it) | admins pick the roles |
| ✨ | `/claim-post`: the "Claim your StaffCard" message with a **Find my card** button | admins |
| ⚙️ | `/setup`: one private panel for every channel and role, plus buttons to post the panels | admins |
| 🏆 | **Weekly spotlight** every Monday 17:00 UTC (`/spotlight` posts it now) | admins pick the channel |
| 📋 | `/hiring`: a position with **Apply with StaffCard**; applications arrive as cards in a channel or your DMs | admins |
| ❔ | `/help` | everyone |

Buttons keep working after restarts. The bot keeps a small database in `data/` (settings, review posts, feed position).

## 1. Create the Discord application

1. Go to <https://discord.com/developers/applications>, open your StaffCard app (or make a new one), then the **Bot** tab.
2. **Reset Token** and keep it for step 2.
3. Under *Privileged Gateway Intents*, turn on **Server Members Intent** (needed for auto roles). The others stay off.
4. **Installation** tab → Guild Install scopes `bot` and `applications.commands`, permissions: *View Channels, Send Messages, Embed Links, Attach Files, Read Message History, Manage Roles*. Open the install link and add the bot to your servers.
5. Optional, under **General Information**: Terms of Service URL `https://staffcard.pages.dev/terms/`, Privacy Policy URL `https://staffcard.pages.dev/privacy/`.

## 2. Connect the bot to the website

Right-click **`setup-secrets.ps1`** → *Run with PowerShell*. It:

- makes a new random bot key and saves it on Cloudflare as `BOT_API_KEY` (you'll be asked to log in to Cloudflare the first time), and
- writes `.env` with your bot token, that key and your staff server ID.

Then redeploy the website once so it picks up the key: push anything to `main`, or Cloudflare dashboard → Pages → *staffcard* → Deployments → *Retry deployment*.

(Manual alternative: copy `.env.example` to `.env`, fill it in, and set the same key with `npx wrangler pages secret put BOT_API_KEY --project-name staffcard`. The key must be at least 32 characters.)

## 3. Run it

**On your PC (Windows):** double-click **`start.bat`**. The first start installs Python packages into `.venv`. It restarts the bot if it crashes; close the window to stop it. Needs Python 3.11+ from <https://python.org> (tick *Add to PATH*). The bot is only online while your PC is on.

**Always online (recommended):** any host that runs Docker or Python works.

- **Railway / Render / Fly.io:** create a new service from this folder (the `Dockerfile` is ready), add the variables from your `.env` in their dashboard, and attach a volume at `/data` so settings survive redeploys.
- **A VPS (Ubuntu):**
  ```bash
  sudo apt install -y docker.io
  docker build -t staffcard-bot .
  docker run -d --name staffcard-bot --restart unless-stopped --env-file .env -v staffcard-data:/data staffcard-bot
  ```
- **Plain Python anywhere:** `pip install -r requirements.txt` then `python bot.py` (use systemd or pm2 to keep it running).

## 4. Set up a server

In each server, run **`/setup`** (needs *Manage Server*):

- **Channels**: activity log, weekly spotlight, applications. In your own staff server (`STAFF_GUILD_ID`) there's also **Review queue** and **Reviewer ping** (the role to ping for new items; make it mentionable, or give the bot *Mention @everyone, @here, and All Roles*).
- **Roles**: card holder and verified staff. The bot's role must be **above** these roles in Server Settings → Roles.
- **Post a panel**: vouch panel and "Claim your card" in the current channel.

Reviewers sign in at `/admin/` on the website with Discord. Only accounts on the staff list (`STAFF_DISCORD_IDS` on Cloudflare) can open it.

## Images

The banners are in `assets/` (1200 × 400 PNG): `claim.png`, `spotlight.png`, `hiring.png`. Replace any of them with your own at the same size and file name, then restart the bot.

## Tests

```bash
pip install -r requirements.txt
python tests/test_views.py
```

Builds every message the bot can send and checks it against Discord's Components v2 limits, without connecting to Discord.
