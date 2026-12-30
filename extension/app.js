import * as api from "./api.js";
import { loadRows } from "./tracker.js";
import { fixMuted, fmtBytes, fmtTime, mergeStreams, parsePlaylist, parseTarget, parseTime } from "./lib.js";

const $ = (id) => document.getElementById(id);
const video = $("video");
let channel = null;   // { login, name, rows, hosts }
let current = null;   // { title, live, variants, variant, total }
let hls = null;
let ticket = 0;       // bumped on every navigation so slow replies can't overwrite a newer screen

let retry = null;     // { login, run } while waiting for the user to open TwitchTracker

function showBlocked(url, login, run) {
  $("blocked").hidden = !url;
  $("openTracker").onclick = () => browser.runtime.sendMessage({ cmd: "openTracker", url }); // the pop-up on Twitch can't open tabs itself
  retry = url ? { login, run } : null;
}

function status(text, isError = false) {
  $("status").textContent = text || "";
  $("status").hidden = !text;
  $("status").classList.toggle("error", isError);
}

function stop() {
  hls?.destroy();
  hls = null;
  current = null;
  video.removeAttribute("src");
  video.load();
}

function screen(name) {
  $("list").hidden = name !== "list";
  $("player").hidden = name !== "player";
  $("manual").hidden = name === "player";
  $("note").hidden = true;
  $("stop").hidden = true;
  showBlocked(null);
  if (name !== "player") stop();
}

/** Runs one navigation: ignores its result if the user has since gone elsewhere. */
async function go(fn) {
  const mine = ++ticket;
  const alive = () => mine === ticket;
  try { await fn(alive); } catch (e) {
    if (!alive()) return;
    $("stop").hidden = true;
    status(e.message || String(e), true);
    if (e.url) showBlocked(e.url, channel.login, () => go(fn));
  }
}

// ---------- stream list ----------

async function loadChannel(login) {
  const [info, trackerError] = await Promise.all([
    api.getChannel(login),
    api.refreshTracked(login),
  ]);
  return {
    login,
    name: info.name,
    live: info.live,
    hosts: [...new Set(info.vods.map((v) => v.host).filter(Boolean))],
    rows: mergeStreams(await loadRows(login), info.vods, info.live),
    blockedUrl: trackerError?.url,
    note: trackerError ? `${trackerError.url ? trackerError.message : "Couldn't reach TwitchTracker."} Until then, some streams missing from the channel page won't be listed.`
      : info.missing ? "This channel isn't on Twitch right now. It may be banned or renamed." : "",
  };
}

/** Loads thumbnails as they scroll into view, without leaving copies in Firefox's disk cache. */
const thumbs = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue;
    thumbs.unobserve(target);
    fetch(target.dataset.src, { credentials: "omit", cache: "no-store" }).then(async (r) => {
      if (!r.ok) return;
      target.onload = target.onerror = () => URL.revokeObjectURL(target.src);
      target.src = URL.createObjectURL(await r.blob());
    }, () => {});
  }
});

function showList() {
  thumbs.disconnect();
  screen("list");
  status(channel.rows.length ? "" : "No streams found in the last 60 days.");
  $("channel").textContent = channel.name;
  $("note").textContent = channel.note;
  $("note").hidden = !channel.note;
  const { login, blockedUrl } = channel;
  if (blockedUrl) showBlocked(blockedUrl, login, () => go((alive) => openTarget({ channel: login }, alive)));
  $("streams").replaceChildren(...channel.rows.map((row) => {
    const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text || "" });
    const li = document.createElement("li");
    const b = document.createElement("button");
    const thumb = row.vod?.thumb ? Object.assign(new Image(), { alt: "" }) : document.createElement("div");
    thumb.className = "thumb";
    if (row.vod?.thumb) { thumb.dataset.src = row.vod.thumb; thumbs.observe(thumb); }
    const text = document.createElement("div");
    const date = new Date(row.start * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    text.append(el("div", "name", row.title || "Untitled stream"),
      el("div", "when", row.duration && !row.live ? `${date} · ${fmtTime(row.duration)}` : date));
    if (row.endOnly) text.lastChild.textContent = `Ended ${date}`;
    const [cls, label] = row.live ? ["live", "Live"] : row.vod?.subOnly ? ["sub", "Sub-only"] : row.vod ? ["", "VOD"] : ["unlisted", "Not on channel"];
    b.append(thumb, text, el("span", `tag ${cls}`, label));
    b.addEventListener("click", () => go((alive) => openRow(row, alive)));
    li.append(b);
    return li;
  }));
}

