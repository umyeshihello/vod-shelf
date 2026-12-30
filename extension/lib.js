// Pure helpers. No browser APIs, so these run under node for unit tests.

export const QUALITIES = [
  "chunked", "2160p60", "1440p60", "1440p30", "1080p60", "1080p30", "936p60", "900p60",
  "720p60", "720p30", "480p30", "360p30", "160p30", "audio_only",
];

export const qualityLabel = (q) =>
  q === "chunked" ? "Source" : q === "audio_only" ? "Audio only" : q.replace(/p30$/, "p");

const RESERVED = new Set([
  "directory", "videos", "settings", "downloads", "search", "subscriptions", "inventory", "wallet",
  "drops", "prime", "turbo", "jobs", "p", "moderator", "popout", "friends", "messages", "store", "team", "login", "signup",
]);

/** Works out what a pasted link or typed channel name refers to. */
export function parseTarget(input) {
  const s = String(input ?? "").trim();
  let m;
  if ((m = /twitch\.tv\/(?:videos|\w+\/v(?:ideo)?)\/(\d+)/i.exec(s))) return { vod: m[1] };
  if ((m = /^v?(\d{8,11})$/i.exec(s))) return { vod: m[1] };
  if ((m = /twitchtracker\.com\/(\w+)\/streams\/(\d+)/i.exec(s))) return { channel: m[1].toLowerCase(), stream: m[2] };
  if ((m = /streamscharts\.com\/channels\/(\w+)(?:\/streams\/(\d+))?/i.exec(s)))
    return { channel: m[1].toLowerCase(), ...(m[2] && { stream: m[2] }) };
  if ((m = /sullygnome\.com\/channel\/(\w+)(?:\/(?:\w+\/)?stream\/(\d+))?/i.exec(s)))
    return { channel: m[1].toLowerCase(), ...(m[2] && { stream: m[2] }) };
  if ((m = /(?:twitch\.tv|twitchtracker\.com)\/(\w+)/i.exec(s)))
    return RESERVED.has(m[1].toLowerCase()) ? null : { channel: m[1].toLowerCase() };
  if ((m = /^@?(\w{2,25})$/.exec(s))) return { channel: m[1].toLowerCase() };
  return null;
}

/** Pulls the CDN host and stream identity out of a VOD preview URL. */
export function parsePreview(...urls) {
  for (const url of urls) {
    const m = /(?:\/\/(\w+)\.cloudfront\.net|cf_vods\/(\w+))\/([0-9a-f]{20}_(\w+)_(\d+)_(\d{10}))\//.exec(url || "");
    if (m) return { host: m[1] || m[2], path: m[3], streamId: m[5], start: +m[6] };
  }
  return null;
}

/** Twitch lists the original audio of muted parts as "-unmuted", but only serves the "-muted" files. */
export const fixMuted = (text) => text.replace(/-unmuted\.(ts|mp4)/g, "-muted.$1");

const attr = (line, name) => new RegExp(`[:,]${name}=(?:"([^"]*)"|([^,]*))`).exec(line)?.slice(1).find((v) => v != null);

export function parseMaster(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("#EXT-X-STREAM-INF")) continue;
    const url = lines.slice(i + 1).find((l) => l && !l.startsWith("#"));
    if (!url) continue;
    const q = url.split("/").at(-2);
    const name = attr(lines[i], "STABLE-VARIANT-ID") || q;
    out.push({
      id: q,
      url,
      codecs: attr(lines[i], "CODECS"),
      label: q === "chunked" && /^\d/.test(name) ? `${qualityLabel(name)} (source)` : qualityLabel(q),
    });
  }
  return out;
}

export function parsePlaylist(text, url) {
  const segments = [];
  let init = null, dur = 0, t = 0;
  for (const line of fixMuted(text).split(/\r?\n/)) {
    if (line.startsWith("#EXTINF:")) dur = parseFloat(line.slice(8));
    else if (line.startsWith("#EXT-X-MAP")) init = new URL(attr(line, "URI"), url).href;
    else if (line && !line.startsWith("#")) {
      segments.push({ url: new URL(line, url).href, start: t, dur, init });
      t += dur;
    }
  }
  return { segments, total: t, ended: text.includes("#EXT-X-ENDLIST") };
}

export function selectSegments(segments, from, to) {
  return segments.filter((s) => s.start + s.dur > from && s.start < to);
}

export function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return [s / 3600, (s / 60) % 60, s % 60].map((n) => String(Math.floor(n)).padStart(2, "0")).join(":");
}

export function parseTime(str) {
  const s = String(str).trim();
  if (/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(s)) return s.split(":").reduce((a, b) => a * 60 + parseFloat(b), 0);
  const m = /^(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?$/i.exec(s);
  return m && s ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : NaN;
}

export const fmtBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

export const safeName = (s) =>
  s.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 120).replace(/^[. ]+|[. ]+$/g, "") || "twitch-vod";

/** Joins tracker history with the channel's published VODs, newest first. */
export function mergeStreams(tracked, vods, live) {
  const rows = tracked.map((t) => ({ ...t }));
  for (const v of vods) {
    const row = rows.find((r) => (v.streamId ? r.streamId === v.streamId : Math.abs(r.start - v.start) < 300));
    if (row) Object.assign(row, { vod: v, title: v.title || row.title, start: v.start, endOnly: false, duration: v.duration });
    else rows.push({ streamId: v.streamId, start: v.start, duration: v.duration, title: v.title, vod: v });
  }
  if (live) {
    let row = rows.find((r) => r.streamId === live.streamId || (live.vodId && r.vod?.id === live.vodId));
    if (!row) rows.push((row = { streamId: live.streamId, start: live.start, title: live.title }));
    Object.assign(row, { live: true, streamId: live.streamId, title: live.title || row.title });
  }
  return rows.sort((a, b) => b.start - a.start);
}
