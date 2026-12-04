// Who may use the StaffCard dashboard (/admin/), decided by roles in the StaffCard Discord server.
//
//   admin   everything: reports, featured spots, suspending cards, removing vouches, history
//   staff   vouches and server listings
//   verify  role verification (the Verification Team)
//
// The site asks Discord for the member's roles with the card bot's token (DISCORD_BOT_TOKEN) in the
// server STAFFCARD_GUILD_ID, and remembers the answer for 5 minutes. People listed in STAFF_DISCORD_IDS
// are always admins, so the owner can never lock themselves out.
import { env, store } from './server.mjs';

export const ROLE_IDS = {
  admin: '1576683753856835704',
  staff: '1576683940536787026',
  verify: '1576683822106411119',
};
const CACHE_MS = 5 * 60_000;
const NONE = Object.freeze({ admin: false, staff: false, verify: false, any: false });

const list = (k) => String(env(k)).split(/[\s,]+/).filter(Boolean);
const roleId = (name) => env(`ROLE_${name.toUpperCase()}_ID`, ROLE_IDS[name]);

/** The member's role IDs in the StaffCard server ([] when not a member or not configured). */
async function memberRoles(id) {
  if (typeof globalThis.__staffcardMemberRoles === 'function') return globalThis.__staffcardMemberRoles(id); // tests
  const token = env('DISCORD_BOT_TOKEN'), guild = env('STAFFCARD_GUILD_ID');
  if (!token || !/^\d{5,25}$/.test(guild)) return [];
  const s = store(), key = `permcache/${id}`;
  const cached = await s.get(key, { type: 'json' });
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.roles;
  try {
    const r = await fetch(`https://discord.com/api/v10/guilds/${guild}/members/${id}`, { headers: { authorization: `Bot ${token}` } });
    if (r.status === 404) { await s.setJSON(key, { roles: [], at: Date.now() }); return []; }
    if (!r.ok) return cached?.roles || [];
    const roles = ((await r.json()).roles || []).map(String);
    await s.setJSON(key, { roles, at: Date.now() });
    return roles;
  } catch {
    return cached?.roles || [];
  }
}

/** { admin, staff, verify, any } for a Discord ID. */
export async function perms(id) {
  if (!id) return NONE;
  if (list('STAFF_DISCORD_IDS').includes(id)) return { admin: true, staff: true, verify: true, any: true };
  const roles = await memberRoles(id);
  const admin = roles.includes(roleId('admin'));
  const staff = admin || roles.includes(roleId('staff'));
  const verify = admin || roles.includes(roleId('verify'));
  return { admin, staff, verify, any: admin || staff || verify };
}

/** Which permission a review queue item needs. */
export const needFor = (kind) => (kind === 'role' ? 'verify' : 'staff');