async function openRow(row, alive) {
  screen(null);
  status("Loading…");
  let variants;
  const vodId = row.vod?.id || (row.live && channel.live?.vodId);
  if (vodId) variants = await api.resolvePublished(vodId);
  else {
    if (row.live && channel.live?.subOnly) throw new Error("This live stream is subscriber-only.");
    variants = await api.resolveUnlisted(
      { login: channel.login, streamId: row.streamId, start: row.start, exact: row.exact, endOnly: row.endOnly, hosts: channel.hosts },
      (s) => { if (alive()) { status(s); $("stop").hidden = !row.endOnly || !channel.rows; } }, alive);
    if (!alive()) return;
    if (row.endOnly) {
      row = (await loadRows(channel.login)).find((r) => r.streamId === row.streamId) || row;
      const listed = channel.rows?.find((r) => r.streamId === row.streamId);
      if (listed) Object.assign(listed, row);
    }
  }
  if (alive()) await play({ title: row.title || "Stream", name: channel.name, start: row.start, live: !!row.live, variants }, alive);
}

async function openTarget(target, alive) {
  screen(null);
  status("Loading…");
  if (target.vod) {
    const vod = await api.getVod(target.vod);
    if (!alive()) return;
    channel = vod.channel ? { login: vod.channel, lazy: true } : null;
    const variants = await api.resolvePublished(vod.id);
    if (alive()) await play({ title: vod.title, name: vod.channelName, start: vod.start, variants }, alive);
    return;
  }
  const loaded = await loadChannel(target.channel);
  if (!alive()) return;
  channel = loaded;
  if (target.stream) await openRow(channel.rows.find((r) => r.streamId === target.stream) || { streamId: target.stream }, alive);
  else showList();
}

// ---------- player ----------

const playable = (v) => !v.codecs || MediaSource.isTypeSupported(`video/mp4; codecs="${v.codecs}"`);

async function play(item, alive) {
  screen("player");
  status("");
  current = item;
  $("title").textContent = item.title;
  $("back").hidden = !channel;
  $("quality").replaceChildren(...item.variants.map((v, i) => new Option(v.label + (playable(v) ? "" : " (download only)"), i)));
  const first = Math.max(0, item.variants.findIndex(playable));
  $("quality").value = first;
  await setQuality(first, alive);
  if (alive()) setRange(0, current.total);
}

async function setQuality(index, alive = () => true) {
  const item = current;
  const variant = item.variants[index];
  const at = video.currentTime;
  const hadVideo = !!hls;
  const list = parsePlaylist(await api.fetchPlaylist(variant.url), variant.url);
  if (!alive() || current !== item) return;
  item.variant = variant;
  item.total = list.total;
  item.live = !list.ended;
  $("golive").hidden = !item.live;
  for (const id of ["from", "to"]) $(id).max = Math.floor(list.total);
  attach(variant, hadVideo ? at : item.live ? -1 : 0);
  // Estimate the size from one segment in the middle.
  item.rate = null;
  const mid = list.segments[Math.floor(list.segments.length / 2)];
  if (mid) fetch(mid.url, { method: "HEAD", credentials: "omit", cache: "no-store" }).then((r) => {
    if (item.variant === variant && r.ok) { item.rate = r.headers.get("content-length") / mid.dur; drawRange(); }
  }, () => {});
}

