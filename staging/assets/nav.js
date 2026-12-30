/* ACFC Part-time Request 2.0 — navigation + "add to Home Screen".
   One menu, two places: in the top bar on wide screens, at the bottom on phones / tablets.
   Up to 5 screens → every screen is a menu item. More → grouped, and the group's screens show as tabs under the header.
   app.js decides which screens a role has; this file only draws them. */
(function () {
  "use strict";
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const svg = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ICON = {
    inbox: '<path d="M9 11l3 3 8-8"/><path d="M20 12v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h10"/>',
    req: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M8 3v4M16 3v4M4 10h16M9 15h6"/>',
    att: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    dash: '<path d="M4 20V11M10 20V4M16 20v-7M21 20H3"/>',
    admin: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>',
    "new": '<path d="M12 5v14M5 12h14"/>',
    approve: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 12.2l2.4 2.4 4.6-5"/>',
    shifts: '<circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.5 2.7-6 6-6s6 2.5 6 6M18 8v6M15 11h6"/>',
    list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
    people: '<circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.5 2.7-6 6-6s6 2.5 6 6"/><path d="M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.6c1.9.9 3 2.9 3 5.4"/>',
    payroll: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/>'
  };
  // screen key → [short label for the phone bar, icon]
  const SCREEN = {
    inbox: ["To-do", "inbox"], approve: ["Duyệt", "approve"], shifts: ["Ca cần xếp", "shifts"], requests: ["Yêu cầu", "req"],
    backdate: ["Nhập bù", "new"], sp: ["Sale Project", "req"], att: ["Chấm công", "att"], people: ["Tổng giờ", "people"], payroll: ["Bảng lương", "payroll"],
    attadmin: ["Cài đặt", "admin"], dash: ["Dashboard", "dash"], headcount: ["Headcount", "people"], "new": ["Tạo yêu cầu", "new"], list: ["Đã gửi", "list"]
  };
  const GROUPS = [
    ["inbox", "Việc cần làm", "To-do", ["inbox"]],
    ["req", "Yêu cầu Part-time", "Yêu cầu", ["approve", "shifts", "requests", "new", "backdate", "sp"]],
    ["att", "Chấm công", "Chấm công", ["att", "people", "payroll", "attadmin"]],
    ["dash", "Dashboard", "Dashboard", ["dash", "headcount"]],
    ["admin", "Admin", "Admin", null]                                    // every "admin:<section>" screen
  ];
  const MAX_FLAT = 5;
  const groupOf = k => k.indexOf("admin:") === 0 ? "admin" : (GROUPS.find(g => g[3] && g[3].indexOf(k) >= 0) || [])[0];

  // screens: [[key, label]] · returns [{ id, label, short, icon, screens }]
  function plan(screens, keepOrder) {
    if (screens.length <= MAX_FLAT) {
      const rank = k => { let n = 0; for (const g of GROUPS) { if (!g[3]) continue; const i = g[3].indexOf(k); if (i >= 0) return n + i; n += 10; } return 99; };
      const list = keepOrder ? screens : screens.slice().sort((a, b) => rank(a[0]) - rank(b[0]));
      return list.map(([k, l]) => ({ id: k, label: l, short: (SCREEN[k] || [l])[0], icon: (SCREEN[k] || [])[1] || "req", screens: [[k, l]] }));
    }
    return GROUPS.map(g => {
      const own = screens.filter(s => groupOf(s[0]) === g[0]);
      if (g[3]) own.sort((a, b) => g[3].indexOf(a[0]) - g[3].indexOf(b[0]));
      return { id: g[0], label: g[1], short: g[2], icon: g[0], screens: own };
    }).filter(g => g.screens.length);
  }

  let last = null;
  const pos = {};
  // o: { screens, cur, badge(key) → { n, hot }, go(key), attr: "data-tatab" | "data-tab", keepOrder, sub: element for the tabs under the header }
  function draw(o) {
    last = o;
    const items = plan(o.screens, o.keepOrder), cur = items.find(g => g.screens.some(s => s[0] === o.cur)) || { screens: [] };   // no item: a page outside the menu (all notifications)
    const sum = list => list.reduce((a, s) => { const b = o.badge(s[0]) || {}; return { n: a.n + (b.n || 0), hot: a.hot || (!!b.n && !!b.hot) }; }, { n: 0, hot: false });
    const bdg = (b, cls) => b.n ? ` <span class="${cls}${b.hot ? " " + cls + "--hot" : ""}">${b.n > 99 ? "99+" : b.n}</span>` : "";
    const btn = short => g => {
      const one = g.screens.length === 1, key = one ? `${o.attr}="${esc(g.screens[0][0])}"` : `data-navgroup="${g.id}"`;
      return `<button type="button" class="nav__item" ${key} data-first="${esc(g.screens[0][0])}"${g === cur ? ' aria-current="page"' : ""}>${svg(ICON[g.icon])}<span class="nav__txt">${esc(short ? g.short : g.label)}</span>${bdg(sum(g.screens), "nav__n")}</button>`;
    };
    const top = document.getElementById("topnav"), bot = document.getElementById("botnav");
    top.innerHTML = items.map(btn(false)).join(""); bot.innerHTML = items.map(btn(true)).join("");
    top.hidden = bot.hidden = false; document.body.classList.add("has-nav");
    [top, bot].forEach(n => n.querySelectorAll(".nav__item").forEach(b => b.addEventListener("click", () => { window.scrollTo(0, 0); o.go(b.dataset.first); })));
    if (o.sub) {
      const x = o.sub.querySelector(".tabs"), left = x ? x.scrollLeft : pos[cur.id] || 0;   // the bar stays where it was when a tab is picked
      o.sub.innerHTML = cur.screens.length < 2 ? "" : `<div class="tabs" role="tablist" aria-label="${esc(cur.label)}">${cur.screens.map(([k, l]) =>
        `<button class="tab" role="tab" type="button" ${o.attr}="${esc(k)}" aria-selected="${k === o.cur}">${esc(l)}${bdg(o.badge(k) || {}, "tab__count")}</button>`).join("")}</div>`;
      o.sub.querySelectorAll(".tab").forEach(b => b.addEventListener("click", () => { pos[cur.id] = b.parentNode.scrollLeft; o.go(b.getAttribute(o.attr)); }));
      const bar = o.sub.querySelector(".tabs"), sel = bar && bar.querySelector('[aria-selected="true"]');
      if (sel) { const l = sel.offsetLeft - bar.offsetLeft, r = l + sel.offsetWidth; bar.scrollLeft = left; if (l < left) bar.scrollLeft = l - 8; else if (r > left + bar.clientWidth) bar.scrollLeft = r - bar.clientWidth + 8; }
    }
    install();
  }
  function clear() {
    last = null;
    ["topnav", "botnav"].forEach(id => { const n = document.getElementById(id); n.hidden = true; n.innerHTML = ""; });
    document.body.classList.remove("has-nav"); install();
  }

  // ---------------------------------------------------------------- add to Home Screen
  const KEY = ((window.PTR_CONFIG || {}).STORAGE_PREFIX || "") + "ptr.instHide";
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isApp = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  let promptEvt = null, closed = false;
  try { closed = Number(localStorage.getItem(KEY) || 0) > Date.now(); } catch (e) { /* storage blocked */ }
  const can = () => !isApp() && (!!promptEvt || ios);
  function install() {
    const el = document.getElementById("instbar"), menu = document.getElementById("instBtn");
    if (menu) menu.hidden = !can();
    const show = can() && !closed && !!last;
    if (show && !el.innerHTML) {
      el.innerHTML = `<div class="instbar__txt"><b>Thêm vào màn hình chính</b><span>Mở như một ứng dụng.</span></div>
        <button type="button" class="btn btn--primary btn--sm" id="instGo">${ios ? "Cách cài" : "Cài đặt"}</button><button type="button" class="instbar__x" id="instX" aria-label="Đóng">×</button>`;
      el.querySelector("#instGo").addEventListener("click", start);
      el.querySelector("#instX").addEventListener("click", () => { closed = true; try { localStorage.setItem(KEY, String(Date.now() + 30 * 864e5)); } catch (e) { /* ignore */ } install(); });
    }
    el.hidden = !show; document.body.classList.toggle("has-inst", show);
  }
  async function start() {
    if (promptEvt) { const p = promptEvt; promptEvt = null; p.prompt(); try { await p.userChoice; } catch (e) { /* closed */ } install(); return; }
    window.PTR_NAV.help(`<h2 class="modal__title" id="modalTitle">Thêm vào màn hình chính</h2>
      <ol class="inststeps"><li>Mở trang này bằng <b>trình duyệt khác</b> (không mở trong Zalo).</li><li>Bấm nút <b>Chia sẻ</b> (ô vuông có mũi tên lên).</li><li>Chọn <b>Thêm vào MH chính</b>, rồi bấm <b>Thêm</b>.</li></ol>
      <p class="hint">Lần đầu mở từ màn hình chính, bạn cần đăng nhập lại một lần.</p>
      <div class="modal__actions"><button class="btn btn--primary" type="button" data-close>Đã hiểu</button></div>`);
  }
  window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); promptEvt = e; install(); });
  window.addEventListener("appinstalled", () => { promptEvt = null; closed = true; install(); });

  // typing on a phone: the bars at the bottom step aside so the keyboard doesn't push them over the form
  const typing = t => t && t.matches && t.matches('textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="file"]):not([type="range"])');
  let typeT = 0;
  document.addEventListener("focusin", e => {
    if (!typing(e.target)) return;
    document.body.classList.add("is-typing");
    clearInterval(typeT);
    // checked on a timer: the tap that ends the typing lands first, and a field removed with its form fires no event
    typeT = setInterval(() => { if (!typing(document.activeElement)) { clearInterval(typeT); document.body.classList.remove("is-typing"); } }, 300);
  });

  window.PTR_NAV = { draw, clear, start, plan, help: () => {} };
})();
