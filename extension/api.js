import { loadRows, loadTracked, parseTracker, saveRows } from "./tracker.js";
import { QUALITIES, parseMaster, parsePreview, qualityLabel, fixMuted } from "./lib.js";

const CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko"; // Twitch's own public web client
// Starting point only. Hosts seen in VOD previews are remembered, so the list keeps itself current.
const ACTIVE_HOSTS = [
  "d2vi6trrdongqn", "d2nvs31859zcd8", "d3vd9lfkzbru3h", "dgeft87wbj63p", "d1m7jfoe9zdc1j", "d3fi1amfgojobc", "d3stzm2eumvgb4",
];
const KNOWN_HOSTS = [
  ...ACTIVE_HOSTS, "ds0h3roq6wcgc", "d2aba1wr3818hz", "d3c27h4odz752x", "ddacn6pr5v0tl", "d3aqoihi2n8ty8",
];

const get = (url, opts = {}) => fetch(url, { credentials: "omit", signal: AbortSignal.timeout(20000), ...opts });

async function gql(query, variables) {
  const token = await browser.runtime.sendMessage({ cmd: "token" }).catch(() => null);
  const call = async (auth) => {
    const res = await get("https://gql.twitch.tv/gql", {
      method: "POST",
      headers: { "Client-ID": CLIENT_ID, ...(auth && { Authorization: `OAuth ${auth}` }) },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new Error(`Twitch API returned ${res.status}`);
    const json = await res.json();
    if (!json.data) throw new Error(json.errors?.[0]?.message || "Twitch API error");
    return json.data;
  };
  // An expired login shouldn't stop public VODs from working.
  return token ? call(token).catch(() => call(null)) : call(null);
}

const epoch = (iso) => Math.floor(Date.parse(iso) / 1000);

async function getHosts(preferred = []) {
  const { hosts = [] } = await browser.storage.local.get("hosts");
  return [...new Set([...preferred, ...hosts, ...KNOWN_HOSTS])];
}

async function rememberHosts(found) {
  const { hosts = [] } = await browser.storage.local.get("hosts");
  const next = [...new Set([...found, ...hosts])].slice(0, 20);
  if (next.join() !== hosts.join()) await browser.storage.local.set({ hosts: next });
}

function toVod(node) {
  const p = parsePreview(node.animatedPreviewURL, node.previewThumbnailURL);
  return {
    id: node.id,
    title: node.title,
    start: p?.start ?? epoch(node.createdAt),
    duration: node.lengthSeconds,
    streamId: p?.streamId,
    host: p?.host,
    thumb: p ? node.previewThumbnailURL : null,
    subOnly: !!node.self?.isRestricted,
  };
}

const VOD_FIELDS = `id title createdAt lengthSeconds animatedPreviewURL
  previewThumbnailURL(width: 320, height: 180) self { isRestricted }`;

export async function getChannel(login) {
  const { user } = await gql(
    `query($login: String!) { user(login: $login) {
      displayName
      lastBroadcast { id startedAt title }
      stream { id title createdAt restrictionType archiveVideo { id } }
      videos(first: 100, type: ARCHIVE, sort: TIME) { edges { node { ${VOD_FIELDS} } } }
    } }`,
    { login },
  );
  if (!user) return { name: login, missing: true, vods: [], live: null };
  const vods = (user.videos?.edges || []).map((e) => toVod(e.node));
  await rememberHosts([...new Set(vods.map((v) => v.host).filter(Boolean))]);
  const s = user.stream;
  // Remember a live stream's exact start, so it can still be found if its VOD never appears.
  if (s && !s.restrictionType) await saveRows({ login, rows: [{ streamId: s.id, start: epoch(s.createdAt), exact: true, title: s.title }] });
  // Once offline, Twitch still names the last stream even if the channel saves no VODs.
  // Its "startedAt" is then really about when the stream ended.
  const b = user.lastBroadcast;
  if (!s && b?.id && b.startedAt && !vods.some((v) => v.streamId === b.id))
    await saveRows({ login, rows: [{ streamId: b.id, start: epoch(b.startedAt), endOnly: true, title: b.title }] });
  return {
    name: user.displayName,
    vods,
    live: s && {
      streamId: s.id, title: s.title, start: epoch(s.createdAt),
      vodId: s.archiveVideo?.id, subOnly: !!s.restrictionType,
    },
  };
}

export async function getVod(id) {
  const { video } = await gql(
    `query($id: ID!) { video(id: $id) { ${VOD_FIELDS} owner { login displayName } } }`, { id });
  if (!video) throw new Error("That VOD isn't on Twitch any more. Search the channel name to look for it by stream instead.");
  return { ...toVod(video), channel: video.owner?.login, channelName: video.owner?.displayName };
}

const trackerUrl = (login, streamId) => `https://twitchtracker.com/${login}/streams${streamId ? `/${streamId}` : ""}`;

/** TwitchTracker sometimes asks visitors to prove they're human. Only the user can do that. */
export class TrackerBlocked extends Error {
  constructor(url) { super("TwitchTracker needs to check you're human before it shares stream history."); this.url = url; }
}

async function readTracker(login, streamId) {
  const url = trackerUrl(login, streamId);
  // Cookies are included so that passing the check once in a tab also counts here.
  const res = await get(url, { credentials: "include" });
  if (res.status === 403 || res.status === 429 || res.status === 503) throw new TrackerBlocked(url);
  if (res.ok) await saveRows(parseTracker(await res.text(), url));
}

/** Updates the stored stream history. Resolves with an error if it's out of date and couldn't be refreshed. */
export async function refreshTracked(login) {
  const error = await readTracker(login).then(() => null, (e) => e);
  const { at = 0 } = await loadTracked(login);
  return Date.now() - at < 3600e3 ? null : error; // a page the user opened recently is good enough
}

/** Qualities for a VOD on the channel page. Twitch decides access, using the viewer's own login. */
export async function resolvePublished(vodId) {
  const { videoPlaybackAccessToken: t } = await gql(
    `query($id: ID!) { videoPlaybackAccessToken(id: $id,
      params: { platform: "web", playerBackend: "mediaplayer", playerType: "site" }) { value signature } }`,
    { id: vodId },
  );
  if (!t) throw new Error("Twitch didn't allow access to this VOD.");
  const q = new URLSearchParams({
    nauth: t.value, nauthsig: t.signature, allow_source: "true", allow_audio_only: "true",
    platform: "web", player: "twitchweb", supported_codecs: "av1,h265,h264", playlist_include_framerate: "true",
  });
  const res = await get(`https://usher.ttvnw.net/vod/v2/${vodId}.m3u8?${q}`);
  if (res.status === 403)
    throw new Error("This VOD is subscriber-only. Log in to Twitch in this browser with a subscribed account, then try again.");
  if (!res.ok) throw new Error(`Twitch returned ${res.status} for this VOD.`);
  const variants = parseMaster(await res.text());
  if (!variants.length) throw new Error("Twitch returned no playable qualities.");
  return variants;
}

async function sha1(text) {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function playlistUrl(host, login, streamId, start) {
  const name = `${login}_${streamId}_${start}`;
  return `https://${host}.cloudfront.net/${(await sha1(name)).slice(0, 20)}_${name}/chunked/index-dvr.m3u8`;
}

const exists = (url) => get(url, { method: "HEAD" }).then((r) => r.ok, () => false);

/** Returns the first URL that exists, checking a limited number at once. */
async function firstExisting(urls, onProgress) {
  let next = 0, found = null;
  await Promise.all(Array.from({ length: 24 }, async () => {
    while (!found && next < urls.length) {
      const url = urls[next++];
      if (await exists(url)) found ??= url;
      onProgress?.(next / urls.length);
    }
  }));
  return found;
}

const MAX_LENGTH = 24 * 3600;

/** Finds a stream when only its end is known, by trying every second backwards from there. */
async function searchBack({ login, streamId, end, hosts, alive, onStatus }) {
  let hit = null, slowest = 0, failures = 0;
  const progress = new Map(hosts.map((h) => [h, 0]));
  const timer = setInterval(() => {
    slowest = Math.min(...progress.values());
    onStatus(`Twitch doesn't say when this stream started, so searching back from when it ended. Checked ${Math.floor(slowest / 3600)}h ${Math.floor(slowest / 60) % 60}m so far…`);
  }, 500);
  const check = async (url) => {
    for (let attempt = 0; attempt < 4 && alive() && !hit; attempt++) {
      const status = await get(url, { method: "HEAD", cache: "no-store" }).then((r) => r.status, () => 0);
      if (status === 200) return true;
      if (status === 403 || status === 404) return false;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt)); // busy or offline, so ease off
    }
    if (alive() && !hit) failures++;
    return false;
  };
  try {
    await Promise.all(hosts.map(async (host) => {
      let back = -30;
      await Promise.all(Array.from({ length: 40 }, async () => {
        while (!hit && alive() && back < MAX_LENGTH && failures < 200) {
          const t = end - back++;
          const url = await playlistUrl(host, login, streamId, t);
          if (await check(url)) hit = { url, start: t };
          progress.set(host, Math.max(0, back));
        }
      }));
    }));
  } finally { clearInterval(timer); }
  if (!hit && failures) throw new Error("Lost connection to Twitch's servers during the search. Try again.");
  return hit;
}

/** Finds a stream's files directly, for streams with no VOD on the channel page. */
export async function resolveUnlisted({ login, streamId, start, exact, endOnly, hosts: preferred }, onStatus = () => {}, alive = () => true) {
  let blocked = null;
  if (!exact) {
    onStatus("Getting the exact start time…");
    await readTracker(login, streamId).catch((e) => { blocked = e; });
    const row = (await loadRows(login)).find((r) => r.streamId === streamId);
    if (row) ({ start, exact, endOnly } = row);
  }
  if (!start) throw blocked instanceof TrackerBlocked ? blocked : new Error("Couldn't find when this stream started, so it can't be located.");
  const hosts = await getHosts(preferred);
  const urls = async (times, from, to) => (await Promise.all(times.map(async (t) => {
    return Promise.all(hosts.slice(from, to).map((h) => playlistUrl(h, login, streamId, t)));
  }))).flat();
  onStatus("Looking on Twitch's servers…");
  let hit = null;
  if (endOnly) {
    const { hosts: seen = [] } = await browser.storage.local.get("hosts");
    const found = await searchBack({ login, streamId, end: start, hosts: [...new Set([...ACTIVE_HOSTS, ...seen])], alive, onStatus });
    if (!alive()) return [];
    if (found) {
      hit = found.url;
      await saveRows({ login, rows: [{ streamId, start: found.start, exact: true }] }); // instant next time
    }
  } else hit = await firstExisting(await urls([start]));
  if (!hit && !endOnly) {
    // Without an exact time we only know the minute, so try each second around it, likeliest first.
    const near = [];
    if (!exact) for (let i = 1; i < 60; i++) near.push(start + i);
    for (let i = 1; i <= 75; i++) near.push(...[start + i, start - i].filter((t) => !near.includes(t)));
    const list = [...(await urls(near, 0, 3)), ...(await urls(near, 3))];
    hit = await firstExisting(list, (p) => onStatus(`Checking possible start times… ${Math.min(100, Math.round(p * 100))}%`));
  }
  if (!hit) throw new Error("This stream isn't on Twitch's servers. It has expired or been fully deleted.");
  await rememberHosts([new URL(hit).hostname.split(".")[0]]);
  onStatus("Checking qualities…");
  const all = await Promise.all(QUALITIES.map(async (id) => {
    const url = hit.replace("/chunked/", `/${id}/`);
    return (id === "chunked" || (await exists(url))) && { id, url, label: qualityLabel(id) };
  }));
  return all.filter(Boolean);
}

export async function fetchPlaylist(url) {
  const res = await get(url);
  if (!res.ok) throw new Error(`Couldn't load the video playlist (${res.status}).`);
  return fixMuted(await res.text());
}
