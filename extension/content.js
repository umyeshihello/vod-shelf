(() => {
  const APP = browser.runtime.getURL("app.html");
  const ORIGIN = new URL(APP).origin;
  let panel = null;

  function sendToken() {
    const token = /(?:^|;\s*)auth-token=([^;]+)/.exec(document.cookie)?.[1] || null;
    return browser.runtime.sendMessage({ cmd: "setToken", token }).catch(() => {});
  }

  async function open() {
    await sendToken();
    const src = `${APP}#${encodeURIComponent(location.href)}`;
    const host = document.createElement("div");
    host.id = "vod-shelf-panel";
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      .box { position: fixed; z-index: 99999; top: 60px; left: max(8px, calc(50vw - 480px)); width: 960px; height: 780px;
        min-width: 420px; min-height: 320px; max-width: calc(100vw - 16px); max-height: calc(100vh - 70px);
        display: flex; flex-direction: column; resize: both; overflow: hidden; background: #0e0e10;
        border: 1px solid #53535f; border-radius: 10px; box-shadow: 0 12px 48px #000b; }
      .bar { display: flex; align-items: center; gap: 4px; padding: 4px 6px 4px 14px; cursor: move; user-select: none;
        background: #1f1f23; color: #efeff1; font: 600 13px Inter, system-ui, sans-serif; }
      .bar span { flex: 1; }
      button { all: unset; cursor: pointer; padding: 5px 10px; border-radius: 5px; font-weight: 500; }
      button:hover { background: #3a3a42; } button:focus-visible { outline: 2px solid #a970ff; }
      iframe { flex: 1; border: 0; margin-bottom: 12px; }
      .drag iframe { pointer-events: none; }`;
    const box = document.createElement("div");
    box.className = "box";
    const bar = document.createElement("div");
    bar.className = "bar";
    const name = document.createElement("span");
    name.textContent = "VOD Shelf";
    const button = (text, label, fn) => {
      const b = document.createElement("button");
      b.textContent = text;
      b.title = label;
      b.setAttribute("aria-label", label);
      b.addEventListener("click", fn);
      return b;
    };
    const frame = document.createElement("iframe");
    frame.src = src;
    frame.allow = "autoplay; fullscreen; picture-in-picture";
    bar.append(name,
      button("Open in tab", "Open in a full tab", () => { window.open(src, "_blank"); close(); }),
      button("✕", "Close", close));
    box.append(bar, frame);
    root.append(style, box);

    bar.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      const r = box.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top;
      bar.setPointerCapture(e.pointerId);
      box.classList.add("drag");
      const move = (m) => {
        box.style.left = `${Math.min(innerWidth - 80, Math.max(80 - r.width, m.clientX - dx))}px`;
        box.style.top = `${Math.min(innerHeight - 40, Math.max(0, m.clientY - dy))}px`;
      };
      bar.addEventListener("pointermove", move);
      bar.addEventListener("lostpointercapture", () => {
        bar.removeEventListener("pointermove", move);
        box.classList.remove("drag");
      }, { once: true });
    });

    document.body.append(host);
    panel = { host, frame };
  }

  function close() {
    panel?.host.remove();
    panel = null;
  }

  const toggle = () => (panel ? close() : open());

  browser.runtime.onMessage.addListener((msg) => {
    if (msg.cmd === "toggle") { toggle(); return Promise.resolve(true); }
  });

  // Stop the page's own player when ours starts, so there's only one soundtrack.
  addEventListener("message", (e) => {
    if (e.origin === ORIGIN && e.source === panel?.frame.contentWindow && e.data === "playing")
      for (const v of document.querySelectorAll("video")) v.pause();
  });

  function addButton() {
    if (document.getElementById("vod-shelf-button")) return;
    const b = document.createElement("button");
    b.id = "vod-shelf-button";
    b.title = "VOD Shelf: watch and download VODs";
    b.setAttribute("aria-label", b.title);
    const img = document.createElement("img");
    img.src = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="3" y="3" width="42" height="42" rx="10" fill="#9147ff"/><path d="M24 11v17m-8-7 8 8 8-8M13 36h22" fill="none" stroke="#fff" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>');
    img.style.cssText = "width:28px;height:28px;display:block";
    b.append(img);
    b.addEventListener("click", toggle);
    const search = document.querySelector('nav [data-a-target="nav-search-box"], nav input[type="search"]')?.closest(".top-nav__search-container, nav > div > div");
    if (search) {
      b.style.cssText = "background:none;border:0;padding:4px;margin:auto 4px;cursor:pointer;flex:none";
      search.before(b);
    } else {
      // Twitch changes its header often. Fall back to a corner button instead of vanishing.
      b.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:9999;background:none;border:0;padding:4px;cursor:pointer";
      document.body.append(b);
    }
  }

  sendToken();
  addButton();
  setInterval(addButton, 1500);
})();
