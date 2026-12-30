/* ACFC Part-time Request 2.0 — the bell: a quick panel with this session's notifications, and the page with all of them.
   Session = from opening the site (or coming back after 30 minutes away). The panel shows what was unread at that moment plus everything
   that arrived since; items stay in it, dimmed, after they are checked. Older ones are on "Tất cả thông báo".
   app.js passes in what this file needs (init); read marks live in the database, the session marks only in this browser. */
(function () {
  "use strict";
  const KEY = ((window.PTR_CONFIG || {}).STORAGE_PREFIX || "") + "ptr.notif", AWAY = 30 * 60e3;
  const ICON = { att_uploaded: "⏱", att_sent: "📋", att_verified: "🏬", att_submitted: "📤", att_decided: "✅", att_reopened: "↺", att_returned: "↩", att_taken: "⏩", att_late: "✎", submitted: "📝", approved: "✅",
    rejected: "⛔", reduced: "➖", cancelled: "🚫", assigned: "👤", released: "↩", expired: "⌛", backdated: "↺", reset_request: "🔑" };
  let H = null, items = null, ses = null, run = 0;
  const pop = () => document.getElementById("notifPop"), bell = () => document.getElementById("bellBtn");
  const unread = () => (items || []).filter(i => !i.read).length;

  function session() {
    let s = ses; const now = Date.now(), u = H.user();
    if (!s) try { s = JSON.parse(localStorage.getItem(KEY) || "null"); } catch (e) { /* storage blocked */ }
    if (!s || s.u !== u || now - s.t > AWAY) s = { u, max: items.reduce((m, i) => Math.max(m, i.id), 0), carry: items.filter(i => !i.read).map(i => i.id) };
    s.t = now; ses = s;
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* ignore */ }
    return s;
  }
  const inSession = () => { const s = session(); return i => i.id > s.max || s.carry.indexOf(i.id) >= 0; };

  async function load() {
    const me = ++run, r = await H.api("inbox", { limit: 200 });
    if (me !== run || !r.ok || !H.user()) return;                        // signed out, or a newer load is on its way
    items = r.items; session(); draw(); if (H.changed) H.changed();
  }
  const row = it => `<button type="button" class="inbox__item ${it.read ? "is-read" : "is-unread"}" data-ib="${it.id}">
      <span class="inbox__icon" aria-hidden="true">${ICON[it.action] || "•"}</span>
      <span class="inbox__txt"><span>${H.esc(it.message)}${it.urgent && it.action === "submitted" ? ' <span class="urgtag">GẤP</span>' : ""}</span><span class="hint">${H.esc(it.at)}${it.by ? " · " + H.esc(it.by) : ""}</span></span>
      ${it.read ? "" : '<span class="inbox__dot"><span class="sr-only">Chưa đọc</span></span>'}</button>`;
  function wire(box) {
    box.querySelectorAll("[data-ib]").forEach(b => b.addEventListener("click", () => {
      const it = items.find(x => String(x.id) === b.dataset.ib); if (!it) return;
      if (!it.read) { it.read = true; H.api("inbox_read", { ids: [it.id] }).then(H.recount); draw(); if (H.changed) H.changed(); }
      if (H.open(it) === "page") close();                                // it opened another page; a detail window opens over the panel instead
    }));
    const all = box.querySelector("[data-readall]");
    if (all) all.addEventListener("click", async () => {
      const ids = items.filter(i => !i.read && (box.id !== "notifPop" || inSession()(i))).map(i => i.id);
      items.forEach(i => { if (ids.indexOf(i.id) >= 0) i.read = true; }); draw(); if (H.changed) H.changed();
      await H.api("inbox_read", box.id === "notifPop" ? { ids } : {}); H.recount();
    });
  }
  function draw() {
    const p = pop();
    if (p && !p.hidden) {
      const list = items && items.filter(inSession()), n = list ? list.filter(i => !i.read).length : 0, sc = p.querySelector(".notif__list"), at = sc ? sc.scrollTop : 0;
      p.innerHTML = `<div class="notif__head"><b>Thông báo</b>${n ? '<button type="button" class="linkbtn" data-readall>Đánh dấu đã đọc</button>' : ""}</div>
        <div class="notif__list">${!list ? '<div class="skeleton"></div>' : list.length ? list.map(row).join("") : '<p class="notif__none">Không có thông báo mới.</p>'}</div>
        <button type="button" class="notif__all">Xem tất cả thông báo</button>`;
      p.querySelector(".notif__list").scrollTop = at;
      p.querySelector(".notif__all").addEventListener("click", () => { close(); H.goAll(); });
      wire(p);
    }
    const v = document.getElementById("notifPage"); if (v) drawPage(v);
  }
  function drawPage(v) {
    if (!items) { v.innerHTML = '<h1 class="page-title">Tất cả thông báo</h1><div class="skeleton"></div>'; return; }
    const cur = inSession(), now = items.filter(cur), old = items.filter(i => !cur(i));
    const part = (t, l) => l.length ? `<h2 class="notif__part">${t}</h2><div class="card inbox formcol">${l.map(row).join("")}</div>` : "";
    v.innerHTML = `<div class="listhead"><div><h1 class="page-title">Tất cả thông báo</h1><p class="page-sub" style="margin:0">${unread() ? unread() + " chưa đọc" : "Đã đọc hết"}${items.length >= 200 ? " · 200 thông báo gần nhất" : ""}</p></div>
        ${unread() ? '<button class="btn btn--ghost btn--sm" type="button" data-readall>Đánh dấu đã đọc hết</button>' : ""}</div>
      ${items.length ? part("Phiên này", now) + part("Trước đó", old) : '<div class="card empty"><div>Chưa có thông báo nào.</div></div>'}`;
    wire(v);
  }
  function page(view) { view.innerHTML = '<div id="notifPage"></div>'; drawPage(view.firstChild); load(); }

  function open() {
    const p = pop(), r = bell().getBoundingClientRect(), wide = window.innerWidth >= 640;
    p.style.top = Math.round(r.bottom + 8) + "px"; p.style.right = (wide ? Math.max(12, document.documentElement.clientWidth - r.right) : 12) + "px"; p.style.left = wide ? "auto" : "12px";
    p.hidden = false; bell().setAttribute("aria-expanded", "true"); draw(); p.focus({ preventScroll: true }); load();
  }
  function close(back) { const p = pop(); if (p.hidden) return; p.hidden = true; p.innerHTML = ""; bell().setAttribute("aria-expanded", "false"); if (back) bell().focus(); }
  const modalOpen = () => !document.getElementById("modal").hidden;

  window.PTR_NOTIF = {
    init(h) {
      H = h;
      bell().addEventListener("click", () => { if (!H.user()) return; if (pop().hidden) open(); else close(); });
      // pointerdown, not click: a click that redraws the page removes its own target
      document.addEventListener("pointerdown", e => { if (!e.target.closest("#notifPop, #bellBtn, #modal, #toast")) close(); });
      document.addEventListener("keydown", e => { if (e.key === "Escape" && !modalOpen()) close(true); });
    },
    start: load,
    poll(n) { if (items && n !== unread()) load(); else if (items && !document.hidden) session(); },
    clear() { run++; items = null; ses = null; close(); },
    page, close, row, wire, list: () => items, unread
  };
})();
