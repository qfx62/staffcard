// Event feed: a timeline of what happens on StaffCard, read by the Discord bot
// (DMs, activity log, auto roles, spotlight). Keys sort by time: events/<13-digit ms>-<random>.
import { randomToken, store } from './server.mjs';

export async function emit(type, data = {}) {
  try {
    const key = `events/${String(Date.now()).padStart(13, '0')}-${randomToken(4).replace(/[^a-zA-Z0-9]/g, '')}`;
    await store().setJSON(key, { type, at: new Date().toISOString(), ...data });
  } catch (err) {
    console.error('event emit failed', type, err); // never block the action that caused it
  }
}
