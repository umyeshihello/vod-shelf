// Data shared between the background page and the app. Lives in the background page's memory, never on disk.
// The pop-up on Twitch has no access to storage.session, so this goes through messages instead.

const inBackground = location.pathname === "/background.html";
const memory = new Map();
const listeners = new Set();

export async function get(key) {
  return inBackground ? memory.get(key) : browser.runtime.sendMessage({ cmd: "get", key });
}

export async function set(key, value) {
  if (!inBackground) return browser.runtime.sendMessage({ cmd: "set", key, value });
  if (JSON.stringify(memory.get(key)) === JSON.stringify(value)) return;
  memory.set(key, value);
  for (const fn of listeners) fn(key);
}

/** Background page only. */
export const onSet = (fn) => listeners.add(fn);
