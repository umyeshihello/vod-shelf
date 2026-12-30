// Gets the packaged add-on signed by Mozilla and writes the signed file plus the update manifest.
// Usage: node scripts/sign.mjs <unsigned.zip> <output folder>
// Safe to re-run: if the version was already submitted, it picks up where it left off.
import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const [zip, out] = process.argv.slice(2);
const { AMO_JWT_ISSUER: iss, AMO_JWT_SECRET: secret } = process.env;
if (!zip || !out || !iss || !secret) throw new Error("Need a zip, an output folder, AMO_JWT_ISSUER and AMO_JWT_SECRET");

const { version, browser_specific_settings: { gecko } } = JSON.parse(readFileSync("extension/manifest.json"));
const API = "https://addons.mozilla.org/api/v5/addons";
const VERSIONS = `${API}/addon/${encodeURIComponent(gecko.id)}/versions`;
const WAIT = 40 * 60e3;
const NOTES = `The extension's own code is unminified and has no build step.
Source: https://github.com/umyeshihello/vod-shelf
The only minified files, in vendor/, are unmodified copies of hls.js and mediabunny from npm. Exact versions are in README.md.`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (s) => Buffer.from(s).toString("base64url");

function auth() {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64(JSON.stringify({ iss, jti: randomUUID(), iat: now, exp: now + 120 }))}`;
  return `JWT ${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}

async function call(url, opts = {}, okMissing = false) {
  const res = await fetch(url, { ...opts, headers: { ...opts.headers, Authorization: auth() } });
  if (okMissing && res.status === 404) return null;
  if (!res.ok) throw new Error(`Mozilla returned ${res.status}: ${(await res.text()).slice(0, 1000)}`);
  return res;
}
const json = async (...args) => (await call(...args))?.json();

async function submit() {
  const form = new FormData();
  form.set("channel", "unlisted");
  form.set("upload", new Blob([readFileSync(zip)]), "vod-shelf.zip");
  let up = await json(`${API}/upload/`, { method: "POST", body: form });
  for (const end = Date.now() + 10 * 60e3; !up.processed; up = await json(`${API}/upload/${up.uuid}/`)) {
    if (Date.now() > end) throw new Error("Mozilla's checks didn't finish. Re-run this job later.");
    await sleep(5000);
  }
  if (!up.valid) throw new Error(`Mozilla's checks failed: ${JSON.stringify(up.validation?.messages, null, 1)}`);
  return json(`${VERSIONS}/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ upload: up.uuid, approval_notes: NOTES }),
  });
}

let v = await json(`${VERSIONS}/v${version}/`, {}, true);
console.log(v ? `${version} was already submitted.` : `Submitting ${version}.`);
v ??= await submit();
for (const end = Date.now() + WAIT; v.file.status !== "public"; v = await json(`${VERSIONS}/${v.id}/`)) {
  if (v.file.status === "disabled") throw new Error("Mozilla rejected or disabled this version. See the Developer Hub.");
  if (Date.now() > end) throw new Error("Still waiting for Mozilla's review. Re-run this job once it's approved.");
  await sleep(10000);
}

const xpi = Buffer.from(await (await call(v.file.url)).arrayBuffer());
const hash = `sha256:${createHash("sha256").update(xpi).digest("hex")}`;
if (hash !== v.file.hash) throw new Error("The signed file doesn't match Mozilla's checksum.");
mkdirSync(out, { recursive: true });
writeFileSync(`${out}/vod-shelf.xpi`, xpi);
writeFileSync(`${out}/updates.json`, JSON.stringify({ addons: { [gecko.id]: { updates: [{
  version,
  update_link: `https://github.com/umyeshihello/vod-shelf/releases/download/v${version}/vod-shelf.xpi`,
  update_hash: hash,
  applications: { gecko: { strict_min_version: gecko.strict_min_version } },
}] } } }, null, 2) + "\n");
console.log(`Signed ${version}.`);
