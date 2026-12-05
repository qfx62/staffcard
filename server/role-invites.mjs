// Server invites on staff roles. Every new or changed role needs an invite to its server, so the team can
// join and check it. The server's real name, icon and member count come from Discord, never from the browser.
//
//   GET /api/server-invite?invite=discord.gg/abc   (signed in) live preview for the editor: { guild }
//   invites/{code}                                  Discord's answer: a server for 6 hours, "no such invite" for 10 minutes
import { fetchInvite, inviteCode } from './explore.mjs';
import { roleSig } from './review.mjs';
import { fail, json, sessionUser, store } from './server.mjs';

const TTL = 6 * 3600e3, MISS_TTL = 10 * 60e3;

/**
 * The server behind an invite: { guildId, name, icon, members }, null when the invite doesn't exist,
 * or undefined when Discord couldn't be asked right now (try again later; nothing is cached).
 */
export async function guildFromInvite(code) {
  if (!code) return null;
  const s = store(), key = `invites/${code}`;
  const cached = await s.get(key, { type: 'json' });
  if (cached && Date.now() - cached.at < (cached.guild ? TTL : MISS_TTL)) return cached.guild;
  const r = await fetchInvite(code);
  if (r.status === 'error') return cached?.guild || undefined;
  const d = r.data;
  const guild = d?.guild?.id ? {
    guildId: String(d.guild.id), name: String(d.guild.name || '').slice(0, 100), icon: d.guild.icon || null,
    members: Number.isFinite(+d.approximate_member_count) ? +d.approximate_member_count : null,
  } : null;
  await s.setJSON(key, { at: Date.now(), guild });
  return guild;
}

export const guildIcon = (g) => (g?.guildId && g?.icon
  ? `https://cdn.discordapp.com/icons/${g.guildId}/${g.icon}.${String(g.icon).startsWith('a_') ? 'gif' : 'png'}?size=128` : null);

/**
 * Fills each role's server details from its invite and checks that new or changed roles have a working one.
 * Changes `content.roles` in place. Returns error messages (empty when everything is fine).
 */
export async function settleRoleInvites(prev, content) {
  const before = new Map((prev?.roles || []).map((r) => [r.id, r]));
  const errors = [];
  for (const [i, r] of content.roles.entries()) {
    const old = before.get(r.id);
    const needsInvite = !old || roleSig(old) !== roleSig(r);
    const name = r.server || 'the server';
    // Never keep server details sent by the browser.
    r.guildId = null; r.guildName = null; r.guildIcon = null;
    if (!r.invite) {
      if (needsInvite) errors.push(`Role ${i + 1}: add an invite link to ${name} so our team can check it.`);
      continue;
    }
    const same = old?.invite === r.invite && old?.guildId;
    const g = await guildFromInvite(r.invite);
    if (g) {
      Object.assign(r, { guildId: g.guildId, guildName: g.name, guildIcon: g.icon });
      if (g.members) r.members = g.members;
    } else if (same) {
      // The invite stopped working after it was checked (or Discord didn't answer): keep what we knew.
      Object.assign(r, { guildId: old.guildId, guildName: old.guildName, guildIcon: old.guildIcon });
    } else if (g === undefined) {
      errors.push(`Role ${i + 1}: we couldn't reach Discord to check the invite to ${name}. Try saving again in a minute.`);
    } else {
      errors.push(`Role ${i + 1}: the invite to ${name} doesn't work. Paste an invite that doesn't expire.`);
    }
  }
  return errors;
}

export default async (req) => {
  if (req.method !== 'GET') return fail(405, 'Method not allowed.');
  if (!sessionUser(req)) return fail(401, 'Sign in first.');
  const code = inviteCode(new URL(req.url).searchParams.get('invite'));
  if (!code) return fail(422, 'That doesn\'t look like a Discord invite. Paste a link like discord.gg/yourserver.');
  const g = await guildFromInvite(code);
  if (g === undefined) return fail(503, 'Couldn\'t reach Discord to check this invite. Try again in a minute.');
  if (!g) return fail(404, 'That invite doesn\'t work. It may have expired: create one that never expires.');
  return json({ code, guild: { id: g.guildId, name: g.name, members: g.members, iconUrl: guildIcon(g) } });
};
