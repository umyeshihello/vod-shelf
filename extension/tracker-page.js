// On a TwitchTracker page the user opened: remember the streams it lists, and offer a way back.
(() => {
  if (!document.querySelector('a[href*="/streams"]')) return; // still on the "checking you're human" page
  browser.runtime.sendMessage({ cmd: "trackerPage", html: document.documentElement.outerHTML });
  const a = document.createElement("a");
  a.textContent = "Open in VOD Shelf";
  a.href = "#";
  a.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:99999;background:#9147ff;color:#fff;font:600 14px system-ui,sans-serif;padding:10px 16px;border-radius:8px;text-decoration:none";
  a.addEventListener("click", (e) => { e.preventDefault(); browser.runtime.sendMessage({ cmd: "openApp", target: location.href }); });
  document.body.append(a);
})();
