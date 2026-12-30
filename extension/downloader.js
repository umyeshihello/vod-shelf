import {
  ALL_FORMATS, BufferSource, EncodedAudioPacketSource, EncodedPacketSink, EncodedVideoPacketSource,
  Input, Mp4OutputFormat, Output, StreamTarget,
} from "./vendor/mediabunny.min.mjs";
import { fetchPlaylist } from "./api.js";
import { parsePlaylist, safeName, selectSegments } from "./lib.js";

const PARALLEL = 6;
const LONG = 4 * 3600; // past this, write a fragmented MP4 so the index doesn't pile up in memory

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Returns bytes, or null when the server says the segment doesn't exist. */
async function fetchBytes(url, signal) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const res = await fetch(url, { credentials: "omit", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]) });
      if (res.status === 403 || res.status === 404) return null;
      if (!res.ok) throw new Error(`Server returned ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      signal.throwIfAborted();
      if (attempt >= 5) throw new Error(`Download kept failing: ${e.message}`);
      await sleep(500 * 2 ** attempt);
    }
  }
}

/** A file on disk where allowed, otherwise a Blob (Firefox blocks disk storage in some privacy modes). */
async function openFile() {
  const name = `${crypto.randomUUID()}.part`;
  try {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(name, { create: true });
    const w = await handle.createWritable();
    return {
      onDisk: true,
      write: (c) => w.write({ type: "write", position: c.position, data: c.data }),
      finish: async () => { await w.close(); return handle.getFile(); },
      discard: async () => { await w.abort().catch(() => {}); await root.removeEntry(name).catch(() => {}); },
    };
  } catch {
    let parts = [], size = 0;
    return {
      onDisk: false,
      write: (c) => {
        if (c.position !== size) throw new Error("Unexpected write order");
        parts.push(new Blob([c.data]));
        size += c.data.byteLength;
      },
      finish: async () => new Blob(parts),
      discard: async () => { parts = []; },
    };
  }
}

export async function clearLeftovers() {
  try {
    const root = await navigator.storage.getDirectory();
    for await (const name of root.keys()) await root.removeEntry(name).catch(() => {});
  } catch { /* storage unavailable */ }
}

/** One output MP4. */
class Part {
  static async open(tracks, origin, long) {
    const p = new Part();
    p.origin = origin;
    p.file = await openFile();
    const out = (p.output = new Output({
      format: new Mp4OutputFormat({ fastStart: long || !p.file.onDisk ? "fragmented" : false }),
      target: new StreamTarget(new WritableStream({ write: (c) => p.file.write(c) }), { chunked: true, chunkSize: 4 << 20 }),
    }));
    p.src = {};
    for (const { kind, codec, config } of tracks) {
      const source = kind === "video" ? new EncodedVideoPacketSource(codec) : new EncodedAudioPacketSource(codec);
      if (kind === "video") out.addVideoTrack(source); else out.addAudioTrack(source);
      p.src[kind] = { source, meta: { decoderConfig: config }, groupMax: -1, max: -1 };
    }
    await out.start();
    return p;
  }
  async add(kind, packet, time) {
    const s = this.src[kind];
    const timestamp = time - this.origin;
    if (!s || timestamp < 0) return;
    if (kind === "video") {
      if (packet.type === "key") s.groupMax = s.max;
      if (timestamp < s.groupMax) return; // leftover frame from before a cut
    } else if (timestamp <= s.max) return;
    s.max = Math.max(s.max, timestamp);
    await s.source.add(packet.clone({ timestamp }), s.meta);
    s.meta = undefined;
  }
  async finish() { await this.output.finalize(); return this.file.finish(); }
  async discard() { await this.output.cancel().catch(() => {}); await this.file.discard(); }
}

const hex = (d) => (d ? [...new Uint8Array(d.buffer ?? d, d.byteOffset ?? 0, d.byteLength)].join() : "");

async function readSegment(bytes, initBytes) {
  const input = new Input({
    formats: ALL_FORMATS,
    source: new BufferSource(bytes),
    ...(initBytes && { initInput: new Input({ formats: ALL_FORMATS, source: new BufferSource(initBytes) }) }),
  });
  const tracks = [];
  for (const [kind, t] of [["video", await input.getPrimaryVideoTrack()], ["audio", await input.getPrimaryAudioTrack()]]) {
    if (!t) continue;
    const packets = [];
    for await (const p of new EncodedPacketSink(t).packets()) packets.push(p);
    if (!packets.length) continue;
    tracks.push({ kind, codec: await t.getCodec(), config: await t.getDecoderConfig(), packets });
  }
  return tracks;
}

/**
 * Downloads [from, to] of a playlist and rewraps it as MP4 without re-encoding.
 * Resolves with one file, or several if the streamer changed resolution midway.
 */
export async function downloadRange({ url, from, to, signal, onProgress }) {
  const { segments } = parsePlaylist(await fetchPlaylist(url), url);
  const wanted = selectSegments(segments, from, to);
  if (!wanted.length) throw new Error("There's no video in that range.");

  const inits = new Map();
  const getInit = (u) => {
    if (!inits.has(u)) inits.set(u, fetchBytes(u, signal));
    return inits.get(u);
  };
  const queue = new Map();
  const fill = (i) => {
    for (let j = i; j < Math.min(i + PARALLEL, wanted.length); j++) {
      if (queue.has(j)) continue;
      const p = fetchBytes(wanted[j].url, signal);
      p.catch(() => {}); // handled when awaited
      queue.set(j, p);
    }
  };

  const files = [];
  let part = null, look = "", offset = null, lastEnd = 0, gap = false, bytes = 0, missing = 0;
  try {
    for (let i = 0; i < wanted.length; i++) {
      fill(i);
      const seg = wanted[i];
      const data = await queue.get(i);
      queue.delete(i);
      const init = seg.init ? await getInit(seg.init) : null;
      signal.throwIfAborted();
      if (!data || (seg.init && !init)) { missing++; gap = true; continue; }
      bytes += data.byteLength;

      const tracks = await readSegment(data, init);
      if (!tracks.length) { missing++; gap = true; continue; }
      const main = tracks[0];

      // Segment clocks have an arbitrary zero and may jump, so map them onto the playlist's timeline.
      const first = Math.min(...tracks.map((t) => t.packets[0].timestamp));
      if (offset === null) offset = seg.start - first;
      else if (Math.abs(first + offset - (gap ? seg.start : lastEnd)) > (gap ? 5 : 1)) offset = (gap ? seg.start : lastEnd) - first;
      gap = false;

      const v = tracks.find((t) => t.kind === "video");
      const nextLook = v ? [v.codec, v.config.codedWidth, v.config.codedHeight, hex(v.config.description)].join() : "audio";
      if (part && nextLook !== look) {
        files.push({ part, file: await part.finish() });
        part = null;
      }
      if (!part) {
        // Cuts have to land on a keyframe: use the last one before the requested start.
        let origin = main.packets[0].timestamp + offset;
        for (const p of main.packets) {
          const t = p.timestamp + offset;
          if (p.type === "key" && t <= from) origin = t;
        }
        part = await Part.open(tracks, origin, to - from > LONG);
        look = nextLook;
      }
      for (const t of tracks) {
        for (const p of t.packets) {
          const time = p.timestamp + offset;
          if (time < to) await part.add(t.kind, p, time);
          lastEnd = Math.max(t === main && p === t.packets[0] ? 0 : lastEnd, time + p.duration);
        }
      }
      onProgress({ done: i + 1, total: wanted.length, bytes, missing });
    }
    if (!part) throw new Error("None of the video in that range could be downloaded.");
    files.push({ part, file: await part.finish() });
    part = null;
    return { files: files.map((f) => ({ file: f.file, discard: () => f.part.file.discard() })), missing };
  } catch (e) {
    await part?.discard();
    for (const f of files) await f.part.file.discard();
    throw e;
  }
}

export const fileName = (title, ext, n, count) => `${safeName(title)}${count > 1 ? ` part ${n + 1}` : ""}.${ext}`;
