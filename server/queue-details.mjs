// Everything a reviewer needs next to a queue item, for the team dashboard and the bot's review posts.
//   role:  the member (avatar, names, account age, their other roles and vouches) and the server (logo, members)
//   vouch: the card owner's avatar and card link (the author's details are already on the item)
import { guildIconUrl } from '../public/js/shared.mjs';
import { avatarUrl, loadAccount, siteConfig, urlFor } from './server.mjs';

const DAY = 864e5;
/** Discord IDs carry the account's creation time (ms since 2015). */
export const discordAgeDays = (id) => (/^\d{15,25}$/.test(String(id || ''))
  ? Math.floor((Date.now() - (Number(BigInt(id) >> 22n) + 1420070400000)) / DAY) : null);

export async function withDetails(items, req) {
  const { origin } = siteConfig(req);
  const cache = new Map();
  const account = (id) => {
    if (!id) return Promise.resolve(null);
    if (!cache.has(id)) cache.set(id, loadAccount(id).catch(() => null));
    return cache.get(id);
  };
  const abs = (u) => (u && !/^https?:/.test(u) ? origin + u : u || null);
  const person = (acc, id) => {
    if (!acc) return { id, name: null, username: null, avatar: abs('/img/default-avatar.png'), handle: null, url: null, published: false };
    const u = acc.user, states = acc.verification?.roles || {}, roles = acc.content.roles || [];
    return {
      id,
      name: acc.content.displayName || u.globalName || u.discordUsername || null,
      username: u.discordUsername || null,
      avatar: abs(avatarUrl(u, acc.content, origin)),
      handle: u.handle || null,
      url: u.handle && u.status === 'published' ? urlFor(u.handle, req) : null,
      published: u.status === 'published',
      suspended: !!u.suspended,
      joinedAt: u.createdAt || null,
      discordAgeDays: discordAgeDays(id),
      headline: acc.content.headline || '',
      verifiedRoles: roles.filter((r) => states[r.id] === 'verified').length,
      totalRoles: roles.length,
      vouches: (acc.vouches?.approved || []).filter((v) => !v.imported).length,
    };
  };

  return Promise.all(items.map(async (it) => {
    if (it.kind === 'role') {
      const acc = await account(it.ownerId);
      const states = acc?.verification?.roles || {};
      const current = (acc?.content.roles || []).find((r) => r.id === it.roleId) || {};
      const g = { guildId: current.guildId || it.guildId, guildIcon: current.guildIcon || it.guildIcon };
      const invite = current.invite || it.invite || null;
      const guildName = current.guildName || it.guildName || null;
      const norm = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      return {
        ...it,
        owner: person(acc, it.ownerId),
        // the server's icon from Discord, or the logo they uploaded
        logoUrl: guildIconUrl(g) || (current.logo ? `${origin}/api/server-logo/${current.logo}` : null),
        invite, inviteUrl: invite ? `https://discord.gg/${invite}` : null,
        guildId: g.guildId || null, guildName,
        // the name they typed doesn't match the server behind the invite
        nameMismatch: !!(guildName && it.server && !norm(guildName).includes(norm(it.server)) && !norm(it.server).includes(norm(guildName))),
        // without an invite (roles added before invites were required): search the biggest public server list
        lookupUrl: invite ? null : `https://disboard.org/search?keyword=${encodeURIComponent(it.server || '')}`,
        otherRoles: (acc?.content.roles || []).filter((r) => r.id !== it.roleId)
          .map((r) => ({ role: r.role, server: r.server, start: r.start, end: r.end, state: states[r.id] || 'none' })),
      };
    }
    const target = await account(it.targetId);
    return { ...it, target: person(target, it.targetId) };
  }));
}