/** hls.js's own loader lets Firefox keep the video in its disk cache. This one doesn't. */
class NoCacheLoader {
  constructor() {
    this.stats = {
      aborted: false, loaded: 0, retry: 0, total: 0, chunkCount: 0, bwEstimate: 0,
      loading: { start: 0, first: 0, end: 0 }, parsing: { start: 0, end: 0 }, buffering: { start: 0, first: 0, end: 0 },
    };
    this.ctl = new AbortController();
  }
  async load(context, config, callbacks) {
    this.context = context;
    this.callbacks = callbacks;
    const { stats, ctl } = this;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, config.loadPolicy?.maxLoadTimeMs || config.timeout || 20000);
    stats.loading.start = performance.now();
    try {
      const headers = context.rangeEnd ? { Range: `bytes=${context.rangeStart}-${context.rangeEnd - 1}` } : {};
      const res = await fetch(context.url, { headers, credentials: "omit", cache: "no-store", signal: ctl.signal });
      stats.loading.first = performance.now();
      if (!res.ok) return this.callbacks?.onError({ code: res.status, text: res.statusText }, context, res, stats);
      const binary = context.responseType === "arraybuffer";
      const data = binary ? await res.arrayBuffer() : fixMuted(await res.text());
      stats.loading.end = performance.now();
      stats.loaded = stats.total = binary ? data.byteLength : data.length;
      this.callbacks?.onSuccess({ url: res.url, data, code: res.status }, stats, context, res);
    } catch (e) {
      if (timedOut) this.callbacks?.onTimeout(stats, context, null);
      else this.callbacks?.onError({ code: 0, text: e.message }, context, null, stats);
    } finally { clearTimeout(timer); }
  }
  abort() {
    if (!this.callbacks || this.stats.loading.end) return;
    const { callbacks } = this;
    this.callbacks = null;
    this.stats.aborted = true;
    this.ctl.abort();
    callbacks.onAbort?.(this.stats, this.context, null);
  }
  destroy() {
    this.callbacks = null;
    this.ctl.abort();
  }
  getCacheAge() { return null; }
  getResponseHeader() { return null; }
}

function attach(variant, startPosition) {
  hls?.destroy();
  hls = new Hls({ loader: NoCacheLoader, workerPath: "vendor/hls.worker.js", startPosition, maxBufferLength: 40, backBufferLength: 60 });
  let recovered = 0;
  hls.on(Hls.Events.ERROR, (_, data) => {
    if (!data.fatal) return;
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR && recovered++ < 2) return hls.recoverMediaError();
    status(`Playback failed (${data.details}). Try another quality; downloading may still work.`, true);
  });
  hls.on(Hls.Events.MANIFEST_PARSED, () => { status(""); video.play().catch(() => {}); });
  hls.loadSource(variant.url);
  hls.attachMedia(video);
  video.playbackRate = +$("speed").value;
}

// Firefox's own controls sometimes leave the time out, so always show it ourselves.
function drawClock() {
  $("clock").textContent = `${fmtTime(video.currentTime)} / ${fmtTime(Number.isFinite(video.duration) ? video.duration : current?.total)}`;
}
for (const type of ["timeupdate", "seeking", "durationchange", "emptied"]) video.addEventListener(type, drawClock);

video.addEventListener("playing", () => { if (parent !== window) parent.postMessage("playing", "https://www.twitch.tv"); });
video.addEventListener("loadedmetadata", () => { video.playbackRate = +$("speed").value; });
$("quality").addEventListener("change", (e) => setQuality(+e.target.value).then(drawRange).catch((err) => status(err.message, true)));
$("speed").addEventListener("input", (e) => {
  video.playbackRate = +e.target.value;
  $("speedOut").textContent = `${+e.target.value}×`;
});
$("golive").addEventListener("click", () => { if (hls?.liveSyncPosition) video.currentTime = hls.liveSyncPosition; });
if (video.requestPictureInPicture && document.pictureInPictureEnabled) {
  $("pip").hidden = false;
  $("pip").addEventListener("click", () => video.requestPictureInPicture().catch((e) => status(e.message, true)));
}
$("stop").addEventListener("click", () => { ticket++; showList(); });
$("back").addEventListener("click", () => {
  if (channel.lazy) return go((alive) => openTarget({ channel: channel.login }, alive));
  ticket++;
  showList();
});

// ---------- download range ----------

let range = [0, 0];

function setRange(a, b) {
  const max = Math.floor(current?.total || 0);
  a = Math.min(Math.max(0, Math.floor(a) || 0), Math.max(0, max - 1));
  range = [a, Math.min(max, Math.max(a + 1, Math.floor(b) || 0))];
  drawRange();
}

function drawRange() {
  const [a, b] = range, max = Math.floor(current?.total || 0) || 1;
  $("from").value = a;
  $("to").value = b;
  $("from").style.zIndex = a > max / 2 ? 1 : 0; // keeps both handles reachable when they overlap
  $("fromText").value = fmtTime(a);
  $("toText").value = fmtTime(b);
  $("fill").style.left = `${(a / max) * 100}%`;
  $("fill").style.right = `${100 - (b / max) * 100}%`;
  $("size").textContent = `${fmtTime(b - a)} selected${current?.rate ? `, about ${fmtBytes(current.rate * (b - a))}` : ""}`;
}

