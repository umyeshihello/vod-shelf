import * as store from "./store.js";
import { parseTracker, saveRows } from "./tracker.js";
import { clearLeftovers, downloadRange, fileName } from "./downloader.js";

// Downloads run here so they carry on after the player or the Twitch tab is closed.

let token = null; // memory only, and only ever sent to Twitch
const jobs = new Map();
const ports = new Set();

clearLeftovers();
browser.storage.local.clear(); // versions before 1.0.3 saved stream lists here

store.onSet((key) => { for (const p of ports) p.postMessage({ changed: key }); });

const view = ({ abort, ...job }) => job;
const broadcast = () => {
  const list = [...jobs.values()].map(view);
  for (const p of ports) p.postMessage({ jobs: list });
  const active = list.filter((j) => j.state === "running").length;
  browser.browserAction.setBadgeText({ text: active ? String(active) : "" });
};

function saved(id) {
  return new Promise((resolve, reject) => {
    const check = ({ state, error }) => {
      if (!state || state === "in_progress") return;
      browser.downloads.onChanged.removeListener(listener);
      if (state === "complete") resolve(); else reject(new Error(`Firefox couldn't save the file (${error || state}).`));
    };
    const listener = (d) => d.id === id && check({ state: d.state?.current, error: d.error?.current });
    browser.downloads.onChanged.addListener(listener);
    browser.downloads.search({ id }).then(([d]) => d && check(d));
  });
}

async function run(job, req) {
  let last = 0;
  try {
    const { files, missing } = await downloadRange({
      ...req,
      signal: job.abort.signal,
      onProgress: (p) => {
        Object.assign(job, p);
        if (Date.now() - last > 250) { last = Date.now(); broadcast(); }
      },
    });
    job.saving = true;
    broadcast();
    try {
      for (const [i, { file }] of files.entries()) {
        const url = URL.createObjectURL(file.slice(0, file.size, req.audio ? "audio/mp4" : "video/mp4"));
        try {
          await saved(await browser.downloads.download({
            url, filename: fileName(req.title, req.audio ? "m4a" : "mp4", i, files.length), conflictAction: "uniquify",
          }));
        } finally { URL.revokeObjectURL(url); }
      }
    } finally { for (const f of files) await f.discard(); }
    Object.assign(job, { state: "done", missing });
  } catch (e) {
    if (job.abort.signal.aborted) job.state = "cancelled";
    else Object.assign(job, { state: "failed", error: e?.name === "QuotaExceededError" ? "Out of disk space." : e?.message || String(e) });
  }
  broadcast();
}

browser.runtime.onMessage.addListener((msg, sender) => {
  if (sender.id !== browser.runtime.id) return;
  switch (msg.cmd) {
    case "get": return store.get(msg.key);
    case "set": return store.set(msg.key, msg.value);
    case "setToken": token = msg.token || null; return;
    case "token": return Promise.resolve(token);
    case "download": {
      const job = { id: crypto.randomUUID(), title: msg.req.title, state: "running", started: Date.now(), done: 0, total: 0, bytes: 0, abort: new AbortController() };
      jobs.set(job.id, job);
      broadcast();
      run(job, msg.req);
      return Promise.resolve(job.id);
    }
    case "trackerPage": {
      const page = sender.url?.startsWith("https://twitchtracker.com/") && parseTracker(msg.html, sender.url);
      if (page) saveRows(page);
      return;
    }
    case "openTracker":
      if (msg.url.startsWith("https://twitchtracker.com/")) browser.tabs.create({ url: msg.url });
      return;
    case "openApp": browser.tabs.create({ url: `app.html#${encodeURIComponent(msg.target)}` }); return;
    case "cancel": jobs.get(msg.id)?.abort.abort(); return;
    case "dismiss": if (jobs.get(msg.id)?.state !== "running") { jobs.delete(msg.id); broadcast(); } return;
  }
});

browser.runtime.onConnect.addListener((port) => {
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  port.postMessage({ jobs: [...jobs.values()].map(view) });
});

browser.browserAction.onClicked.addListener(async (tab) => {
  const handled = await browser.tabs.sendMessage(tab.id, { cmd: "toggle" }).catch(() => false);
  if (!handled) browser.tabs.create({ url: "app.html" });
});
