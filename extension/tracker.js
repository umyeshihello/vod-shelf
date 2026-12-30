// Reads stream history from TwitchTracker pages. Used on pages we fetch and on ones the user opens.

const MAX_AGE = 60 * 86400; // Twitch keeps nothing longer than this
const epoch = (iso) => Math.floor(Date.parse(iso) / 1000);
const key = (login) => `tracked:${login}`;

/** Rows are { streamId, start, exact, endOnly, duration, title }. With endOnly, `start` is really when the stream ended.
 *  List pages only give the minute; stream pages give the second. */
export function parseTracker(html, url) {
  const [, login, streamId] = /^https:\/\/twitchtracker\.com\/(\w+)\/streams(?:\/(\d+))?/.exec(url) || [];
  if (!login) return null;
  const rows = [];
  const m = streamId && /stream on (?:<[^>]*>)?(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)/.exec(html);
  if (m) rows.push({ streamId, start: epoch(`${m[1]}T${m[2]}Z`), exact: true });
  if (!streamId) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    for (const a of doc.querySelectorAll('a[href*="/streams/"]')) {
      const id = /\/streams\/(\d+)/.exec(a.getAttribute("href"))?.[1];
      const start = epoch(a.querySelector("time[datetime]")?.getAttribute("datetime"));
      if (!id || !start) continue;
      const hours = parseFloat(/([\d.]+)\s*h/.exec(a.querySelector(".duration")?.textContent)?.[1]);
      rows.push({ streamId: id, start, exact: false, duration: hours * 3600 || null, title: a.querySelector(".what b")?.textContent.trim() || "" });
    }
  }
  return { login: login.toLowerCase(), rows, full: !streamId && rows.length > 0 };
}

/** { at, rows }, where `at` is when a full history page was last read. */
export async function loadTracked(login) {
  return (await browser.storage.local.get(key(login)))[key(login)] || { rows: [] };
}
export const loadRows = async (login) => (await loadTracked(login)).rows;

/** Adds rows to what's stored for a channel and returns the lot. Exact start times are never overwritten. */
export async function saveRows({ login, rows, full }) {
  const stored = await loadTracked(login);
  const byId = new Map(stored.rows.map((r) => [r.streamId, r]));
  for (const r of rows) {
    const old = byId.get(r.streamId) || {};
    const next = { ...old, ...r, endOnly: !!r.endOnly };
    if ((old.exact && !r.exact) || (r.endOnly && old.start && !old.endOnly))
      Object.assign(next, { start: old.start, exact: old.exact, endOnly: false });
    byId.set(r.streamId, next);
  }
  const all = [...byId.values()].filter((r) => r.start > Date.now() / 1000 - MAX_AGE);
  await browser.storage.local.set({ [key(login)]: { at: full ? Date.now() : stored.at, rows: all } });
  return all;
}

export function onRowsSaved(fn) {
  browser.storage.onChanged.addListener((changes) => {
    for (const [k, c] of Object.entries(changes))
      if (k.startsWith("tracked:") && c.newValue && JSON.stringify(c.newValue.rows) !== JSON.stringify(c.oldValue?.rows)) fn(k.slice(8));
  });
}