$("from").addEventListener("input", (e) => setRange(Math.min(+e.target.value, range[1] - 1), range[1]));
$("to").addEventListener("input", (e) => setRange(range[0], Math.max(+e.target.value, range[0] + 1)));
$("fromText").addEventListener("change", (e) => { const t = parseTime(e.target.value); if (t >= 0) setRange(t, range[1]); else drawRange(); });
$("toText").addEventListener("change", (e) => { const t = parseTime(e.target.value); if (t >= 0) setRange(range[0], t); else drawRange(); });
$("fromNow").addEventListener("click", () => setRange(video.currentTime, range[1]));
$("toNow").addEventListener("click", () => setRange(range[0], Math.ceil(video.currentTime)));
$("all").addEventListener("click", () => setRange(0, current.total));

$("download").addEventListener("click", () => {
  const { name, title, start, variant, total } = current;
  const [from, to] = range;
  const day = start ? new Date(start * 1000).toLocaleDateString("sv") : "";
  const whole = from === 0 && to >= Math.floor(total);
  const cut = whole ? "" : ` [${fmtTime(from)}-${fmtTime(to)}]`.replaceAll(":", ".");
  browser.runtime.sendMessage({
    cmd: "download",
    // The title is cut first so the time range always survives in the file name.
    req: { url: variant.url, from, to: whole ? total + 1 : to, audio: variant.id === "audio_only", title: `${name} ${day} ${title.slice(0, 70)}${cut}` },
  });
});

// ---------- downloads ----------

function drawJobs(jobs) {
  $("jobs").replaceChildren(...jobs.map((j) => {
    const li = document.createElement("li");
    const name = Object.assign(document.createElement("div"), { className: "name", textContent: j.title, title: j.title });
    const b = document.createElement("button");
    const running = j.state === "running";
    b.textContent = running ? "Cancel" : "Dismiss";
    b.addEventListener("click", () => browser.runtime.sendMessage({ cmd: running ? "cancel" : "dismiss", id: j.id }));
    const info = Object.assign(document.createElement("div"), { className: "info" });
    const gaps = j.missing ? ` ${j.missing} segment${j.missing > 1 ? "s were" : " was"} missing on Twitch.` : "";
    if (running && j.saving) info.textContent = "Saving to your Downloads folder…";
    else if (running) {
      const secs = (Date.now() - j.started) / 1000;
      const left = j.done ? (secs / j.done) * (j.total - j.done) : 0;
      info.textContent = j.done ? `${fmtBytes(j.bytes)} · ${fmtBytes(j.bytes / secs)}/s · ${fmtTime(left)} left${gaps}` : "Starting…";
    } else info.textContent = j.state === "done" ? `Saved to your Downloads folder.${gaps}` : j.state === "cancelled" ? "Cancelled." : `Failed: ${j.error}`;
    li.append(name, b, info);
    if (running) {
      const p = Object.assign(document.createElement("progress"), { max: j.total || 1 });
      if (j.total) p.value = j.done;
      p.style.gridColumn = "1 / -1";
      li.append(p);
    }
    return li;
  }));
}
browser.runtime.connect().onMessage.addListener(({ jobs, changed }) => {
  if (jobs) drawJobs(jobs);
  if (retry && changed === `tracked:${retry.login}`) retry.run();
});

// ---------- start ----------

function search(text) {
  const target = parseTarget(text);
  if (target) go((alive) => openTarget(target, alive));
  else { ticket++; screen(null); status("Enter a channel name, a VOD link or a TwitchTracker link."); }
}

$("manualForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  const login = f.login.toLowerCase();
  channel = { login, name: login, lazy: true };
  const row = { streamId: f.streamId, start: Math.floor(Date.parse(`${f.start}Z`) / 1000), exact: true };
  go((alive) => openRow(row, alive));
});
$("search").addEventListener("submit", (e) => { e.preventDefault(); search($("query").value); });
const initial = decodeURIComponent(location.hash.slice(1));
const target = initial && parseTarget(initial);
if (target?.channel) $("query").value = target.channel;
search(target ? initial : "");
if (!target) $("query").focus();
