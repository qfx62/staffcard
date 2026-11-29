// Who wrote each vouch: display name, StaffCard handle, Discord username and profile picture.
// Vouches store the author's Discord ID (newer ones) or StaffCard handle (older/imported ones);
// the current name and avatar are looked up when the card is shown, so they stay up to date.
import { avatarUrl, ownerOfHandle, store } from './server.mjs';

const DISCORD_CDN = /^https:\/\/cdn\.discordapp\.com\/(avatars|embed\/avatars|guilds)\/[\w/.-]+(\?size=\d+)?$/;

/** A Discord CDN avatar URL from the bot, or null. Anything else is dropped. */
export const cleanAvatarUrl = (u) => (typeof u === 'string' && u.length < 300 && DISCORD_CDN.test(u) ? u : null);

/**
 * Adds { avatar, authorHandle, username } to each vouch (newest first, at most `limit`).
 * avatar is null when nothing is known; the page then shows the author's initial.
 */
export async function withAuthors(list, origin = '', limit = 60) {
  const s = store();
  const cache = new Map();
  const author = async (id) => {
    if (!cache.has(id)) {
      cache.set(id, (async () => {
        const [user, content] = await Promise.all([s.get(`users/${id}`, { type: 'json' }), s.get(`content/${id}`, { type: 'json' })]);
        if (!user) return null;
        const img = avatarUrl(user, content, origin);
        return {
          avatar: img.startsWith('http') ? img : origin + img,
          handle: user.status === 'published' ? user.handle : null,
          username: user.discordUsername || null,
          name: content?.displayName || user.globalName || user.discordUsername || null,
        };
      })());
    }
    return cache.get(id);
  };

  const shown = (Array.isArray(list) ? list : []).slice(0, limit);
  return Promise.all(shown.map(async (v) => {
    let id = /^\d{5,25}$/.test(String(v.authorId || '')) ? String(v.authorId) : null;
    if (!id && v.authorHandle) id = await ownerOfHandle(v.authorHandle).catch(() => null);
    const a = id ? await author(id) : null;
    return {
      ...v,
      author: v.author || a?.name || 'Discord user',
      authorHandle: a?.handle ?? v.authorHandle ?? null,
      username: a?.username || v.authorUsername || null,
      avatar: a?.avatar || cleanAvatarUrl(v.authorAvatar) || null,
    };
  }));
}
