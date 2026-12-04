# StaffCard Support: the ticket bot

People pick a topic in the ticket panel, a private channel opens, the bot asks the questions one by one,
then posts one summary (with their StaffCard) and pings the right team. Staff claim, set priority, move,
and close. Closing saves an HTML transcript, locks the channel and moves it to the closed category.
Only admins can delete. Everything is logged, also into another server (your staff Discord).

## 1. Make the bot (once)

1. https://discord.com/developers/applications → **New Application** → name it "StaffCard Support".
2. **Bot** tab → turn on **Message Content Intent** and **Server Members Intent** → **Reset Token** and copy it.
3. **OAuth2 → URL Generator**: scopes `bot` + `applications.commands`, permissions:
   Manage Channels, Manage Roles, Manage Messages, View Channels, Send Messages, Embed Links, Attach Files,
   Read Message History, Mention Everyone (to ping team roles), View Audit Log. Open the link and add it to
   **your main server and your staff server** (the staff server only needs View Channels, Send Messages, Attach Files).

## 2. Start it

1. Right-click `setup.ps1` → **Run with PowerShell**. Paste the token. It finds the StaffCard key from the card bot by itself
   (that's what lets tickets show StaffCard profiles and links).
2. Double-click `start.bat`. It installs everything the first time and restarts the bot if it ever stops.

## 3. Set it up in Discord (admins)

| Command | What it does |
|---|---|
| `/ticket-setup roles staff:@Support admin:@Admin` | Who handles tickets / who can delete them |
| `/ticket-setup type type:Support category:#Support ping:@Support` | Category (and team ping) per ticket type. Do this for each type you want |
| `/ticket-setup closed category:#Closed Tickets` | Where closed tickets go |
| `/ticket-setup logs channel_id:123…` | Log channel. Paste the ID of a channel in your **staff Discord** |
| `/ticket-setup timers …` | Question timeout, reminder, auto-close, auto-delete, cooldown |
| `/ticket-setup show` | See everything |
| `/ticket panel channel:#support` | Post the panel |

Types without a category don't show in the panel. After changing types, post the panel again.

## Staff commands

`/ticket add|remove @user` · `/ticket rename` · `/ticket close [reason]` · `/ticket delete` (admins) ·
`/ticket ban|unban @user` · `/ticket stats [@member] [days]` · `/ticket card @user` (their StaffCard).

The summary message has **Claim**, **Edit answers**, **Close**, a **priority** menu and a **move to another type** menu.

## Ticket types and questions

Edit `ticket-types.json` (types, emojis, questions, and what kind of answer each question needs:
text, number, link, invite, attachment, user or handle). Then run `/ticket-setup reload`.
A `handle` question is answered automatically when the person has a published StaffCard.

## What happens automatically

- Bad answers get a hint (e.g. "Paste a Discord invite"). `skip` or the **Skip** button works on optional questions.
- Questions, hints and text answers are cleaned up when the summary is posted; files stay so staff can see them.
- No answer to a question in 30 min → the ticket closes.
- Staff replied and the user is silent 24 h → reminder ping; 48 h → the ticket closes.
- Closed tickets are deleted after 7 days (the transcript stays in the log channel).
- After closing, the user gets the transcript by DM and can rate it 1–5 ⭐ with a comment.
- One open ticket per type per person, a 5-minute cooldown after closing, and ticket bans.

## Tests

`python tests/test_tickets.py` and `python tests/test_flow.py` (no Discord connection needed).
