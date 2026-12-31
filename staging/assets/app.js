/* ACFC Part-time Request 2.0 — web app (Supabase backend via assets/api.js) */
(function () {
  "use strict";
  const CFG = window.PTR_CONFIG || {};
  const DEMO = false;
  const app = document.getElementById("app");
  // STORAGE_PREFIX (config.js) keeps a second copy of the site on the same domain (/staging/) from reading the live site's session.
  const SP = CFG.STORAGE_PREFIX || "";
  const KEY_SESSION = SP + "ptr.session3", KEY_LAST = SP + "ptr.lastStore", KEY_LAST_NAME = SP + "ptr.lastName", KEY_META = SP + "ptr.meta1";

  // ---------------------------------------------------------------- helpers
  const pad = n => String(n).padStart(2, "0");
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const toDate = iso => { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d); };
  const isoOf = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const DOW = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
  const DOW_FULL = ["Chủ Nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
  const dm = iso => iso.slice(8, 10) + "/" + iso.slice(5, 7);
  const dowDm = iso => DOW[toDate(iso).getDay()] + " " + dm(iso);
  const monthLabel = ym => "Tháng " + Number(ym.slice(5, 7)) + ", " + ym.slice(0, 4);
  const sum = obj => Object.values(obj).reduce((a, b) => a + (Number(b) || 0), 0);
  const toMin = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const TIMES = Array.from({ length: 48 }, (_, i) => pad(Math.floor(i / 2)) + ":" + (i % 2 ? "30" : "00"));
  function durationText(s, e) {
    if (!s || !e || s === e) return "";
    let m = toMin(e) - toMin(s); const night = m <= 0; if (night) m += 1440;
    return `${Math.floor(m / 60)} giờ${m % 60 ? " " + (m % 60) + " phút" : ""}${night ? " · qua đêm" : ""}`;
  }
  const nextDay = iso => { const d = toDate(iso); d.setDate(d.getDate() + 1); return isoOf(d); };
  const shiftLabel = (s, e) => s && e ? `${s} – ${e}` : "Chưa chọn ca";

  // ---------------------------------------------------------------- state
  const state = { meta: null, session: null, list: null, listLoading: false, tab: "new", draft: null, showAll: false, counts: null, hr: null, admin: null };

  function newDraft() {
    return { type: "normal", eventId: null, position: "", start: "", end: "", note: "", reason: "", urgentReason: "", stores: [], days: {}, month: state.meta.firstDate.slice(0, 7), focus: null, defaultHc: 1 };
  }

  // ---------------------------------------------------------------- API
  async function api(action, payload) {
    const body = Object.assign({ action }, payload || {});
    let res;
    try { res = await window.PTR_API.call(body); }
    catch (err) { res = { ok: false, error: "Không kết nối được máy chủ. Kiểm tra mạng và thử lại." }; }
    if (res && res.relogin && action !== "login") { logout(true); toast(res.error, true); }
    return res || { ok: false, error: "Không có phản hồi." };
  }

  // ---------------------------------------------------------------- session
  function loadSession() {
    try { const s = JSON.parse(window.PTR_STORE.getItem(KEY_SESSION) || "null"); if (s && s.exp > Date.now() && s.session) return s; } catch (e) { /* ignore */ }
    return null;
  }
  function saveSession(s) { try { window.PTR_STORE.setItem(KEY_SESSION, JSON.stringify(s)); } catch (e) { /* private mode */ } }
  function logout(silent) {
    if (state.session) window.PTR_API.call({ action: "logout" });
    state.session = null; state.list = null; state.draft = null; state.ta = null; state.dash = null; state.taTab = null; state.backdate = null;
    state.counts = null; window.PTR_NOTIF.clear(); state.hr = null; state.admin = null; window.PTR_HC.reset(); window.PTR_ATT.reset(); clearInterval(state.pollTimer);
    if (state.publicMeta) state.meta = state.publicMeta;
    try { window.PTR_STORE.removeItem(KEY_SESSION); } catch (e) { /* ignore */ }
    document.getElementById("storeChip").hidden = true; document.body.classList.remove("is-auth");
    renderLogin();
    if (!silent) toast("Đã đăng xuất.");
  }

  // ---------------------------------------------------------------- UI bits
  let toastTimer;
  function toast(msg, isErr) {
    const t = document.getElementById("toast");
    t.textContent = msg; t.classList.toggle("is-err", !!isErr); t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, isErr ? 6500 : 3500);
  }
  function openModal(html, wide) {
    const m = document.getElementById("modal");
    document.getElementById("modalBody").innerHTML = html;
    m.classList.toggle("modal--wide", !!wide); m.hidden = false; document.body.style.overflow = "hidden";
    return document.getElementById("modalBody");
  }
  // scrollbars on table boxes show only while scrolling (style.css .tscroll / .is-scrolling)
  document.addEventListener("scroll", e => {
    const t = e.target; if (!t || !t.classList || !(t.classList.contains("tscroll") || t.classList.contains("tablecard"))) return;
    t.classList.add("is-scrolling"); clearTimeout(t._sbT); t._sbT = setTimeout(() => t.classList.remove("is-scrolling"), 900);
  }, true);
  function closeModal() { document.getElementById("modal").hidden = true; document.body.style.overflow = ""; }
  document.getElementById("modal").addEventListener("click", e => { if (e.target.hasAttribute("data-close")) closeModal(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !document.getElementById("modal").hidden) closeModal(); });
  let lastBusy = null;   // ev.currentTarget is null after an await, so remember the button we disabled
  function busy(btn, on, label) {
    if (!btn && !on) btn = lastBusy;
    if (!btn) return;
    if (on) lastBusy = btn; else if (btn === lastBusy) lastBusy = null;
    if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<span class="spinner"></span> ${label || "Đang xử lý…"}`; }
    else { btn.disabled = false; if (btn.dataset.label) btn.innerHTML = btn.dataset.label; }
  }
  const stepperHTML = (val, min, max, attr) =>
    `<div class="stepper" ${attr}><button type="button" data-step="-1" aria-label="Bớt 1" ${val <= min ? "disabled" : ""}>−</button>` +
    `<output>${val}</output><button type="button" data-step="1" aria-label="Thêm 1" ${val >= max ? "disabled" : ""}>+</button></div>`;

  // ---------------------------------------------------------------- calendar (shared: new request + edit)
  /**
   * model: { days, month, focus, defaultHc, first, last, today, editMode, original, info(iso)->{filled,total} }
   * Past days (< today) are locked. In edit mode, past days of the request are shown but cannot change.
   */
  function Calendar(root, model, onChange) {
    const maxHc = state.meta.maxHc || 10;
    // Day cap per request (Admin ▸ Cài đặt ▸ max_days_per_ticket); the TA picker (simple mode) has none.
    const maxDays = model.simple ? 0 : (model.maxDays !== undefined ? model.maxDays : state.meta.maxDays || 0);
    const nSel = () => Object.keys(model.days).filter(k => model.days[k] > 0).length;
    const room = () => maxDays ? maxDays - nSel() : Infinity;
    const capMsg = () => `Cửa hàng chỉ được chọn tối đa ${maxDays} ngày cho mỗi yêu cầu.`;
    const months = () => {
      const out = []; let d = toDate(model.first.slice(0, 7) + "-01"); const end = toDate(model.last.slice(0, 7) + "-01");
      while (d <= end) { out.push(isoOf(d).slice(0, 7)); d = new Date(d.getFullYear(), d.getMonth() + 1, 1); }
      return out;
    };
    const editable = iso => model.can ? model.can(iso) : iso >= (model.minDay || model.today) && iso >= model.first && iso <= model.last;

    function render() {
      const ms = months(); if (ms.indexOf(model.month) < 0) model.month = ms[0];
      const mi = ms.indexOf(model.month);
      const first = toDate(model.month + "-01");
      const lead = (first.getDay() + 6) % 7;   // Monday-first
      const nDays = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
      let cells = "";
      for (let i = 0; i < lead; i++) cells += `<button class="day is-empty" tabindex="-1" aria-hidden="true"></button>`;
      for (let d = 1; d <= nDays; d++) {
        const iso = model.month + "-" + pad(d);
        const hc = model.days[iso] || 0;
        const can = editable(iso);
        const past = iso < model.today;
        const locked = !can && model.editMode && hc > 0 && past;
        const back = can && past && !model.simple;   // backdate day
        const info = model.info ? model.info(iso) : null;
        const capped = can && !hc && maxDays && room() <= 0;   // 15 days chosen: no more new days
        const cls = ["day", hc ? "is-on" : "", back ? "is-back" : "", capped ? "is-capped" : "", iso === model.today ? "is-today" : "", model.focus === iso ? "is-focus" : "", locked ? "is-locked" : "", model.cls ? model.cls(iso) : ""].join(" ");
        const label = `${DOW_FULL[toDate(iso).getDay()]} ${dm(iso)}${hc ? ", " + hc + " người" : ""}${info && info.filled ? ", đã xếp " + info.filled : ""}`;
        cells += `<button type="button" class="${cls}" data-day="${iso}" ${(can && !capped) || locked ? "" : "disabled"} ${locked ? 'aria-disabled="true"' : ""} aria-pressed="${hc ? "true" : "false"}" aria-label="${label}">` +
          (model.simple ? `${d}${model.badge && model.badge(iso) ? `<span class="day__hc">${model.badge(iso)}</span>` : ""}`
            : `${d}${hc ? `<span class="day__hc">×${hc}</span>` : ""}${info && info.filled ? '<span class="day__dot"></span>' : ""}`) + `</button>`;
      }
      const dows = [1, 2, 3, 4, 5, 6, 0].map(i => `<button type="button" class="cal__dow ${i === 0 || i === 6 ? "is-weekend" : ""}" data-dow="${i}" title="Chọn / bỏ mọi ${DOW_FULL[i]} trong tháng">${DOW[i]}</button>`).join("");
      const f = model.focus && model.days[model.focus] ? model.focus : null;
      const fInfo = f && model.info ? model.info(f) : null;
      if (model.simple) {
        root.innerHTML = `
        <div class="cal__nav">
          <button type="button" class="iconbtn" data-nav="-1" ${mi <= 0 ? "disabled" : ""} aria-label="Tháng trước">‹</button>
          <div class="cal__month">${monthLabel(model.month)}</div>
          <button type="button" class="iconbtn" data-nav="1" ${mi >= ms.length - 1 ? "disabled" : ""} aria-label="Tháng sau">›</button>
        </div>
        <div class="cal__grid">${dows}${cells}</div>
        <div class="hint" style="margin-top:10px">${model.hint || "Chạm hoặc <b>vuốt</b> qua các ngày để chọn / bỏ."}</div>
        ${model.legendHTML ? `<div class="legend">${model.legendHTML}</div>` : ""}`;
        return;
      }
      root.innerHTML = `
        <div class="defaulthc">
          <div><div style="font-weight:600;font-size:14px">Số người mỗi ngày</div><div class="hint">Dùng khi chọn thêm ngày mới</div></div>
          <div style="display:flex;align-items:center;gap:10px">${stepperHTML(model.defaultHc, 1, maxHc, 'data-role="default"')}
          ${Object.keys(model.days).some(k => editable(k)) ? '<button type="button" class="linkbtn" data-act="apply-all">Áp dụng cho ngày đã chọn</button>' : ""}</div>
        </div>
        <div class="cal__nav">
          <button type="button" class="iconbtn" data-nav="-1" ${mi <= 0 ? "disabled" : ""} aria-label="Tháng trước">‹</button>
          <div class="cal__month">${monthLabel(model.month)}</div>
          <button type="button" class="iconbtn" data-nav="1" ${mi >= ms.length - 1 ? "disabled" : ""} aria-label="Tháng sau">›</button>
        </div>
        <div class="cal__grid">${dows}${cells}</div>
        ${f ? `<div class="dayedit">
            <div class="dayedit__label">${DOW_FULL[toDate(f).getDay()]}, ${dm(f)}${fInfo && fInfo.filled ? ` <span class="hint">· đã xếp ${fInfo.filled} người</span>` : ""}</div>
            <div class="dayedit__actions">${stepperHTML(model.days[f], 1, maxHc, 'data-role="focus"')}
              <button type="button" class="btn btn--ghost btn--sm" data-act="unselect">Bỏ ngày</button></div>
          </div>` : `<div class="hint" style="margin-top:10px"><b>Vuốt</b> qua nhiều ngày để chọn liền (vuốt từ ngày đã chọn để bỏ). Chạm 1 ngày để chọn, chạm lại để chỉnh số người, lần thứ ba để bỏ. Chạm “T2…CN” để chọn cả cột.</div>`}
        <div class="cal__quick">
          <button type="button" class="btn btn--ghost btn--sm" data-quick="weekend" ${room() <= 0 ? "disabled" : ""}>+ T7 & CN tháng này</button>
          <button type="button" class="btn btn--ghost btn--sm" data-quick="weekday" ${room() <= 0 ? "disabled" : ""}>+ T2–T6 tháng này</button>
          <button type="button" class="btn btn--ghost btn--sm" data-quick="all" ${room() <= 0 ? "disabled" : ""}>+ Cả tháng</button>
          <button type="button" class="btn btn--ghost btn--sm" data-quick="clear">Xóa tháng này</button>
        </div>
        ${maxDays && nSel() >= maxDays ? `<div class="notice ${nSel() > maxDays ? "notice--err" : "notice--warn"}" id="capNotice" style="margin-top:10px"><span class="notice__icon">⚠</span><div>${nSel() > maxDays
            ? `Đang chọn <b>${nSel()}</b> ngày, vượt mức tối đa <b>${maxDays}</b> ngày cho một yêu cầu. Vui lòng bỏ bớt ngày.` : capMsg()}</div></div>` : ""}
        <div class="legend">${maxDays ? `<span class="calcount${nSel() >= maxDays ? " is-full" : ""}">Đã chọn <b>${nSel()}/${maxDays}</b> ngày</span>` : ""}<span><i style="background:var(--wine)"></i>Đã chọn (×số người)</span>${model.minDay && model.minDay < model.today ? '<span><i style="background:var(--back)"></i>Ngày đã qua (backdate)</span>' : ""}${model.info ? '<span><i style="background:var(--ok);border-radius:50%"></i>Đã có người được xếp</span>' : ""}${model.editMode ? '<span><i style="background:#B79199"></i>Ngày đã qua (không sửa)</span>' : ""}</div>`;
    }

    function monthDays() {
      const first = toDate(model.month + "-01"); const n = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
      return Array.from({ length: n }, (_, i) => model.month + "-" + pad(i + 1)).filter(iso => editable(iso) && iso >= model.today);   // shortcuts never add backdate days
    }
    function setDays(list, on) {
      let capped = false;
      list.slice().sort().forEach(iso => {
        if (!on) { delete model.days[iso]; return; }
        if (model.days[iso]) return;
        if (room() <= 0) { capped = true; return; }
        model.days[iso] = model.defaultHc;
      });
      return capped;
    }

    function tapDay(iso) {
      if (model.simple) { if (model.days[iso]) delete model.days[iso]; else model.days[iso] = 1; return; }
      if (!model.days[iso]) { if (room() <= 0) { toast(capMsg(), true); return; } model.days[iso] = model.defaultHc; model.focus = iso; }
      else if (model.focus !== iso) model.focus = iso;
      else { delete model.days[iso]; model.focus = null; }
    }
    // ---- swipe / drag across days to select or unselect many at once (touch + mouse) ----
    // Start on an unselected day = add every day you pass over; start on a selected day = remove them.
    let drag = null, suppressClick = false;
    const cellAt = (x, y) => {
      const el = document.elementFromPoint(x, y);
      const b = el && el.closest ? el.closest(".day[data-day]") : null;
      return b && root.contains(b) && editable(b.dataset.day) ? b : null;
    };
    const paint = b => {
      const iso = b.dataset.day; if (drag.seen.has(iso)) return; drag.seen.add(iso);
      if (drag.mode === "add") { if (!model.days[iso]) { if (room() <= 0) { drag.capped = true; return; } model.days[iso] = model.defaultHc; } } else delete model.days[iso];
      const hc = model.days[iso] || 0;
      b.classList.toggle("is-on", !!hc); b.setAttribute("aria-pressed", hc ? "true" : "false");
      const old = b.querySelector(".day__hc"); if (old) old.remove();
      if (hc) { const sp = document.createElement("span"); sp.className = "day__hc"; sp.textContent = "×" + hc; b.insertBefore(sp, b.querySelector(".day__dot")); }
    };
    root.addEventListener("pointerdown", e => {
      if (e.button) return;
      const b = e.target.closest(".day[data-day]"); if (!b || !editable(b.dataset.day)) return;
      drag = { start: b, mode: model.days[b.dataset.day] ? "remove" : "add", seen: new Set(), active: false, x: e.clientX, y: e.clientY, id: e.pointerId };
    });
    root.addEventListener("pointermove", e => {
      if (!drag || e.pointerId !== drag.id) return;
      const b = cellAt(e.clientX, e.clientY);
      if (!drag.active) {
        if (!b || b === drag.start) return;            // still on the first day: it's a tap
        drag.active = true; root.classList.add("is-painting"); paint(drag.start);
      }
      const steps = Math.max(1, Math.ceil(Math.hypot(e.clientX - drag.x, e.clientY - drag.y) / 8));   // fast swipes: fill the gap
      for (let i = 1; i <= steps; i++) { const c = cellAt(drag.x + (e.clientX - drag.x) * i / steps, drag.y + (e.clientY - drag.y) * i / steps); if (c) paint(c); }
      drag.x = e.clientX; drag.y = e.clientY;
      e.preventDefault();
    });
    const endDrag = e => {
      if (!drag) return;
      const n = drag.seen.size, mode = drag.mode, active = drag.active, start = drag.start, capped = drag.capped;
      drag = null; root.classList.remove("is-painting");
      if (!active) {
        // A tap. Handle it here: mobile browsers don't always send "click" after touch gestures.
        if (e && e.type === "pointerup" && cellAt(e.clientX, e.clientY) === start) {
          suppressClick = start.dataset.day; setTimeout(() => { suppressClick = false; }, 400);
          tapDay(start.dataset.day); render(); onChange && onChange();
        }
        return;
      }
      suppressClick = true; setTimeout(() => { suppressClick = false; }, 80);
      if (model.focus && !model.days[model.focus]) model.focus = null;
      render(); onChange && onChange();
      if (capped) toast(capMsg(), true); else toast((mode === "add" ? "Đã chọn " : "Đã bỏ ") + n + " ngày");
    };
    root.addEventListener("pointerup", endDrag);
    root.addEventListener("pointercancel", endDrag);
    root.addEventListener("lostpointercapture", endDrag);

    root.addEventListener("click", e => {
      const t = e.target.closest("button");
      if (!t || t.disabled || !root.contains(t) || suppressClick === true || (suppressClick && t.dataset.day === suppressClick)) return;
      if (t.dataset.day) {
        if (!editable(t.dataset.day)) { toast("Ngày đã qua không thể sửa."); return; }
        tapDay(t.dataset.day);   // keyboard (Enter / Space); pointer taps are handled on pointerup
      } else if (t.dataset.dow) {
        const dow = Number(t.dataset.dow); const list = monthDays().filter(iso => toDate(iso).getDay() === dow);
        if (setDays(list, !list.every(iso => model.days[iso]))) setTimeout(() => toast(capMsg(), true), 0); model.focus = null;
      } else if (t.dataset.nav) {
        const ms = months(); model.month = ms[Math.min(ms.length - 1, Math.max(0, ms.indexOf(model.month) + Number(t.dataset.nav)))];
      } else if (t.dataset.quick) {
        const q = t.dataset.quick, list = monthDays();
        if (q === "clear") setDays(list, false);
        else if (setDays(list.filter(iso => { const w = toDate(iso).getDay(); return q === "all" || (q === "weekend" ? (w === 0 || w === 6) : (w >= 1 && w <= 5)); }), true)) setTimeout(() => toast(capMsg(), true), 0);
        model.focus = null;
      } else if (t.dataset.step) {
        const role = t.parentElement.dataset.role; const step = Number(t.dataset.step);
        if (role === "default") model.defaultHc = Math.min(maxHc, Math.max(1, model.defaultHc + step));
        if (role === "focus" && model.focus) model.days[model.focus] = Math.min(maxHc, Math.max(1, model.days[model.focus] + step));
      } else if (t.dataset.act === "unselect") { delete model.days[model.focus]; model.focus = null; }
      else if (t.dataset.act === "apply-all") { Object.keys(model.days).filter(editable).forEach(k => { model.days[k] = model.defaultHc; }); }
      else return;
      render(); onChange && onChange();
    });
    render();
    return { render };
  }

  // ---------------------------------------------------------------- LOGIN
  const sess = () => state.session.session;
  const REQ_ROLES = ["store", "audit", "dept", "project"];
  const isRequester = () => REQ_ROLES.indexOf(sess().role) >= 0;
  const isAudit = () => sess().role === "audit";                // audit pool: chọn nhiều cửa hàng
  const isDept = () => sess().role === "dept";                  // Marketing: chọn 1 cửa hàng
  const isProject = () => sess().role === "project";            // Operations Project Team: Sale Project do HR tạo
  const isAdmin = () => sess().role === "admin";                // Admin: gửi yêu cầu thay cho bất kỳ cửa hàng nào
  const pickOne = () => isDept() || isAdmin();                  // chọn đúng 1 cửa hàng
  const pickStores = () => isAudit() || pickOne();
  const isSP = () => state.draft && state.draft.type === "sale_project";
  const scopeOf = () => isSP() ? "sale_project" : isAudit() ? "audit" : isDept() ? "marketing" : "store";
  const reasonsFor = scope => (state.meta.reasons || []).filter(r => r.scope === "all" || r.scope === (scope || scopeOf()));
  const ROLE_LABEL = { admin: "Admin", manager: "Manager", hrbp: "HRBP", ta_lead: "TA Lead", ta: "TA", cb_lead: "C&B Lead", cb: "C&B", store: "Cửa hàng", audit: "Finance / Audit", dept: "Bộ phận", project: "Sale Project · Project Team" };
  const hasRole = (...r) => r.indexOf(sess().role) >= 0;
  const STATE_LABEL = { pending: "Chờ HRBP duyệt", approved: "Đã duyệt", rejected: "Từ chối", cancelled: "Đã hủy", expired: "Hết hạn" };
  // virtual brands for TA assignment: which request types a row covers (the split of Sale Project by position is in private.ticket_group, 0027)
  const VBRANDS = { OFFICE: ["audit", "marketing", "sale_project"], STORE: ["sale_project"] };
  const VBRAND_LABEL = { OFFICE: "OFFICE · Audit, Marketing, Sale Project (Project Team)", STORE: "STORE · Sale Project (Cashier…)" };
  const TYPE_LABEL = { store: "Cửa hàng", audit: "Audit", marketing: "Marketing", sale_project: "Sale Project" };
  const reasonObj = name => (state.meta.reasons || []).find(r => r.reason === name);
  const ICON_STORE = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l1.5-5h15L21 9"/><path d="M3 9h18v1.5a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z"/><path d="M5 13v7h14v-7"/><path d="M10 20v-4h4v4"/></svg>';
 const ICON_DEPT = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M3 13h18"/></svg>';

  const ICON_MAIL = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 7l8.5 6 8.5-6"/></svg>';

  // the address comes from Admin ▸ Cài đặt (hr_contact); an e-mail in it becomes a link
  function contactHTML(m) {
    const c = String(m.hrContact || CFG.HR_CONTACT || ""), e = (/[^\s<>"·]+@[^\s<>"·]+/.exec(c) || [])[0];
    return "Liên hệ team HR để được hỗ trợ" + (e ? `<br><a href="mailto:${esc(e)}">${esc(e)}</a>` : c ? "<br>" + esc(c) : "");
  }
  // two ways in: a store (store + PIN) or a person (company e-mail + password); the role decides which screens open
  // Temporary (0037, switches in Admin ▸ Cài đặt): split_login = stores here, e-mail accounts at /hr/; store_no_pin = no PIN to open a store.
  const HR_ENTRY = window.PTR_ENTRY === "hr";
  // on the split set-up each person stays on their own address; true = the page is being left
  function toOwnEntry() {
    if (!state.session || !(state.publicMeta || state.meta || {}).splitLogin) return false;
    const store = sess().role === "store"; if (store !== HR_ENTRY) return false;
    location.replace(store ? "./" : "hr/"); return true;                 // relative to the site root on both pages (hr/ has a <base>)
  }
  function renderLogin(group) {
    const m = state.meta, split = HR_ENTRY || !!m.splitLogin;
    if (split) group = HR_ENTRY ? "mail" : "store";
    window.PTR_NAV.clear();
    if (!group) {
      const card = (g, icon, title, sub) => `<button type="button" class="group" data-group="${g}">
            <span class="group__icon">${icon}</span>
            <span class="group__txt"><span class="group__title">${title}</span><span class="group__sub">${sub}</span></span>
            <span class="group__go" aria-hidden="true">›</span></button>`;
      app.innerHTML = `
      <section class="login"><div class="card login__card">
        <img src="assets/acfc-logo.svg" alt="ACFC" class="login__logo">
        <h1 class="login__title">Yêu cầu nhân sự Part-time</h1>
        <p class="page-sub">Chọn cách đăng nhập</p>
        <div class="groups">
          ${card("store", ICON_STORE, "Cửa hàng", "Chọn cửa hàng và nhập mã PIN")}
          ${card("mail", ICON_MAIL, "Email công ty", "HR, Marketing, Finance / Audit, Project Team")}
        </div>
        <p class="login__foot">${contactHTML(m)}</p>
      </div></section>`;
      app.querySelectorAll("[data-group]").forEach(b => b.addEventListener("click", () => renderLogin(b.dataset.group)));
      return;
    }
    const mail = group === "mail", noPin = !mail && !!m.storeNoPin;
    let last = ""; try { last = localStorage.getItem(mail ? KEY_LAST_NAME : KEY_LAST) || ""; } catch (x) { /* storage blocked */ }
    const lastRow = m.stores.find(s => s[2] === last);
    const brands = [...new Set(m.stores.map(s => s[0]))].sort();
    app.innerHTML = `
      <section class="login">
        <form class="card login__card" id="loginForm" autocomplete="off" novalidate>
          ${split ? `<img src="assets/acfc-logo.svg" alt="ACFC" class="login__logo">` : `<button type="button" class="linkbtn" id="backGroup" style="margin-bottom:14px">‹ Quay lại</button>`}
          <div class="grouphead"><span class="group__icon">${mail ? ICON_MAIL : ICON_STORE}</span>
            <div><h1 class="login__title" style="margin:0">${mail ? "Đăng nhập bằng email" : noPin ? "Yêu cầu nhân sự Part‑time" : "Đăng nhập cửa hàng"}</h1>
            ${mail ? "" : `<p class="page-sub" style="margin:0">${noPin ? "Chọn cửa hàng của bạn" : "Chọn cửa hàng và nhập mã PIN"}</p>`}</div></div>
          ${mail ? `
          <label class="field"><span class="field__label">Email công ty <span class="en">· Company email</span></span>
            <input class="input" id="fAcc" type="email" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" value="${esc(last)}" placeholder="ten.ho@acfc.com.vn"></label>
          <label class="field"><span class="field__label">Mật khẩu <span class="en">· Password</span></span>
            <input class="input" id="fPw" type="password" autocomplete="current-password"></label>` : `
          <label class="field"><span class="field__label">Nhãn hàng <span class="en">· Brand</span></span>
            <select class="select" id="fBrand" required><option value="">Chọn nhãn hàng</option>
            ${brands.map(b => `<option value="${esc(b)}">${esc(b)}${m.brandNames[b] && m.brandNames[b] !== b ? " · " + esc(m.brandNames[b]) : ""}</option>`).join("")}</select></label>
          <label class="field"><span class="field__label">Tỉnh/ Thành phố <span class="en">· City</span></span>
            <select class="select" id="fCity" disabled><option value="">Chọn tỉnh / thành</option></select></label>
          <label class="field"><span class="field__label">Cửa hàng <span class="en">· Store</span></span>
            <select class="select" id="fStore" disabled><option value="">Chọn cửa hàng</option></select></label>`}
          ${mail || noPin ? "" : `<label class="field"><span class="field__label">Mã PIN <span class="en">· 6 kí tự</span></span>
            <input class="input pin" id="fPin" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="one-time-code" placeholder="••••••"></label>`}
          ${noPin ? "" : `<label class="check keep"><input type="checkbox" id="fKeep" ${window.PTR_STORE.keep ? "checked" : ""}> <span>Duy trì đăng nhập</span></label>`}
          <div id="loginErr" class="notice notice--err" hidden></div>
          <button class="btn btn--primary btn--block" id="loginBtn" type="submit" style="margin-top:8px">${noPin ? "Tạo Yêu cầu Part-time" : "Đăng nhập"}</button>
          ${noPin ? "" : `<p class="login__foot"><button type="button" class="linkbtn" id="forgotBtn">Quên ${mail ? "mật khẩu" : "mã PIN"}?</button> Admin sẽ đặt lại cho bạn.<br>${contactHTML(m)}</p>`}
        </form>
      </section>`;
    const back = document.getElementById("backGroup"); back && back.addEventListener("click", () => renderLogin());
    const fg = document.getElementById("forgotBtn"); fg && fg.addEventListener("click", () => openForgot(mail ? "email" : "store",
      mail ? document.getElementById("fAcc").value.trim() : (document.getElementById("fStore") || {}).value || ""));
    let fS = null;
    if (!mail) {
      const fB = document.getElementById("fBrand"), fC = document.getElementById("fCity"); fS = document.getElementById("fStore");
      const fillStore = () => {
        const stores = m.stores.filter(s => s[0] === fB.value && s[1] === fC.value).map(s => s[2]).sort();
        fS.innerHTML = `<option value="">Chọn cửa hàng</option>` + stores.map(s => `<option>${esc(s)}</option>`).join("");
        fS.disabled = !fC.value; if (stores.length === 1) fS.value = stores[0];
      };
      const fillCity = () => {
        const cities = [...new Set(m.stores.filter(s => s[0] === fB.value).map(s => s[1]))].sort((a, b) => a.localeCompare(b, "vi"));
        fC.innerHTML = `<option value="">Chọn tỉnh / thành</option>` + cities.map(c => `<option>${esc(c)}</option>`).join("");
        fC.disabled = !fB.value; if (cities.length === 1) fC.value = cities[0]; fillStore();
      };
      fB.addEventListener("change", fillCity); fC.addEventListener("change", fillStore);
      if (lastRow) { fB.value = lastRow[0]; fillCity(); fC.value = lastRow[1]; fillStore(); fS.value = lastRow[2]; }
    }
    document.getElementById("loginForm").addEventListener("input", () => { document.getElementById("loginErr").hidden = true; });
    document.getElementById("loginForm").addEventListener("submit", async e => {
      e.preventDefault();
      const err = document.getElementById("loginErr"); err.hidden = true;
      const pin = mail ? document.getElementById("fPw").value : noPin ? "" : document.getElementById("fPin").value.trim();
      const who = mail ? document.getElementById("fAcc").value.trim() : fS.value;
      if (!who) { err.textContent = mail ? "Vui lòng nhập email công ty." : "Vui lòng chọn đủ Thương hiệu, Tỉnh/ Thành và Cửa hàng."; err.hidden = false; return; }
      if (!noPin && (mail ? !pin : !/^\d{4,8}$/.test(pin))) { err.textContent = mail ? "Vui lòng nhập mật khẩu." : "Mã PIN gồm 6 ký tự"; err.hidden = false; return; }
      const btn = document.getElementById("loginBtn"); busy(btn, true, noPin ? "Đang mở…" : "Đang đăng nhập…");
      window.PTR_STORE.keep = noPin || document.getElementById("fKeep").checked;
      const res = await api("login", mail ? { role: "staff", account: who, password: pin } : { role: "store", store: who, pin, noPin });
      if (!res.ok) { busy(btn, false); err.textContent = res.error; err.hidden = false; return; }
      try { localStorage.setItem(mail ? KEY_LAST_NAME : KEY_LAST, who); } catch (x) { /* ignore */ }
      await afterLogin(res, pin);
      busy(btn, false);
    });
  }

  // ---- "Quên mã PIN / mật khẩu": asks Admin to reset; the answer is the same whether or not the account exists
  function openForgot(kind, who) {
    const what = kind === "email" ? "mật khẩu" : "mã PIN";
    const label = { store: "Cửa hàng", email: "Email công ty" }[kind];
    const body = openModal(`
      <h2 class="modal__title" id="modalTitle">Quên ${what}?</h2>
      <p class="hint" style="margin:0 0 12px">Yêu cầu sẽ được gửi tới Admin. Admin đặt lại ${what} tạm và gửi cho bạn qua kênh nội bộ (Zalo / Teams / điện thoại). Bạn sẽ phải đổi ${what} ở lần đăng nhập tiếp theo.</p>
      ${kind === "email" ? `<label class="field"><span class="field__label">${label} <span class="reqmark">*</span></span>
        <input class="input" id="fgWho" type="email" inputmode="email" autocapitalize="none" spellcheck="false" placeholder="ten.ho@acfc.com.vn" value="${esc(who)}"></label>`
        : who ? `<div class="field"><span class="field__label">${label}</span><div class="pickedbox"><b>${esc(who)}</b></div></div>`
        : `<div class="notice notice--warn"><span class="notice__icon">⚠</span><div>Vui lòng chọn Thương hiệu, Tỉnh/ Thành và Cửa hàng ở màn đăng nhập trước.</div></div>`}
      <label class="field" style="margin-top:12px"><span class="field__label">Ghi chú cho Admin <span class="en">· không bắt buộc</span></span>
        <input class="input" id="fgNote" maxlength="200"></label>
      <div id="fgMsg" class="notice" style="margin-top:12px" hidden></div>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Đóng</button>
        ${kind === "email" || who ? `<button class="btn btn--primary" type="button" id="fgGo">Gửi cho Admin</button>` : ""}</div>`);
    const go = body.querySelector("#fgGo"); if (!go) return;
    go.addEventListener("click", async () => {
      const msg = body.querySelector("#fgMsg"), w = kind === "email" ? body.querySelector("#fgWho").value.trim() : who;
      if (!w) { msg.className = "notice notice--err"; msg.textContent = "Vui lòng nhập email công ty."; msg.hidden = false; return; }
      busy(go, true, "Đang gửi…");
      const payload = { kind, note: body.querySelector("#fgNote").value }; payload[kind] = w;
      const res = await api("forgot", { payload });
      msg.className = "notice " + (res.ok ? "notice--ok" : "notice--err"); msg.innerHTML = `<span class="notice__icon">${res.ok ? "✓" : "!"}</span><div>${esc(res.ok ? res.message : res.error)}</div>`; msg.hidden = false;
      if (res.ok) go.remove(); else busy(go, false);
    });
  }

  async function afterLogin(res, typedSecret, tab) {
    state.session = { token: res.token, session: res.session, exp: Date.now() + (res.expiresInHours || 12) * 3600e3 - 60e3 };
    saveSession(state.session);
    if (toOwnEntry()) return;
    state.tab = isRequester() ? tab || "new" : null; state.draft = null; state.list = null; state.ta = null; state.dash = null; state.hr = null; state.admin = null;
    const m = await api("meta");
    if (m.ok && !m.public) state.meta = m;
    if (res.session.mustChange) { openPassword(true, typedSecret); return; }
    startApp();
  }
  // a refresh comes back to the same screen: remembered in this tab only, for this person (sessionStorage)
  const KEY_PLACE = (CFG.STORAGE_PREFIX || "") + "ptr.place";
  const placeUser = () => { const s = sess(); return [s.role, s.account || "", s.store || "", s.name || ""].join("|"); };
  window.addEventListener("pagehide", () => {
    try {
      if (!state.session || !document.getElementById("view")) { sessionStorage.removeItem(KEY_PLACE); return; }
      sessionStorage.setItem(KEY_PLACE, JSON.stringify({ u: placeUser(), tab: isRequester() ? state.tab : state.taTab, sec: (state.admin || {}).sec || "", att: window.PTR_ATT.place(), y: window.scrollY }));
    } catch (e) { /* storage blocked */ }
  });
  function restorePlace() {
    let p = null; try { p = JSON.parse(sessionStorage.getItem(KEY_PLACE) || "null"); sessionStorage.removeItem(KEY_PLACE); } catch (e) { /* ignore */ }
    if (!p || p.u !== placeUser() || !p.tab) return;
    if (isRequester()) state.tab = p.tab; else state.taTab = p.tab;
    if (p.sec && p.tab === "admin" && ADMIN_SECS.some(s => s[0] === p.sec)) state.admin = { sec: p.sec, roleF: "", data: null };
    window.PTR_ATT.place(p.att);
    if (p.y > 0) {                                                       // scroll back once the page is long enough again, unless the person moves first
      let n = 0, stop = false; const quit = () => { stop = true; };
      ["wheel", "touchstart", "keydown", "pointerdown"].forEach(e => window.addEventListener(e, quit, { once: true, passive: true }));
      const t = setInterval(() => {
        const far = document.documentElement.scrollHeight - window.innerHeight >= p.y;
        if (stop || ++n > 40) { clearInterval(t); return; }
        if (far) { window.scrollTo(0, p.y); clearInterval(t); }
      }, 150);
    }
  }
  // a store opened without its PIN: timesheets ask for it (the database refuses them anyway), then the same session goes on as a normal one
  function renderPinGate(view) {
    const n = (state.counts || {}).attLocked || 0;
    view.innerHTML = `<div class="listhead"><div><h1 class="page-title">Bảng công</h1><p class="page-sub" style="margin:0">${esc(sess().store)}</p></div></div>
      <form class="card pad formcol pingate" id="pgForm" novalidate>
        <p style="margin:0 0 12px">${n ? `Có <b>${n} bảng công</b> đang chờ cửa hàng kiểm tra. ` : ""}Bảng công có giờ làm và thông tin part-timer, vui lòng nhập <b>mã PIN</b> của cửa hàng để xem.</p>
        <label class="field"><span class="field__label">Mã PIN <span class="en">· 6 kí tự</span></span><input class="input pin" id="pgPin" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="one-time-code" placeholder="••••••"></label>
        <div id="pgErr" class="notice notice--err" hidden></div>
        <button class="btn btn--primary" id="pgGo" type="submit" style="margin-top:8px">Mở bảng công</button>
        <p class="hint" style="margin:12px 0 0"><button type="button" class="linkbtn" id="pgForgot">Quên mã PIN?</button> Admin sẽ đặt lại cho bạn.</p></form>`;
    view.querySelector("#pgForgot").addEventListener("click", () => openForgot("store", sess().store));
    view.querySelector("#pgForm").addEventListener("submit", async e => {
      e.preventDefault(); const err = view.querySelector("#pgErr"), pin = view.querySelector("#pgPin").value.trim(), go = view.querySelector("#pgGo"); err.hidden = true;
      if (!/^\d{4,8}$/.test(pin)) { err.textContent = "Mã PIN gồm 6 ký tự"; err.hidden = false; return; }
      busy(go, true, "Đang mở…"); const res = await api("login", { role: "store", store: sess().store, pin });
      if (!res.ok) { busy(go, false); err.textContent = res.error; err.hidden = false; return; }
      await afterLogin(res, pin, "att");
    });
  }
  function startApp() {
    document.getElementById("pwBtn").hidden = !!sess().noPin;
    // stores without PIN: one "Đổi Store" button instead of the account menu
    const swap = sess().role === "store" && !!(state.publicMeta || state.meta || {}).storeNoPin;
    document.getElementById("swapBtn").hidden = !swap; document.querySelector(".menuwrap").hidden = swap;
    renderMain();
    if (isRequester()) loadList();
    window.PTR_NOTIF.start(); pollCounts(); clearInterval(state.pollTimer);
    state.pollTimer = setInterval(pollCounts, (CFG.POLL_SECONDS || 60) * 1000);
  }

  // ---------------------------------------------------------------- MAIN
  function renderMain() {
    const s = sess();
    const atb = document.getElementById("atbar"); if (atb) atb.remove();
    document.getElementById("storeChip").hidden = false; document.body.classList.add("is-auth");
    if (!isRequester()) { renderHR(); return; }
    document.getElementById("chipBrand").textContent = isDept() ? "Marketing · " + (s.code || "MKT") : isAudit() ? "Finance / Audit" : isProject() ? "Project Team" : s.brand + " · " + s.city;
    document.getElementById("chipStore").textContent = s.role === "store" ? s.store : s.name;
    if (!state.draft) state.draft = newDraft();
    if (["new", "list", "att", "inbox", "notif"].indexOf(state.tab) < 0) state.tab = "new";
    app.innerHTML = `<div id="subnav"></div><div id="view"></div>`;
    drawNav();
    if (state.tab === "new") renderNew(); else if (state.tab === "inbox") renderInbox(document.getElementById("view")); else if (state.tab === "notif") window.PTR_NOTIF.page(document.getElementById("view"));
    else if (state.tab === "att" && s.noPin) renderPinGate(document.getElementById("view"));
    else if (state.tab === "att") window.PTR_ATT.render("att", document.getElementById("view")); else renderList();
  }

  // ---------------------------------------------------------------- NEW REQUEST
  function reasonChips(selected, attr) {
    const list = reasonsFor();
    if (!list.length) return `<div class="notice notice--warn"><span class="notice__icon">⚠</span><div>Chưa có lý do nào được bật cho loại yêu cầu này. Vui lòng báo Admin.</div></div>`;
    return `<div class="chips reasons" ${attr} role="radiogroup" aria-label="Lý do yêu cầu">${list.map(r =>
      `<button type="button" class="chip chip--reason" role="radio" data-reason="${esc(r.reason)}" aria-pressed="${r.reason === selected}" aria-checked="${r.reason === selected}">${esc(r.reason)}${r.noteRequired ? '<span class="chip__tag">· cần ghi chú</span>' : ""}</button>`).join("")}</div>`;
  }

  const groupBrands = () => (isDept() && Array.isArray(sess().brands) ? sess().brands : []);
  const pickable = () => { const g = groupBrands(); return g.length ? state.meta.stores.filter(s => g.indexOf(s[0]) >= 0) : state.meta.stores; };
  function storePickerHTML() {
    const cities = [...new Set(pickable().map(s => s[1]))].sort((a, b) => a.localeCompare(b, "vi"));
    const brands = [...new Set(pickable().map(s => s[0]))].sort();
    return `
      <div class="picked" id="picked"></div>
      <div class="pickbar">
        <input class="input" id="storeSearch" type="search" placeholder="Tìm cửa hàng / thương hiệu / TTTM…" autocomplete="off">
        ${pickOne() ? `<select class="select" id="storeBrand"><option value="">Tất cả brand</option>${brands.map(b => `<option>${esc(b)}</option>`).join("")}</select>` : ""}
        <select class="select" id="storeCity"><option value="">Tất cả tỉnh / thành</option>${cities.map(c => `<option>${esc(c)}</option>`).join("")}</select>
      </div>
      <div class="storelist" id="storeList" role="listbox" aria-multiselectable="${isAudit()}"></div>`;
  }

  const addDaysIso = (iso, n) => { const d = toDate(iso); d.setDate(d.getDate() + n); return isoOf(d); };
  const urgentUntil = () => addDaysIso(state.meta.today, state.meta.urgentDays || 2);
  const isUrgentDay = iso => iso <= urgentUntil();
  const activeEvent = () => isSP() ? (state.meta.events || []).find(e => String(e.id) === String(state.draft.eventId)) : null;
  function windowOf() {
    const m = state.meta, ev = activeEvent();
    if (!ev) return { first: m.firstDate, last: m.lastDate };
    return { first: ev.from > m.firstDate ? ev.from : m.firstDate, last: ev.to < m.lastDate ? ev.to : m.lastDate };
  }

  function renderNew() {
    const d = state.draft, m = state.meta, view = document.getElementById("view"), multi = pickStores();
    const events = isAudit() ? [] : (m.events || []), proj = isProject();
    if (proj) {
      d.type = "sale_project";
      if (d.eventId && !events.some(e => String(e.id) === String(d.eventId))) d.eventId = null;
      if (!d.eventId && events.length === 1) { d.eventId = String(events[0].id); const w0 = windowOf(); if (d.month < w0.first.slice(0, 7) || d.month > w0.last.slice(0, 7)) d.month = w0.first.slice(0, 7); }
      if (!events.length) {
        view.innerHTML = `<h1 class="page-title">Yêu cầu Part-time · Sale Project</h1>
          <div class="card empty"><div class="empty__icon">ⓘ</div><div>Chưa có Sale Project nào đang mở.<br><span class="hint">HR (HRBP / Manager) tạo và bật Sale Project trước, sau đó Project Team mới gửi yêu cầu được. Liên hệ ${esc(m.hrContact || CFG.HR_CONTACT || "HR")}.</span></div></div>`;
        return;
      }
    } else if (isSP() && !activeEvent()) { d.type = "normal"; d.eventId = null; }
    const used = state.list ? [...new Set(state.list.requests.filter(r => r.start && r.end).map(r => r.start + "-" + r.end))] : [];
    const quick = [...used.map(x => ({ v: x, used: true })), ...(m.quickShifts || []).filter(x => used.indexOf(x) < 0).map(x => ({ v: x }))].slice(0, 10);
    let n = 0; const step = () => `<span class="step">${++n}</span>`;
    const ro = reasonObj(d.reason), win = windowOf();
    view.innerHTML = `
      <h1 class="page-title">${proj ? "Yêu cầu Part-time · Sale Project" : isDept() ? "Yêu cầu Event Staff · Marketing" : isAudit() ? "Yêu cầu Part-time kiểm kê" : "Tạo yêu cầu Part-time"}</h1>
      <p class="page-sub">${proj ? "Chọn <b>Sale Project</b> do HR tạo, <b>vị trí</b>, ca làm và số người cho từng ngày (trong thời gian Sale Project)."
        : isAudit() ? "Chọn nhóm cửa hàng <b>cùng miền</b>, ca làm và <b>số người cho cả nhóm</b> mỗi ngày (người được xếp có thể chấm công ở bất kỳ cửa hàng nào trong nhóm)."
        : isDept() ? `Mỗi yêu cầu là 1 cửa hàng · 1 ca · vị trí <b>Event Staff</b>.${groupBrands().length ? ` Nhóm của bạn: <b>${esc(groupBrands().join(", "))}</b>.` : ""}`
        : isAdmin() ? "Gửi thay cho <b>1 cửa hàng bất kỳ</b>. Cửa hàng sẽ thấy yêu cầu này và nhận thông báo. Mỗi yêu cầu là <b>1 ca làm</b> với số người cần cho từng ngày."
        : "Mỗi yêu cầu là <b>1 ca làm</b> với số người cần cho từng ngày."} Yêu cầu sẽ được <b>HRBP duyệt</b> trước khi chuyển cho TA.</p>
      <div class="newreq">
        <div class="card">
          ${proj ? `<div class="section">
            <div class="section__head"><h2 class="section__title">${step()}Sale Project <span class="en">· Project</span></h2></div>
            <div class="spcards" id="spCards" role="radiogroup" aria-label="Sale Project">${events.map(e => `<button type="button" class="spcard" role="radio" data-event="${e.id}" aria-pressed="${String(d.eventId) === String(e.id)}" aria-checked="${String(d.eventId) === String(e.id)}">
              <span class="spcard__name">${esc(e.name)}</span><span class="spcard__meta">${dm(e.from)} – ${dm(e.to)}/${e.to.slice(0, 4)} · ${esc(e.city)}</span>
              <span class="spcard__loc">Địa điểm: <b>${esc(e.location)}</b></span></button>`).join("")}</div>
          </div>
          <div class="section">
            <div class="section__head"><h2 class="section__title">${step()}Vị trí <span class="en">· Position</span></h2></div>
            <div class="chips" id="posChips" role="radiogroup" aria-label="Vị trí">${(m.spPositions || []).map(x => `<button type="button" class="chip" role="radio" data-pos="${esc(x)}" aria-pressed="${d.position === x}" aria-checked="${d.position === x}">${esc(x)}</button>`).join("")}</div>
          </div>` : events.length ? `<div class="section">
            <div class="section__head"><h2 class="section__title">${step()}Loại yêu cầu <span class="en">· Type</span></h2></div>
            <div class="chips" id="typeChips">
              <button type="button" class="chip" data-type="normal" aria-pressed="${!isSP()}">${isDept() ? "Event Staff (thường)" : "Yêu cầu thường"}</button>
              ${events.map(e => `<button type="button" class="chip chip--event" data-type="sale_project" data-event="${e.id}" aria-pressed="${isSP() && String(d.eventId) === String(e.id)}">Sale Project · ${esc(e.name)} <span class="chip__tag">${dm(e.from)}–${dm(e.to)}</span></button>`).join("")}
            </div>
          </div>` : ""}
          ${multi ? `<div class="section">
            <div class="section__head"><h2 class="section__title">${step()}${isAudit() ? "Nhóm cửa hàng kiểm kê" : "Cửa hàng"} <span class="en">· ${isAudit() ? "Stores" : "Store"}</span></h2><span class="hint" id="pickCount"></span></div>
            ${storePickerHTML()}
          </div>` : ""}
          <div id="optBox"></div>
          <div class="section">
            <div class="section__head"><h2 class="section__title">${step()}Ca làm việc <span class="en">· Shift</span></h2></div>
            ${quick.length ? `<div class="chips-label">Chọn nhanh</div><div class="chips" id="quickShifts">${quick.map(q => {
              const [s, e] = q.v.split("-"); const on = d.start === s && d.end === e;
              return `<button type="button" class="chip" data-shift="${q.v}" aria-pressed="${on}">${s} – ${e}${q.used ? '<span class="chip__tag">· đã dùng</span>' : ""}</button>`; }).join("")}</div>` : ""}
            <div class="timepair">
              <label class="field" style="margin:0"><span class="field__label">Bắt đầu <span class="en">· Start</span></span>
                <select class="select" id="tStart"><option value="">--:--</option>${TIMES.map(t => `<option ${t === d.start ? "selected" : ""}>${t}</option>`).join("")}</select></label>
              <div class="timepair__arrow">→</div>
              <label class="field" style="margin:0"><span class="field__label">Kết thúc <span class="en">· End</span></span>
                <select class="select" id="tEnd"><option value="">--:--</option>${TIMES.map(t => `<option ${t === d.end ? "selected" : ""}>${t}</option>`).join("")}</select></label>
            </div>
            <div class="duration" id="duration"></div>
            <div id="dupNotice" style="margin-top:12px"></div>
          </div>
          <div class="section">
            <div class="section__head"><h2 class="section__title">${step()}Ngày & số người <span class="en">· Dates</span></h2>
              <span class="hint">Từ ${dm(win.first)} đến ${dm(win.last)}/${win.last.slice(0, 4)}</span></div>
            <div class="notice notice--info" style="margin-bottom:12px"><span class="notice__icon">ℹ</span><div>Chỉ đặt được <b>từ ngày mai</b> trở đi.
              Ngày đến hết <b>${dm(urgentUntil())}</b> là <span class="urgtag">GẤP</span> (cần ghi lý do gấp).</div></div>
            <div id="cal"></div>
            <div id="urgentBox"></div>
          </div>
          <div class="section">
            <div class="section__head"><h2 class="section__title">${step()}Lý do & ghi chú <span class="en">· Reason</span></h2></div>
            <div class="field__label">Lý do yêu cầu <span class="reqmark">* bắt buộc</span></div>
            ${reasonChips(d.reason, 'id="reasonChips"')}
            <label class="field" style="margin:14px 0 0"><span class="field__label">Ghi chú <span id="noteReq" class="${ro && ro.noteRequired ? "reqmark" : "en"}">${ro && ro.noteRequired ? "* bắt buộc với lý do này" : "· không bắt buộc"}</span></span>
              <textarea class="textarea" id="note" maxlength="200" placeholder="VD: Ca xoay, ưu tiên biết tiếng Anh, hỗ trợ kiểm kho…">${esc(d.note)}</textarea></label>
          </div>
        </div>
        <aside class="newreq__side"><div class="card summary" id="summary"></div></aside>
      </div>
      <div class="sumbar" id="sumbar"><div class="sumbar__in"><div class="sumbar__txt" id="sumbarTxt"></div>
        <button class="btn btn--primary" type="button" data-submit>Gửi yêu cầu</button></div></div>`;

    const refresh = () => { renderSummary(); renderDup(); renderUrgent(); };
    const spc = document.getElementById("spCards");
    spc && spc.addEventListener("click", e => {
      const b = e.target.closest("[data-event]"); if (!b) return;
      d.eventId = b.dataset.event; const w = windowOf();
      Object.keys(d.days).forEach(k => { if (k < w.first || k > w.last) delete d.days[k]; });
      d.month = w.first.slice(0, 7); renderNew();
    });
    const pc = document.getElementById("posChips");
    pc && pc.addEventListener("click", e => {
      const b = e.target.closest("[data-pos]"); if (!b) return;
      d.position = b.dataset.pos; pc.querySelectorAll("[data-pos]").forEach(x => { x.setAttribute("aria-pressed", x === b); x.setAttribute("aria-checked", x === b); }); renderSummary();
    });
    const tc = document.getElementById("typeChips");
    tc && tc.addEventListener("click", e => {
      const b = e.target.closest("[data-type]"); if (!b) return;
      d.type = b.dataset.type; d.eventId = b.dataset.event || null; d.reason = "";
      const w = windowOf(); Object.keys(d.days).forEach(k => { if (k < w.first || k > w.last) delete d.days[k]; });
      d.month = w.first.slice(0, 7); renderNew();
    });
    const qs = document.getElementById("quickShifts");
    qs && qs.addEventListener("click", e => {
      const b = e.target.closest("[data-shift]"); if (!b) return;
      const [s, en] = b.dataset.shift.split("-"); d.start = s; d.end = en;
      document.getElementById("tStart").value = s; document.getElementById("tEnd").value = en;
      qs.querySelectorAll("[data-shift]").forEach(x => x.setAttribute("aria-pressed", x === b)); refresh();
    });
    const onTime = () => {
      d.start = document.getElementById("tStart").value; d.end = document.getElementById("tEnd").value;
      qs && qs.querySelectorAll("[data-shift]").forEach(x => x.setAttribute("aria-pressed", x.dataset.shift === d.start + "-" + d.end)); refresh();
    };
    document.getElementById("tStart").addEventListener("change", onTime);
    document.getElementById("tEnd").addEventListener("change", onTime);
    document.getElementById("note").addEventListener("input", e => { d.note = e.target.value; renderSummary(); });
    const rc = document.getElementById("reasonChips");
    rc && rc.addEventListener("click", e => {
      const b = e.target.closest("[data-reason]"); if (!b) return;
      d.reason = b.dataset.reason;
      rc.querySelectorAll("[data-reason]").forEach(x => { x.setAttribute("aria-pressed", x === b); x.setAttribute("aria-checked", x === b); });
      const r = reasonObj(d.reason), nr = document.getElementById("noteReq");
      nr.className = r && r.noteRequired ? "reqmark" : "en"; nr.textContent = r && r.noteRequired ? "* bắt buộc với lý do này" : "· không bắt buộc";
      if (r && r.noteRequired) document.getElementById("note").focus();
      renderSummary();
    });
    if (multi) initStorePicker(refresh);
    Calendar(document.getElementById("cal"), Object.assign(d, { first: win.first, last: win.last, today: m.today, minDay: win.first, cls: iso => isUrgentDay(iso) && iso >= win.first ? "is-urgent" : "" }), refresh);
    view.querySelectorAll("[data-submit]").forEach(b => b.addEventListener("click", reviewSubmit));
    refresh();
  }

  function renderUrgent() {
    const d = state.draft, el = document.getElementById("urgentBox"); if (!el) return;
    const urg = Object.keys(d.days).filter(isUrgentDay).sort();
    if (!urg.length) { el.innerHTML = ""; return; }
    if (el.querySelector("#urgReason")) { el.querySelector("#urgDays").textContent = urg.map(dowDm).join(", "); return; }
    el.innerHTML = `<div class="notice notice--urgent" style="margin-top:12px"><span class="notice__icon">⚠</span><div style="flex:1">
      <b>Yêu cầu gấp</b> cho ngày <span id="urgDays">${urg.map(dowDm).join(", ")}</span>. HRBP và TA sẽ ưu tiên, nhưng có thể không kịp tìm người.
      <label class="field" style="margin:10px 0 0"><span class="field__label">Lý do gấp <span class="reqmark">* bắt buộc</span></span>
        <input class="input" id="urgReason" maxlength="150" placeholder="VD: Nhân viên nghỉ đột xuất" value="${esc(d.urgentReason)}"></label></div></div>`;
    el.querySelector("#urgReason").addEventListener("input", e => { d.urgentReason = e.target.value; renderSummary(); });
  }

  function initStorePicker(onChange) {
    const d = state.draft, single = pickOne(), max = single ? 1 : (state.meta.maxAuditStores || 30);
    const list = document.getElementById("storeList"), q = document.getElementById("storeSearch"), city = document.getElementById("storeCity"), brand = document.getElementById("storeBrand");
    const norm = s => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d").toLowerCase();
    const regionOf = name => { const s = state.meta.stores.find(x => x[2] === name); return s ? s[3] : ""; };
    const drawPicked = () => {
      const regions = [...new Set(d.stores.map(regionOf))];
      document.getElementById("pickCount").textContent = single ? "" : `Đã chọn ${d.stores.length}/${max}`;
      document.getElementById("picked").innerHTML = (d.stores.length
        ? d.stores.map(s => `<span class="pick">${esc(s)}<button type="button" data-unpick="${esc(s)}" aria-label="Bỏ ${esc(s)}">×</button></span>`).join("") + (d.stores.length > 1 ? `<button type="button" class="linkbtn" data-unpick-all>Bỏ hết</button>` : "")
        : `<span class="hint">${single ? "Chưa chọn cửa hàng. Lọc theo brand/ tỉnh và chọn 1 cửa hàng." : "Chưa chọn cửa hàng nào. Tìm và tick bên dưới."}</span>`) +
        (regions.length > 1 ? `<div class="notice notice--err" style="margin-top:8px;width:100%"><span class="notice__icon">!</span><div>Nhóm có cả miền Bắc và miền Nam. Vui lòng tách thành 2 yêu cầu (mỗi miền một yêu cầu).</div></div>` : "");
    };
    const drawList = () => {
      const t = norm(q.value.trim()), c = city.value, b = brand ? brand.value : "";
      const rows = pickable().filter(s => (!c || s[1] === c) && (!b || s[0] === b) && (!t || norm(s.join(" ") + " " + (state.meta.brandNames[s[0]] || "")).indexOf(t) >= 0))
        .sort((a, b2) => a[2].localeCompare(b2[2]));
      list.innerHTML = rows.length ? rows.map(s => {
        const on = d.stores.indexOf(s[2]) >= 0;
        return `<button type="button" class="storeopt" role="option" aria-selected="${on}" data-store="${esc(s[2])}">
          <span class="storeopt__box${single ? " is-radio" : ""}" aria-hidden="true">${on ? "✓" : ""}</span>
          <span><span class="storeopt__name">${esc(s[2])}</span><span class="storeopt__meta">${esc(s[0])} · ${esc(s[1])} · ${s[3] === "North" ? "miền Bắc" : "miền Nam"}</span></span></button>`; }).join("")
        : `<div class="hint" style="padding:12px">Không tìm thấy cửa hàng.</div>`;
    };
    const toggle = name => {
      const i = d.stores.indexOf(name);
      if (i >= 0) d.stores.splice(i, 1);
      else if (single) d.stores = [name];
      else if (d.stores.length >= max) { toast(`Tối đa ${max} cửa hàng mỗi lần gửi.`, true); return; }
      else d.stores.push(name);
      drawPicked(); drawList(); onChange();
    };
    list.addEventListener("click", e => { const b = e.target.closest("[data-store]"); if (b) toggle(b.dataset.store); });
    document.getElementById("picked").addEventListener("click", e => {
      const b = e.target.closest("[data-unpick]"); if (b) { toggle(b.dataset.unpick); return; }
      if (e.target.closest("[data-unpick-all]")) { d.stores = []; drawPicked(); drawList(); onChange(); }
    });
    q.addEventListener("input", drawList); city.addEventListener("change", drawList); brand && brand.addEventListener("change", drawList);
    drawPicked(); drawList();
  }

  function readiness() {
    const d = state.draft, r = reasonObj(d.reason);
    const miss = [];
    if (pickStores() && !d.stores.length) miss.push("cửa hàng");
    if (isProject() && !activeEvent()) miss.push("Sale Project");
    if (isProject() && !d.position) miss.push("vị trí");
    if (isAudit()) { const regs = new Set(d.stores.map(n => (state.meta.stores.find(x => x[2] === n) || [])[3])); if (regs.size > 1) miss.push("tách theo miền"); }
    if (!d.start || !d.end || d.start === d.end) miss.push("ca làm");
    if (!Object.keys(d.days).length) miss.push("ngày");
    if (Object.keys(d.days).some(isUrgentDay) && !d.urgentReason.trim()) miss.push("lý do gấp");
    if (!d.reason) miss.push("lý do");
    else if (r && r.noteRequired && !d.note.trim()) miss.push("ghi chú");
    return miss;
  }

  function renderSummary() {
    renderOpt();
    const d = state.draft, keys = Object.keys(d.days).sort(), per = sum(d.days), audit = isAudit();
    const dur = durationText(d.start, d.end), ev = activeEvent();
    document.getElementById("duration").innerHTML = dur ? `Thời lượng: <b>${dur}</b>` : (d.start && d.start === d.end ? '<span style="color:var(--err)">Giờ bắt đầu và kết thúc trùng nhau.</span>' : "");
    const miss = readiness(), ready = !miss.length, urg = keys.filter(isUrgentDay);
    const pills = keys.slice(0, 24).map(k => `<span class="datepill${isUrgentDay(k) ? " is-urgent" : ""}">${dowDm(k)}${d.days[k] > 1 ? ` <b>×${d.days[k]}</b>` : ""}</span>`).join("") + (keys.length > 24 ? `<span class="datepill">+${keys.length - 24} ngày</span>` : "");
    document.getElementById("summary").innerHTML = `
      <h3 class="summary__title">Tóm tắt yêu cầu</h3>
      <div class="summary__big">${per} <span style="font-size:15px;font-weight:600;color:var(--muted)">lượt người</span></div>
      ${ev ? `<div class="summary__line"><span>Loại</span><b>Sale Project · ${esc(ev.name)}</b></div>` : ""}
      ${isProject() ? `<div class="summary__line"><span>Địa điểm</span><b style="text-align:right">${ev ? esc(ev.location) + "<br>" + esc(ev.city) : "—"}</b></div>
      <div class="summary__line"><span>Vị trí</span><b>${d.position ? esc(d.position) : '<span style="color:var(--err)">Chưa chọn</span>'}</b></div>`
      : `<div class="summary__line"><span>${audit ? "Nhóm kiểm kê" : "Cửa hàng"}</span><b style="text-align:right">${pickStores() ? (d.stores.length ? (audit ? d.stores.length + " cửa hàng (pool)" : esc(d.stores[0])) : "—") : esc(sess().store)}</b></div>`}
      <div class="summary__line"><span>Ca</span><b>${shiftLabel(d.start, d.end)}</b></div>
      <div class="summary__line"><span>Số ngày</span><b>${keys.length}${urg.length ? ` <span class="urgtag">${urg.length} gấp</span>` : ""}</b></div>
      <div class="summary__line"><span>Lý do</span><b style="text-align:right">${d.reason ? esc(d.reason) : '<span style="color:var(--err)">Chưa chọn</span>'}</b></div>
      ${keys.length ? `<div class="summary__line"><span>Từ – đến</span><b>${dm(keys[0])} → ${dm(keys[keys.length - 1])}</b></div><div class="datelist">${pills}</div>` : ""}
      <button class="btn btn--primary btn--block" type="button" data-submit2 style="margin-top:16px" ${ready ? "" : "disabled"}>Gửi yêu cầu</button>
      <p class="hint" style="margin:10px 0 0">${ready ? "Yêu cầu Part-time cần HRBP duyệt trước khi chuyển cho TA tuyển và xếp ca." : "Còn thiếu: " + miss.join(", ") + "."}</p>`;
    document.querySelector("[data-submit2]").addEventListener("click", reviewSubmit);
    document.getElementById("sumbarTxt").innerHTML = `<b>${shiftLabel(d.start, d.end)}</b>${ready ? `${keys.length} ngày · ${per} lượt người` : "Còn thiếu: " + miss.join(", ")}`;
    document.querySelector("#sumbar [data-submit]").disabled = !ready;
  }

  // OWNDAYS stores choose Sales or Optician (0036): the hourly rate depends on it. Sales unless changed.
  const optBrand = name => { const s = ((state.meta || {}).stores || []).find(x => x[2] === name); return !!s && (state.meta.opticianBrands || []).indexOf(s[0]) >= 0; };
  const canOpt = () => !isDept() && !isAudit() && !isProject() && !isSP() && optBrand(pickStores() ? state.draft.stores[0] : sess().store);
  const optChips = on => `<div class="chips" role="radiogroup" aria-label="Vị trí">${[["", (state.meta.positions || {}).store || "Part-time Sales Staff"], ["Optician", "Optician"]].map(([v, l]) => `<button type="button" class="chip" role="radio" data-opt="${v}" aria-pressed="${on === v}" aria-checked="${on === v}">${esc(l)}</button>`).join("")}</div>`;
  function renderOpt() {
    const d = state.draft, el = document.getElementById("optBox"); if (!el) return;
    if (!canOpt()) { el.innerHTML = ""; if (!isProject()) d.position = ""; return; }
    if (el.dataset.on === d.position && el.innerHTML) return;
    el.dataset.on = d.position;
    el.innerHTML = `<div class="section"><div class="section__head"><h2 class="section__title">Vị trí <span class="en">· Position</span></h2></div>${optChips(d.position)}
      <p class="hint" style="margin:8px 0 0">Mỗi yêu cầu là 1 vị trí. Cần cả hai thì gửi 2 yêu cầu.</p></div>`;
    el.querySelectorAll("[data-opt]").forEach(b => b.addEventListener("click", () => { d.position = b.dataset.opt; renderSummary(); }));
  }
  function renderDup() {
    const d = state.draft, el = document.getElementById("dupNotice"); if (!el) return;
    const same = !pickStores() && !isProject() && state.list && d.start && d.end ? state.list.requests.filter(r => r.start === d.start && r.end === d.end && r.upcoming > 0 && (r.position === "Optician") === (d.position === "Optician")) : [];
    el.innerHTML = same.length ? `<div class="notice notice--warn"><span class="notice__icon">⚠</span><div>
      Cửa hàng đã có yêu cầu ca <b>${shiftLabel(d.start, d.end)}</b> (${esc(same[0].code)}, ${same[0].upcoming} ngày sắp tới · ${esc(STATE_LABEL[same[0].state] || "")}). Gửi thêm sẽ tạo <b>yêu cầu mới</b>, cộng thêm số người.</div></div>` : "";
  }

  function reviewSubmit() {
    const d = state.draft, keys = Object.keys(d.days).sort(), audit = isAudit(), ev = activeEvent();
    const miss = readiness(); if (miss.length) return toast("Còn thiếu: " + miss.join(", ") + ".", true);
    const body = openModal(`
      <h2 class="modal__title" id="modalTitle">Xác nhận gửi yêu cầu</h2>
      <p class="hint" style="margin:0 0 12px">${esc(sess().role === "store" ? sess().store : sess().name)}${ev ? " · Sale Project " + esc(ev.name) : ""}</p>
      ${isProject() && ev ? `<div class="summary__line"><span>Địa điểm</span><b style="text-align:right;font-weight:600">${esc(ev.location)} · ${esc(ev.city)}</b></div>
      <div class="summary__line"><span>Vị trí</span><b>${esc(d.position)}</b></div>` : canOpt() ? `<div class="summary__line"><span>Vị trí</span><b>${esc(d.position || (state.meta.positions || {}).store || "")}</b></div>` : ""}
      ${pickStores() ? `<div class="summary__line"><span>${audit ? `Nhóm cửa hàng (${d.stores.length})` : "Cửa hàng"}</span><b style="text-align:right;font-weight:600">${d.stores.map(esc).join("<br>")}</b></div>` : ""}
      <div class="summary__line"><span>Ca</span><b>${shiftLabel(d.start, d.end)} · ${durationText(d.start, d.end)}</b></div>
      <div class="summary__line"><span>Số ngày / lượt người</span><b>${keys.length} ngày · ${sum(d.days)} lượt${audit ? " (cả nhóm)" : ""}</b></div>
      <div class="summary__line"><span>Lý do</span><b style="text-align:right">${esc(d.reason)}</b></div>
      ${d.note.trim() ? `<div class="summary__line"><span>Ghi chú</span><b style="text-align:right;font-weight:500">${esc(d.note)}</b></div>` : ""}
      ${keys.some(isUrgentDay) ? `<div class="notice notice--urgent" style="margin-top:12px"><span class="notice__icon">⚠</span><div><b>${keys.filter(isUrgentDay).length} ngày gấp</b> · ${esc(d.urgentReason)}</div></div>` : ""}
      <div class="datelist" style="margin-top:12px">${keys.map(k => `<span class="datepill${isUrgentDay(k) ? " is-urgent" : ""}">${dowDm(k)}${d.days[k] > 1 ? ` <b>×${d.days[k]}</b>` : ""}</span>`).join("")}</div>
      <div id="submitErr" class="notice notice--err" style="margin-top:14px" hidden></div>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Quay lại</button>
        <button class="btn btn--primary" type="button" id="confirmSubmit">Xác nhận gửi</button></div>`);
    body.querySelector("#confirmSubmit").addEventListener("click", async ev2 => {
      busy(ev2.currentTarget, true, "Đang gửi…");
      const payload = { type: d.type === "sale_project" ? "sale_project" : null, eventId: d.eventId, start: d.start, end: d.end, reason: d.reason, note: d.note,
        urgentReason: d.urgentReason, days: d.days };
      if (audit) payload.stores = d.stores.slice();
      if (pickOne()) payload.store = d.stores[0];
      if (isProject() || d.position && canOpt()) payload.position = d.position;
      const res = await api("submit", { payload });
      if (!res.ok) { busy(ev2.currentTarget, false); const e = body.querySelector("#submitErr"); e.textContent = res.error; e.hidden = false; return; }
      closeModal(); showSuccess(res, d); state.draft = newDraft(); if (isRequester()) loadList(); else state.hr = null; pollCounts();
    });
  }

  function showSuccess(res, d) {
    document.getElementById("view").innerHTML = `
      <div class="card success">
        <div class="success__icon">✓</div>
        <h1 class="page-title" style="margin:0">Đã gửi yêu cầu</h1>
        <p class="page-sub" style="margin:6px 0 0">${res.slots} lượt người · ${res.days} ngày · ca ${shiftLabel(d.start, d.end)}</p>
        <p class="hint" style="margin:4px 0 0">Lý do: ${esc(d.reason)}</p>
        <div><div class="success__code">${esc(res.code)}</div></div>
        ${res.urgentDays && res.urgentDays.length ? `<div class="notice notice--urgent" style="text-align:left;margin-bottom:8px"><span class="notice__icon">⚠</span><div>${res.urgentDays.length} ngày gấp đã được đánh dấu ưu tiên cho HRBP và TA.</div></div>` : ""}
        <div class="notice notice--ok" style="text-align:left"><span class="notice__icon">✓</span><div>Yêu cầu đang <b>chờ HRBP duyệt</b>. Bạn sẽ được nhận thông báo khi yêu cầu được duyệt hoặc bị từ chối.</div></div>
        <div class="success__actions">
          <button class="btn btn--primary" type="button" id="again">Tạo yêu cầu khác</button>
          <button class="btn btn--ghost" type="button" id="toList">Xem yêu cầu đã gửi</button>
        </div>
      </div>`;
    document.getElementById("sumbar") && document.getElementById("sumbar").remove();
    document.getElementById("again").addEventListener("click", () => (isRequester() ? (state.tab = "new", renderMain()) : goHR("new")));
    document.getElementById("toList").addEventListener("click", () => (isRequester() ? (state.tab = "list", renderMain()) : goHR("requests")));
  }

  // ---------------------------------------------------------------- LIST (requester) — also reused by the HR "Yêu cầu" views
  async function loadList() {
    state.listLoading = true;
    if (state.tab === "list") renderList();
    const res = await api("list", { scope: "mine" });
    state.listLoading = false;
    if (res.ok) state.list = res; else if (!res.relogin) toast(res.error, true);
    if (state.session && isRequester()) {
      if (document.getElementById("subnav")) drawNav();
      if (state.tab === "list") renderList();
      else if (document.getElementById("dupNotice")) { renderDup(); }
    }
  }

  function rowView(L, r) {
    const today = L.today;
    const up = Object.keys(r.days).filter(k => k >= today).sort();
    let slots = 0, filled = 0;
    up.forEach(k => { const st = L.status[r.code + "|" + k] || {}; slots += r.days[k]; filled += Math.min(r.days[k], st.filled || 0); });
    return { up, slots, filled, open: slots - filled, past: Object.keys(r.days).filter(k => k < today).length };
  }

  function stateBadge(L, r) {
    const v = rowView(L, r);
    if (r.state === "pending") return `<span class="badge badge--wait">⏳ Chờ HRBP duyệt</span>`;
    if (r.state === "rejected") return `<span class="badge badge--err">Từ chối</span>`;
    if (r.state === "cancelled") return `<span class="badge badge--past">Đã hủy</span>`;
    if (r.state === "expired") return `<span class="badge badge--past">Hết hạn</span>`;
    if (!v.up.length) return `<span class="badge badge--past">Đã qua</span>`;
    return v.open ? `<span class="badge badge--open">Đang tìm ${v.open} người</span>` : `<span class="badge badge--done">Đã đủ người</span>`;
  }

  function renderList() {
    const view = document.getElementById("view"); if (!view) return;
    if (!state.list) {
      view.innerHTML = `<h1 class="page-title">Yêu cầu đã gửi</h1><div class="reqs" style="margin-top:12px"><div class="skeleton"></div><div class="skeleton"></div></div>`;
      return;
    }
    const L = state.list;
    const rows = L.requests.filter(r => state.showAll || r.upcoming > 0 || (r.state === "rejected" && r.lastUpdate));
    view.innerHTML = `
      <div class="listhead">
        <div><h1 class="page-title">Yêu cầu đã gửi</h1><p class="page-sub" style="margin:0">Chờ HRBP duyệt → TA xếp người. Bấm “Chi tiết” để xem lịch sử xử lý.</p></div>
        <div style="display:flex;gap:8px;align-items:center">
          <button class="chip" type="button" id="toggleAll" aria-pressed="${state.showAll}">${state.showAll ? "Đang hiện tất cả" : "Hiện cả yêu cầu cũ"}</button>
          <button class="btn btn--ghost btn--sm" type="button" id="reload">${state.listLoading ? SPIN : "↻"} Làm mới</button>
        </div>
      </div>
      ${rows.length ? `<div class="reqs">${rows.map(r => cardHTML(L, r, "mine")).join("")}</div>` :
        `<div class="card empty"><div class="empty__icon">🗓</div><div>${state.showAll ? "Chưa có yêu cầu nào." : "Không có yêu cầu nào cho các ngày sắp tới."}</div>
         <button class="btn btn--primary" type="button" id="goNew" style="margin-top:14px">Tạo yêu cầu</button></div>`}`;
    view.querySelector("#toggleAll").addEventListener("click", () => { state.showAll = !state.showAll; renderList(); });
    view.querySelector("#reload").addEventListener("click", loadList);
    const g = view.querySelector("#goNew"); g && g.addEventListener("click", () => { state.tab = "new"; renderMain(); });
    bindCardActions(view, L, loadList);
  }

  // mode: "mine" (requester), "hr" (HR roles, all visible tickets)
  function cardHTML(L, r, mode) {
    const v = rowView(L, r), hr = mode === "hr";
    const canChange = (r.state === "pending" || r.state === "approved") && v.up.length && (!hr || hasRole("hrbp", "admin", "manager"));
    const canDecide = hr && r.state === "pending" && hasRole("hrbp", "manager", "admin");
    const pct = v.slots ? Math.round(v.filled / v.slots * 100) : 0;
    const next = v.up.slice(0, 6).map(k => `<span class="datepill${(r.urgentDays || []).indexOf(k) >= 0 ? " is-urgent" : ""}">${dowDm(k)}${r.days[k] > 1 ? ` <b>×${r.days[k]}</b>` : ""}</span>`).join("") + (v.up.length > 6 ? `<span class="datepill">+${v.up.length - 6}</span>` : "");
    return `<article class="card req${r.urgent && r.state === "pending" ? " is-urgent" : ""}">
      ${hr || pickStores() || isProject() ? `<div class="req__store">${esc(r.store)}<span class="hint"> · ${esc(r.city)}${r.type !== "store" ? " · " + esc(TYPE_LABEL[r.type] || r.type) : ""}</span></div>` : ""}
      <div class="req__top"><div><div class="req__time">${shiftLabel(r.start, r.end)}${r.urgent ? ' <span class="urgtag">GẤP</span>' : ""}${r.backdate ? ' <span class="badge badge--back">Nhập bù</span>' : ""}</div>
        <div class="req__code">${esc(r.code)}${r.event && r.brand !== "SP" ? " · Sale Project " + esc(r.event) : ""}${hr || isProject() || r.position === "Optician" ? " · " + esc(r.position) : ""}</div></div>${stateBadge(L, r)}</div>
      ${r.reason || r.note ? `<div class="req__note"><span class="reasontag">${esc(r.reason)}</span>${esc(r.note)}${r.urgentReason ? `<div class="hint">Lý do gấp: ${esc(r.urgentReason)}</div>` : ""}</div>` : ""}
      ${hr ? ftChipHTML(r) : ""}
      ${hr && r.hc ? window.PTR_HC.row(r.hc, false, { id: r.storeId, name: r.store }) : ""}
      ${hr ? useRowHTML(r) : ""}
      ${r.state === "rejected" ? `<div class="notice notice--err"><span class="notice__icon">✕</span><div>${esc(r.decidedBy || "HRBP")} từ chối: ${esc(r.decisionNote || "")}</div></div>` : ""}
      ${r.state === "cancelled" && r.cancelReason ? `<div class="hint">Lý do hủy: ${esc(r.cancelReason)}</div>` : ""}
      ${r.state === "approved" && v.up.length ? `<div>
          <div class="req__stats" style="margin-bottom:6px"><span><b>${v.slots}</b> lượt sắp tới</span><span class="st st--ok">Đã xếp <b>${v.filled}</b></span><span class="st st--open">Đang tìm <b>${v.open}</b></span></div>
          <div class="progress" aria-label="Đã xếp ${pct}%"><div class="progress__ok" style="width:${pct}%"></div><div class="progress__open" style="width:${100 - pct}%"></div></div>
        </div>` : ""}
      ${v.up.length && (r.state === "approved" || r.state === "pending") ? `<div class="datelist" style="margin:0">${next}</div>` : ""}
      <div class="req__actions">
        ${canDecide ? `<button class="btn btn--primary btn--sm" type="button" data-approve="${r.row}">Duyệt</button><button class="btn btn--danger btn--sm" type="button" data-reject="${r.row}">Từ chối</button>` : ""}
        <button class="btn btn--ghost btn--sm" type="button" data-detail="${r.row}">Chi tiết</button>
        ${canChange ? `<button class="btn btn--ghost btn--sm" type="button" data-edit="${r.row}">Giảm số người</button>
          <button class="btn btn--danger btn--sm" type="button" data-cancelall="${r.row}">Hủy các ngày sắp tới</button>` : ""}
      </div>
      <div class="req__meta">Gửi: ${esc(r.firstRequest || "—")}${r.by ? " · " + esc(r.by) : ""} · Cập nhật: ${esc(r.lastUpdate || "—")}${hr && r.owner ? ` · TA: <b>${esc(r.owner)}</b>` : ""}</div>
    </article>`;
  }

  function bindCardActions(view, L, reload) {
    view.querySelectorAll("[data-detail]").forEach(b => b.addEventListener("click", () => openDetail(L, Number(b.dataset.detail))));
    view.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", () => openReduce(L, Number(b.dataset.edit), reload)));
    view.querySelectorAll("[data-cancelall]").forEach(b => b.addEventListener("click", () => cancelAll(L, Number(b.dataset.cancelall), reload)));
    view.querySelectorAll("[data-approve]").forEach(b => b.addEventListener("click", () => decide(L, Number(b.dataset.approve), true, reload)));
    view.querySelectorAll("[data-reject]").forEach(b => b.addEventListener("click", () => decide(L, Number(b.dataset.reject), false, reload)));
    bindFT(view, id => L.requests.find(x => x.row === id));
  }

  // ---- Full-time requests still being recruited at the ticket's store (HRBP · Manager · Admin · TA Lead · TA only).
  // Source: RRT Tracking – ACFC 2026 ▸ NEW MASTER, Hiring's Status = Processing, synced hourly. r.ft = live {n, late}; r.ftAt = count when submitted.
  function ftChipHTML(r) {
    if (!r || !r.ft) return "";
    if (r.type === "sale_project" && r.brand === "SP") return "";      // Sale Project at an HR location: no store, no full-time count
    const n = r.ft.n, late = r.ft.late, at = r.ftAt, hasAt = at !== null && at !== undefined;
    const where = r.type === "audit" ? "các cửa hàng trong pool" : "cửa hàng này";
    const tip = `${n} vị trí full-time đang tuyển tại ${where}${late ? ` · ${late} trễ hạn` : ""}${hasAt ? ` · lúc gửi yêu cầu: ${at}` : ""}`;
    return `<div class="ftrow"><button type="button" class="ftchip${n ? (late ? " ftchip--late" : " ftchip--on") : ""}" data-ft="${r.row}" title="${esc(tip)}" aria-label="${esc(tip)}" ${n || at ? "" : "disabled"}>
      <span class="ftchip__k">FT đang tuyển</span> <b>${n}</b>${late ? `<span class="ftchip__late">${late} trễ</span>` : ""}${n ? '<span class="ftchip__go" aria-hidden="true">›</span>' : ""}</button>${window.PTR_HC.chips(r.hc, { id: r.storeId, name: r.store })}
      ${hasAt && at !== n ? `<span class="hint">lúc gửi: <b>${at}</b></span>` : ""}</div>`;
  }
  // ---- Store part-time usage in the ticket's month(s) (HRBP · Manager · Admin only). r.use = [{m:"YYYY-MM", req, pending, tickets, filled, people}]
  // req = shifts (people × days) on the store's pending + approved tickets that month, this ticket included; filled / people = active assignments.
  const monShort = m => "T" + Number(m.slice(5, 7)) + "/" + m.slice(0, 4);
  function useRowHTML(r) {
    if (!r || !Array.isArray(r.use) || !r.use.length) return "";
    const where = r.type === "audit" ? "Pool" : r.brand === "SP" ? "Sale Project" : "Cửa hàng";
    return `<div class="userows">${r.use.map(u => {
      const tip = `${where} · ${monShort(u.m)}: ${u.req} ca part-time được yêu cầu trên ${u.tickets} phiếu (kể cả phiếu này)${u.pending ? `, ${u.pending} ca đang chờ duyệt` : ""}; TA đã xếp ${u.filled} ca cho ${u.people} part-timer.`;
      return `<div class="userow" title="${esc(tip)}" aria-label="${esc(tip)}"><span class="userow__m">${where} · ${monShort(u.m)}</span>
        <span>Yêu cầu <b>${u.req}</b> ca <span class="hint">(${u.tickets} phiếu${u.pending ? ` · ${u.pending} chờ duyệt` : ""})</span></span>
        <span class="userow__ok">Đã xếp <b>${u.filled}</b> ca · <b>${u.people}</b> người</span></div>`; }).join("")}</div>`;
  }
  function useTableHTML(r) {
    if (!r || !Array.isArray(r.use) || !r.use.length) return "";
    return `<h3 class="subhead" style="margin-top:0">Part-time của ${r.type === "audit" ? "pool" : r.brand === "SP" ? "Sale Project" : "cửa hàng"} trong tháng</h3>
      <table class="daytable usetable"><thead><tr><th>Tháng</th><th>Ca yêu cầu</th><th>Chờ duyệt</th><th>Ca đã xếp</th><th>Part-timer</th></tr></thead><tbody>
      ${r.use.map(u => `<tr><td>${monShort(u.m)}</td><td><b>${u.req}</b> <span class="hint">· ${u.tickets} phiếu</span></td><td>${u.pending}</td><td><b>${u.filled}</b></td><td><b>${u.people}</b></td></tr>`).join("")}</tbody></table>
      <p class="hint" style="margin:6px 0 14px">Tính cả phiếu này. Ca = số người × số ngày, theo các phiếu đang chờ duyệt và đã duyệt (sau khi giảm/hủy).</p>`;
  }
  function ftListHTML(res) {
    if (!res) return `<p class="hint">${SPIN} Đang tải tuyển dụng full-time…</p>`;
    if (!res.ok) return `<div class="notice notice--err"><span class="notice__icon">✕</span><div>${esc(res.error || "Không tải được.")}</div></div>`;
    const pool = new Set(res.rows.map(x => x.store)).size > 1;
    const items = res.rows.map(x => `<li class="ftlist__item${x.late ? " is-late" : ""}">
        <div class="ftlist__top"><b>${esc(x.position)}</b>${x.level ? `<span class="hint"> · ${esc(x.level)}</span>` : ""}${x.type ? `<span class="hint"> · ${esc(x.type)}</span>` : ""}
          ${x.late ? '<span class="badge badge--err">Trễ hạn</span>' : x.sla ? `<span class="badge badge--done">${esc(x.sla)}</span>` : ""}</div>
        ${pool ? `<div class="hint">${esc(x.store)}</div>` : ""}
        <div class="ftlist__meta">${x.open ? `Mở ${esc(x.open)} · <b>${x.days}</b> ngày` : "Chưa có Open Date"}${x.close ? ` · hạn chuẩn ${esc(x.close)}` : ""}${x.pic ? ` · PIC <b>${esc(x.pic)}</b>` : ""}</div></li>`).join("");
    return `${res.rows.length ? `<ul class="ftlist">${items}</ul>` : `<p class="hint">Hiện không có vị trí full-time nào đang tuyển tại đây.</p>`}
      <p class="hint" style="margin:8px 0 0">${res.atSubmit !== null && res.atSubmit !== undefined ? `Lúc gửi yêu cầu: <b>${res.atSubmit}</b> vị trí · ` : ""}Nguồn: RRT Tracking ▸ NEW MASTER (Processing)${res.synced ? ` · đồng bộ ${esc(res.synced)}` : ""}.</p>`;
  }
  function openFT(r) {
    if (!r) return;
    const draw = res => openModal(`<h2 class="modal__title" id="modalTitle">Full-time đang tuyển</h2>
      <div class="req__code" style="margin-bottom:10px">${esc(r.store)} · ${esc(r.code)}</div>
      <div id="ftBox">${ftListHTML(res)}</div>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Đóng</button></div>`, true);
    draw(null);
    api("ft_open", { row: r.row }).then(res => { if (!document.getElementById("modal").hidden && document.getElementById("ftBox")) draw(res); });
  }
  function bindFT(view, find) {
    view.querySelectorAll("[data-ft]").forEach(b => b.addEventListener("click", e => { e.stopPropagation(); openFT(find(Number(b.dataset.ft))); }));
  }

  function openDetail(L, rowNum) {
    const r = L.requests.find(x => x.row === rowNum); if (!r) return;
    const keys = Object.keys(Object.assign({}, r.requested, r.days)).sort(); let showPast = false, log = null, ft = null;
    const draw = () => {
      const ks = keys.filter(k => showPast || k >= L.today);
      const body = openModal(`
        <h2 class="modal__title" id="modalTitle">${shiftLabel(r.start, r.end)} · ${esc(r.store)}</h2>
        <div class="req__code" style="margin-bottom:8px">${esc(r.code)} · ${esc(STATE_LABEL[r.state] || r.state)} · ${esc(r.position || "")}${r.event ? " · Sale Project " + esc(r.event) : ""}</div>
        ${r.stores && r.stores.length ? `<p class="hint" style="margin:0 0 8px">Nhóm cửa hàng (pool): ${r.stores.map(esc).join(", ")}</p>` : ""}
        <p style="margin:0 0 12px"><span class="reasontag">${esc(r.reason)}</span>${esc(r.note)}</p>
        ${r.backdate ? `<p class="hint">Nhập bù bởi HRBP · email: ${esc(r.backdateRef || "")}</p>` : ""}
        ${r.ft ? `<h3 class="subhead" style="margin-top:0">Full-time đang tuyển tại ${r.type === "audit" ? "các cửa hàng trong pool" : "cửa hàng"} · <span class="${r.ft.late ? "urgtxt" : ""}">${r.ft.n}</span></h3>
          <div id="ftBox" style="margin-bottom:14px">${r.ft.n || ft ? ftListHTML(ft || (r.ft.n ? null : { ok: true, rows: [], atSubmit: r.ftAt })) : ftListHTML({ ok: true, rows: [], atSubmit: r.ftAt })}</div>` : ""}
        ${r.hc ? `<h3 class="subhead" style="margin-top:0">Headcount full-time của cửa hàng</h3><div id="hcBox" style="margin-bottom:14px">${window.PTR_HC.row(r.hc, true)}</div>` : ""}
        ${useTableHTML(r)}
        ${keys.some(k => k < L.today) ? `<button class="chip" type="button" id="pastT" aria-pressed="${showPast}" style="margin-bottom:10px">${showPast ? "Ẩn ngày đã qua" : "Hiện cả ngày đã qua"}</button>` : ""}
        ${ks.length ? `<table class="daytable"><tbody>${ks.map(k => {
          const st = L.status[r.code + "|" + k]; const hc = r.days[k] || 0, asked = (r.requested || {})[k] || hc;
          const f = st ? st.filled : 0, open = st ? st.open : 0;
          return `<tr><td>${dowDm(k)}${(r.urgentDays || []).indexOf(k) >= 0 ? ' <span class="urgtag">GẤP</span>' : ""}</td><td>${hc} người${asked !== hc ? ` <span class="hint">(ban đầu ${asked})</span>` : ""}</td>
            <td>${r.state === "approved" ? `<span class="st st--ok">Đã xếp ${f}</span>${open ? ` · <span class="st st--open">Đang tìm ${open}</span>` : ""}
            ${st && st.names && st.names.length ? `<div class="names">${st.names.map(esc).join(", ")}</div>` : ""}` : `<span class="hint">${esc(STATE_LABEL[r.state] || "")}</span>`}</td></tr>`; }).join("")}</tbody></table>` : `<p class="hint">Không có ngày nào${showPast ? "" : " sắp tới"}.</p>`}
        <h3 class="subhead">Lịch sử xử lý</h3>
        <div id="logBox">${log ? (log.length ? `<ol class="timeline">${log.map(l => `<li><span class="timeline__at">${esc(l.at)}</span><span>${esc(l.message)}</span></li>`).join("")}</ol>` : `<p class="hint">Chưa có.</p>`) : `<p class="hint">${SPIN} Đang tải…</p>`}</div>
        <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Đóng</button></div>`, true);
      const p = body.querySelector("#pastT"); p && p.addEventListener("click", () => { showPast = !showPast; draw(); });
    };
    draw();
    api("ticket_log", { row: r.row }).then(res => { log = res.ok ? res.log : []; if (!document.getElementById("modal").hidden && document.getElementById("logBox")) draw(); });
    if (r.ft && r.ft.n) api("ft_open", { row: r.row }).then(res => { ft = res; if (!document.getElementById("modal").hidden && document.getElementById("logBox")) draw(); });
  }

  function reasonPrompt(title, intro, confirmLabel, danger, onOk) {
    const body = openModal(`
      <h2 class="modal__title" id="modalTitle">${title}</h2>
      ${intro}
      <label class="field" style="margin-top:12px"><span class="field__label">Lý do <span class="reqmark">* bắt buộc</span></span>
        <textarea class="textarea" id="rpText" maxlength="200"></textarea></label>
      <div id="rpErr" class="notice notice--err" style="margin-top:12px" hidden></div>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Không</button>
        <button class="btn btn--primary" type="button" id="rpOk" ${danger ? 'style="background:var(--err)"' : ""}>${confirmLabel}</button></div>`);
    setTimeout(() => body.querySelector("#rpText").focus(), 50);
    body.querySelector("#rpOk").addEventListener("click", async ev => {
      const txt = body.querySelector("#rpText").value.trim(), e = body.querySelector("#rpErr");
      if (!txt) { e.textContent = "Vui lòng nhập lý do."; e.hidden = false; return; }
      busy(ev.currentTarget, true, "Đang xử lý…");
      const res = await onOk(txt);
      if (!res.ok) { busy(ev.currentTarget, false); e.textContent = res.error; e.hidden = false; return; }
      closeModal();
    });
    return body;
  }

  function openReduce(L, rowNum, reload) {
    const r = L.requests.find(x => x.row === rowNum); if (!r) return;
    const up = Object.keys(r.days).filter(k => k >= L.today).sort();
    const next = {}; up.forEach(k => { next[k] = r.days[k]; });
    const hr = !isRequester();
    const filledOf = k => { const st = L.status[r.code + "|" + k]; return st ? st.filled : 0; };
    const body = openModal(`
      <h2 class="modal__title" id="modalTitle">Giảm số người · ${shiftLabel(r.start, r.end)}</h2>
      <p class="hint" style="margin:0 0 12px">${esc(r.code)} · ${esc(r.store)}. Chỉ giảm được (muốn tăng: tạo yêu cầu mới để HRBP duyệt). HRBP và TA sẽ nhận thông báo.
        ${hr ? "Giảm dưới số đã xếp sẽ <b>gỡ người đã xếp</b>." : "Không giảm được dưới số người đã xếp — liên hệ TA / HRBP."}</p>
      <table class="daytable"><tbody>${up.map(k => `<tr><td>${dowDm(k)}</td><td>${filledOf(k) ? `<span class="st st--ok">đã xếp ${filledOf(k)}</span>` : ""}</td>
        <td style="text-align:right">${stepperHTML(next[k], hr ? 0 : filledOf(k), r.days[k], `data-day="${k}"`)}</td></tr>`).join("")}</tbody></table>
      <label class="field" style="margin-top:12px"><span class="field__label">Lý do giảm <span class="reqmark">* bắt buộc</span></span>
        <textarea class="textarea" id="rdReason" maxlength="200"></textarea></label>
      <div id="rdDiff"></div>
      <div id="rdErr" class="notice notice--err" style="margin-top:12px" hidden></div>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Hủy bỏ</button>
        <button class="btn btn--primary" type="button" id="rdSave">Lưu thay đổi</button></div>`, true);
    const diff = () => { const cut = up.reduce((a, k) => a + r.days[k] - next[k], 0);
      body.querySelector("#rdDiff").innerHTML = cut ? `<div class="notice notice--info" style="margin-top:12px"><span class="notice__icon">−</span><div>Giảm <b>${cut}</b> lượt người.</div></div>` : ""; return cut; };
    body.querySelector("tbody").addEventListener("click", e => {
      const b = e.target.closest("[data-step]"); if (!b) return;
      const wrap = b.parentElement, k = wrap.dataset.day, min = hr ? 0 : filledOf(k);
      next[k] = Math.max(min, Math.min(r.days[k], next[k] + Number(b.dataset.step)));
      wrap.outerHTML = stepperHTML(next[k], min, r.days[k], `data-day="${k}"`); diff();
    });
    body.querySelector("#rdSave").addEventListener("click", async ev => {
      const e = body.querySelector("#rdErr"), reason = body.querySelector("#rdReason").value.trim();
      if (!diff()) { closeModal(); return; }
      if (!reason) { e.textContent = "Vui lòng nhập lý do giảm."; e.hidden = false; return; }
      const payload = {}; up.forEach(k => { if (next[k] !== r.days[k]) payload[k] = next[k]; });
      busy(ev.currentTarget, true, "Đang lưu…");
      const res = await api("update", { row: r.row, days: payload, reason });
      if (!res.ok) { busy(ev.currentTarget, false); e.textContent = res.error; e.hidden = false; return; }
      closeModal(); toast(updateMsg(res)); reload(); pollCounts();
    });
  }

  function updateMsg(res) {
    const s = res.stats || {}; const parts = [];
    if (s.cancelled) parts.push(`hủy ${s.cancelled} lượt`); if (s.released) parts.push(`gỡ ${s.released} người đã xếp`);
    return (res.cancelledAll ? "Đã hủy yêu cầu" : "Đã lưu") + (parts.length ? ": " + parts.join(", ") : "") + ".";
  }

  function cancelAll(L, rowNum, reload) {
    const r = L.requests.find(x => x.row === rowNum); if (!r) return;
    const up = Object.keys(r.days).filter(k => k >= L.today).sort();
    reasonPrompt("Hủy các ngày sắp tới?", `<p style="margin:0 0 10px">${esc(r.code)} · ca <b>${shiftLabel(r.start, r.end)}</b> · ${up.length} ngày · ${up.reduce((a, k) => a + r.days[k], 0)} lượt người.
        ${isRequester() ? "" : "Người đã xếp ở các ngày này sẽ được gỡ."} HRBP và TA sẽ nhận thông báo.</p>
      <div class="datelist">${up.map(k => `<span class="datepill">${dowDm(k)}${r.days[k] > 1 ? ` <b>×${r.days[k]}</b>` : ""}</span>`).join("")}</div>`,
      `Hủy ${up.length} ngày`, true, async reason => {
        const res = await api("cancel", { row: r.row, reason });
        if (res.ok) { toast(updateMsg(res)); reload(); pollCounts(); }
        return res;
      });
  }

  function decide(L, rowNum, accept, reload) {
    const r = L.requests.find(x => x.row === rowNum); if (!r) return;
    const intro = `<p style="margin:0 0 6px"><b>${esc(r.code)}</b> · ${esc(r.store)} · ${shiftLabel(r.start, r.end)} · ${Object.keys(r.days).length} ngày · ${sum(r.days)} lượt</p>
      <p class="hint" style="margin:0">${esc(r.by)} · ${esc(r.reason)}${r.note ? " · " + esc(r.note) : ""}</p>`;
    if (!accept) {
      reasonPrompt("Từ chối yêu cầu?", intro + `<p class="hint">Người yêu cầu sẽ thấy lý do này.</p>`, "Từ chối", true, async note => {
        const res = await api("decide", { row: r.row, accept: false, note });
        if (res.ok) { toast("Đã từ chối " + r.code + "."); reload(); pollCounts(); }
        return res;
      });
      return;
    }
    const body = openModal(`<h2 class="modal__title" id="modalTitle">Duyệt yêu cầu?</h2>${intro}
      <label class="field" style="margin-top:12px"><span class="field__label">Ghi chú cho TA <span class="en">· không bắt buộc</span></span><input class="input" id="apNote" maxlength="150"></label>
      <div id="apErr" class="notice notice--err" style="margin-top:12px" hidden></div>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Quay lại</button><button class="btn btn--primary" type="button" id="apOk">Duyệt → chuyển TA</button></div>`);
    body.querySelector("#apOk").addEventListener("click", async ev => {
      busy(ev.currentTarget, true, "Đang duyệt…");
      const res = await api("decide", { row: r.row, accept: true, note: body.querySelector("#apNote").value });
      if (!res.ok) { busy(ev.currentTarget, false); const e = body.querySelector("#apErr"); e.textContent = res.error; e.hidden = false; return; }
      closeModal(); toast(`Đã duyệt ${r.code} · ${res.slots} slot chuyển cho TA.`); reload(); pollCounts();
    });
  }

  const SPIN = '<span class="spinner" style="width:14px;height:14px;border-width:2px"></span>';

  // ---------------------------------------------------------------- TA (Shift-first)
  const normTxt = v => String(v || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d").toLowerCase();
  const cityKey = v => normTxt(v).replace(/^(tp\.?|thanh pho)\s*/, "").replace(/\s+/g, " ").trim();
  const splitNote = t => { const m = String(t || "").match(/^\[([^\]]+)\]\s*([\s\S]*)$/); return m ? { reason: m[1], note: m[2].replace(/\s*— Audit: .+$/, "") } : { reason: "", note: String(t || "") }; };
  // ---------------------------------------------------------------- HR zone (Admin · Manager · HRBP · TA Lead · TA)
  const ADMIN_SECS = [["users", "Tài khoản"], ["resp", "Brand phụ trách"], ["mkt", "Nhóm Marketing"], ["reasons", "Lý do"], ["settings", "Cài đặt"], ["sync", "Đồng bộ"]];
  function hrTabs() {
    const t = [["inbox", "Việc cần làm"]];
    if (hasRole("cb_lead", "cb")) {                                   // Phase 2: C&B only works on timesheets + payroll
      t.push(["att", "Chấm công"], ["people", "Tổng hợp giờ"], ["payroll", "Bảng lương"], ["headcount", "Headcount"]);
      if (hasRole("cb_lead")) t.push(["attadmin", "Cài đặt lương"]);
      return t;
    }
    if (hasRole("hrbp", "manager", "admin")) t.push(["approve", "Duyệt yêu cầu"]);
    if (hasRole("ta", "ta_lead", "manager", "admin")) t.push(["shifts", "Ca cần xếp"]);
    if (hasRole("hrbp")) t.push(["shifts", "Ca & người đã xếp"]);
    t.push(["requests", "Tất cả yêu cầu"]);
    if (hasRole("admin")) t.push(["new", "Tạo yêu cầu"]);
    if (hasRole("hrbp", "admin")) t.push(["backdate", "Nhập bù"]);
    if (hasRole("hrbp", "manager", "admin")) t.push(["sp", "Sale Project"]);
    // Phase 2 (chấm công)
    t.push(["att", hasRole("ta") ? "Chấm công" : "Bảng chấm công"]);
    if (hasRole("admin", "manager", "hrbp", "ta_lead")) t.push(["people", "Tổng hợp giờ"]);
    if (hasRole("admin", "manager", "hrbp")) t.push(["payroll", "Bảng lương"]);
    if (hasRole("admin", "manager", "hrbp", "ta_lead")) t.push(["attadmin", "Cài đặt lương"]);
    t.push(["dash", "Dashboard"]);
    if (hasRole("admin", "manager", "hrbp", "ta_lead")) t.push(["headcount", "Headcount cửa hàng"]);
    if (hasRole("admin")) ADMIN_SECS.forEach(s => t.push(["admin:" + s[0], s[1]]));
    return t;
  }
  // the first screen after sign-in is the role's own queue, not the notification list
  const homeTab = tabs => (["approve", "shifts", "att"].map(k => tabs.find(t => t[0] === k)).find(Boolean) || tabs[0])[0];
  const REQ_TABS = [["new", "Tạo yêu cầu"], ["list", "Yêu cầu đã gửi"], ["att", "Bảng công"], ["inbox", "Việc cần làm"]];

  // menu (assets/nav.js): top bar on wide screens, bottom bar on phones, tabs under the header inside a group
  function drawNav() {
    const c = state.counts || {}, sub = document.getElementById("subnav");
    if (isRequester()) {
      const up = state.list ? state.list.requests.filter(r => r.upcoming > 0).length : 0;
      window.PTR_NAV.draw({ screens: REQ_TABS, cur: state.tab, attr: "data-tab", keepOrder: true, sub, badge: k => k === "inbox" ? { n: (c.attTodo || []).length + (c.attLocked ? 1 : 0) + (reqNews() || []).length, hot: true } : k === "att" ? { n: c.attLocked || (c.attTodo || []).length, hot: true } : k === "list" ? { n: up } : null,
        go: k => { state.tab = k; renderMain(); } });
      return;
    }
    window.PTR_NAV.draw({ screens: hrTabs(), cur: state.taTab === "admin" ? "admin:" + ((state.admin || {}).sec || "users") : state.taTab, attr: "data-tatab", sub,
      badge: k => k === "approve" ? { n: c.pending, hot: !!c.pendingUrgent } : k === "shifts" && !hasRole("hrbp") ? { n: c.toAssign } : k === "inbox" ? { n: todoCards().length, hot: true } : k === "admin:users" ? { n: c.resets, hot: true } : k === "att" ? { n: attWork(), hot: true } : null,
      go: goHR });
  }
  function goHR(k) {
    if (!leaveOK()) return;
    if (k.indexOf("admin:") === 0) { state.admin = Object.assign({ sec: "users", roleF: "", data: null }, state.admin, { sec: k.slice(6) }); k = "admin"; }
    state.taTab = k; renderHR();
  }

  function renderHR() {
    const s = sess();
    const atb = document.getElementById("atbar"); if (atb) atb.remove();
    document.getElementById("chipBrand").textContent = (ROLE_LABEL[s.role] || s.role) + (s.region ? " · " + s.region : "");
    document.getElementById("chipStore").textContent = s.name;
    const tabs = hrTabs();
    if (!state.taTab || state.taTab !== "notif" && !tabs.some(t => t[0].split(":")[0] === state.taTab)) state.taTab = homeTab(tabs);
    if (!state.ta) state.ta = { shifts: null, cands: null, today: state.meta.today, from: state.meta.today, scope: hasRole("hrbp") ? "all" : "mine", city: "", q: "", openOnly: true, loading: false };
    app.innerHTML = `<div id="subnav"></div><div id="view"></div>`;
    drawNav();
    const view = document.getElementById("view"), k = state.taTab;
    drawSelBar();
    if (k === "dash") renderDashPage(view);
    else if (k === "headcount") window.PTR_HC.page(view);
    else if (k === "inbox") renderInbox(view);
    else if (k === "notif") window.PTR_NOTIF.page(view);
    else if (k === "approve") renderHRRequests(view, "pending");
    else if (k === "requests") renderHRRequests(view, "all");
    else if (k === "new") { if (!state.draft) state.draft = newDraft(); renderNew(); }
    else if (k === "backdate") renderBackdate(view);
    else if (k === "admin") renderAdmin(view);
    else if (k === "sp") renderSPPage(view);
    else if (["att", "people", "payroll", "attadmin"].indexOf(k) >= 0) window.PTR_ATT.render(k, view);
    else if (!state.ta.shifts && !state.ta.loading) loadTA(); else drawTA();
  }

  // ---- HR request lists (approval queue + all requests)
  async function loadHR(scope) {
    const H = state.hr || (state.hr = { lists: {}, loading: {}, q: "", type: "", status: "", urgentOnly: false });
    H.loading[scope] = true;
    const since = scope === "pending" ? null : addDaysIso(state.meta.today, -30);
    const res = await api("list", { scope, since });
    H.loading[scope] = false;
    if (res.ok) H.lists[scope] = res; else if (!res.relogin) toast(res.error, true);
    const want = state.taTab === "approve" ? "pending" : state.taTab === "requests" ? "all" : null;
    if (state.session && want === scope) renderHRRequests(document.getElementById("view"), scope);
  }
  function renderHRRequests(view, scope) {
    const H = state.hr || (state.hr = { lists: {}, loading: {}, q: "", type: "", status: "", urgentOnly: false });
    const L = H.lists[scope];
    if (!L) { view.innerHTML = `<h1 class="page-title">${scope === "pending" ? "Duyệt yêu cầu" : "Tất cả yêu cầu"}</h1><div class="reqs"><div class="skeleton"></div><div class="skeleton"></div></div>`; if (!H.loading[scope]) loadHR(scope); return; }
    const q = normTxt(H.q);
    let rows = L.requests.filter(r => (!H.type || r.type === H.type) && (scope === "pending" || !H.status || r.state === H.status) && (!H.urgentOnly || r.urgent)
      && (!q || normTxt([r.code, r.store, r.city, r.brand, r.by, r.reason, r.owner, (r.stores || []).join(" ")].join(" ")).indexOf(q) >= 0));
    if (scope === "pending") rows.sort((a, b) => (b.urgent - a.urgent) || ((Object.keys(a.days).sort()[0] || "") < (Object.keys(b.days).sort()[0] || "") ? -1 : 1));
    const shown = rows.slice(0, 150);
    view.innerHTML = `
      <div class="listhead">
        <div><h1 class="page-title">${scope === "pending" ? "Duyệt yêu cầu" : "Tất cả yêu cầu"}</h1>
          <p class="page-sub" style="margin:0">${scope === "pending" ? `<b>${L.requests.length}</b> yêu cầu chờ duyệt · ${L.requests.filter(r => r.urgent).length} gấp (xếp trước). Duyệt → TA nhận việc; Từ chối → người yêu cầu nhận lý do.`
            : `Yêu cầu có ngày làm từ ${dm(addDaysIso(state.meta.today, -30))} trở đi${hasRole("ta", "ta_lead") ? " trong phạm vi nhóm của bạn" : ""}.`}</p></div>
        <button class="btn btn--ghost btn--sm" type="button" id="hrReload">${H.loading[scope] ? SPIN : "↻"} Làm mới</button>
      </div>
      <div class="tafilters">
        <input class="input" id="hrQ" type="search" placeholder="Tìm mã / cửa hàng / người gửi / TA…" value="${esc(H.q)}" autocomplete="off">
        <select class="select" id="hrType"><option value="">Mọi loại yêu cầu</option>${Object.keys(TYPE_LABEL).map(k => `<option value="${k}" ${H.type === k ? "selected" : ""}>${TYPE_LABEL[k]}</option>`).join("")}</select>
        ${scope === "all" ? `<select class="select" id="hrStatus"><option value="">Mọi trạng thái</option>${Object.keys(STATE_LABEL).map(k => `<option value="${k}" ${H.status === k ? "selected" : ""}>${STATE_LABEL[k]}</option>`).join("")}</select>` : ""}
        <label class="check"><input type="checkbox" id="hrUrg" ${H.urgentOnly ? "checked" : ""}> Chỉ yêu cầu gấp</label>
      </div>
      ${shown.length ? `<div class="reqs">${shown.map(r => cardHTML(L, r, "hr")).join("")}</div>${rows.length > shown.length ? `<p class="hint" style="text-align:center">Hiện ${shown.length}/${rows.length}. Dùng bộ lọc để thu hẹp.</p>` : ""}`
        : `<div class="card empty"><div class="empty__icon">✓</div><div>${scope === "pending" ? "Không còn yêu cầu nào chờ duyệt." : "Không có yêu cầu phù hợp."}</div></div>`}`;
    const re = () => renderHRRequests(view, scope);
    view.querySelector("#hrReload").addEventListener("click", () => loadHR(scope));
    const qi = view.querySelector("#hrQ");
    qi.addEventListener("input", () => { H.q = qi.value; clearTimeout(H.qt); H.qt = setTimeout(() => { re(); const n = document.getElementById("hrQ"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); });
    view.querySelector("#hrType").addEventListener("change", e => { H.type = e.target.value; re(); });
    const hs = view.querySelector("#hrStatus"); hs && hs.addEventListener("change", e => { H.status = e.target.value; re(); });
    view.querySelector("#hrUrg").addEventListener("change", e => { H.urgentOnly = e.target.checked; re(); });
    bindCardActions(view, L, () => { H.lists = {}; state.ta && (state.ta.shifts = null); loadHR(scope); });
  }

  // ---- HRBP: nhập bù (backdate / same-day) on behalf of a requester, with an email reference
  function renderBackdate(view) {
    const m = state.meta, today = m.today;
    const B = state.backdate || (state.backdate = { position: "", kind: "store", requester: "", stores: [], start: "", end: "", reason: "", note: "", ref: "", days: {}, month: today.slice(0, 7), focus: null, defaultHc: 1 });
    const scope = B.kind === "audit" ? "audit" : B.kind === "marketing" ? "marketing" : "store";
    const list = reasonsFor(scope);
    view.innerHTML = `
      <div class="listhead"><div><h1 class="page-title">Nhập bù</h1>
      <p class="page-sub" style="margin:0">Dùng khi người yêu cầu đã gửi email cho ngày đã qua hoặc ngay hôm nay. Yêu cầu nhập bù <b>không cần duyệt</b>, chuyển thẳng cho TA và ghi mã email tham chiếu.</p></div></div>
      <div class="card formcol">
        <div class="section">
          <h2 class="section__title">Người yêu cầu</h2>
          <div class="chips" id="bdKind">${[["store", "Cửa hàng"], ["audit", "Finance / Audit"], ["marketing", "Marketing"]].map(k => `<button type="button" class="chip" data-kind="${k[0]}" aria-pressed="${B.kind === k[0]}">${k[1]}</button>`).join("")}</div>
          ${B.kind !== "store" ? `<label class="field" style="margin-top:12px"><span class="field__label">Tài khoản người yêu cầu <span class="reqmark">*</span></span>
            <input class="input" id="bdReq" value="${esc(B.requester || (B.kind === "marketing" ? "dept-mkt-1" : ""))}" placeholder="${B.kind === "audit" ? "email công ty của người yêu cầu" : "dept-mkt"}" autocapitalize="none"></label>` : ""}
          <label class="field" style="margin-top:12px"><span class="field__label">${B.kind === "audit" ? "Nhóm cửa hàng (cùng miền, cách nhau bởi dấu ;)" : "Cửa hàng"} <span class="reqmark">*</span></span>
            ${B.kind === "audit" ? `<textarea class="textarea" id="bdStores" placeholder="OWNDAYS PARC MALL HCM; NIKE SAIGON CENTER HCM">${esc(B.stores.join("; "))}</textarea>`
              : `<select class="select" id="bdStore"><option value="">Chọn cửa hàng</option>${m.stores.map(s => `<option ${B.stores[0] === s[2] ? "selected" : ""}>${esc(s[2])}</option>`).join("")}</select>`}</label>
          <div id="bdOpt" style="margin-top:12px"></div>
        </div>
        <div class="section">
          <h2 class="section__title">Ca, ngày, lý do</h2>
          <div class="timepair">
            <label class="field" style="margin:0"><span class="field__label">Bắt đầu</span><select class="select" id="bdS"><option value="">--:--</option>${TIMES.map(t => `<option ${t === B.start ? "selected" : ""}>${t}</option>`).join("")}</select></label>
            <div class="timepair__arrow">→</div>
            <label class="field" style="margin:0"><span class="field__label">Kết thúc</span><select class="select" id="bdE"><option value="">--:--</option>${TIMES.map(t => `<option ${t === B.end ? "selected" : ""}>${t}</option>`).join("")}</select></label>
          </div>
          <div id="bdCal" style="margin-top:14px"></div>
          <div class="field__label" style="margin-top:14px">Lý do <span class="reqmark">*</span></div>
          <div class="chips reasons" id="bdReasons">${list.map(r => `<button type="button" class="chip chip--reason" data-reason="${esc(r.reason)}" aria-pressed="${r.reason === B.reason}">${esc(r.reason)}</button>`).join("")}</div>
          <label class="field" style="margin-top:12px"><span class="field__label">Ghi chú</span><input class="input" id="bdNote" value="${esc(B.note)}" maxlength="200"></label>
          <label class="field"><span class="field__label">Email tham chiếu (tiêu đề / ngày gửi) <span class="reqmark">*</span></span><input class="input" id="bdRef" value="${esc(B.ref)}" maxlength="200" placeholder="vd. Email 12/12 — ODS SGC xin bổ sung ca 10/12"></label>
          <div id="bdErr" class="notice notice--err" hidden></div>
          <button class="btn btn--primary" type="button" id="bdGo" style="margin-top:12px">Tạo yêu cầu nhập bù</button>
        </div>
      </div>`;
    const read = () => {
      B.requester = (view.querySelector("#bdReq") || {}).value || "";
      B.stores = B.kind === "audit" ? view.querySelector("#bdStores").value.split(/[;\n]/).map(x => x.trim()).filter(Boolean) : [view.querySelector("#bdStore").value].filter(Boolean);
      B.start = view.querySelector("#bdS").value; B.end = view.querySelector("#bdE").value; B.note = view.querySelector("#bdNote").value; B.ref = view.querySelector("#bdRef").value;
    };
    view.querySelector("#bdKind").addEventListener("click", e => { const b = e.target.closest("[data-kind]"); if (!b) return; read(); B.kind = b.dataset.kind; B.reason = ""; B.stores = []; B.requester = ""; renderBackdate(view); });
    const drawOpt = () => { const el = view.querySelector("#bdOpt"), sel = view.querySelector("#bdStore"), on = B.kind === "store" && sel && optBrand(sel.value); if (!on) B.position = "";
      el.innerHTML = on ? `<div class="field__label">Vị trí</div>${optChips(B.position)}` : ""; el.querySelectorAll("[data-opt]").forEach(b => b.addEventListener("click", () => { B.position = b.dataset.opt; drawOpt(); })); };
    drawOpt(); const bs = view.querySelector("#bdStore"); bs && bs.addEventListener("change", drawOpt);
    view.querySelector("#bdReasons").addEventListener("click", e => { const b = e.target.closest("[data-reason]"); if (!b) return; B.reason = b.dataset.reason; view.querySelectorAll("#bdReasons [data-reason]").forEach(x => x.setAttribute("aria-pressed", x === b)); });
    Calendar(view.querySelector("#bdCal"), Object.assign(B, { first: addDaysIso(today, -60), last: addDaysIso(today, 30), today, minDay: addDaysIso(today, -60), can: iso => iso >= addDaysIso(today, -60) && iso <= addDaysIso(today, 30) }), () => {});
    view.querySelector("#bdGo").addEventListener("click", async ev => {
      read(); const e = view.querySelector("#bdErr"); e.hidden = true;
      const payload = { start: B.start, end: B.end, reason: B.reason, note: B.note, backdateRef: B.ref, days: B.days };
      if (B.kind === "store") { payload.store = B.stores[0]; if (B.position) payload.position = B.position; } else { payload.requester = B.requester; if (B.kind === "audit") payload.stores = B.stores; else payload.store = B.stores[0]; }
      busy(ev.currentTarget, true, "Đang tạo…");
      const res = await api("backdate", { payload });
      busy(ev.currentTarget, false);
      if (!res.ok) { e.textContent = res.error; e.hidden = false; return; }
      toast(`Đã tạo ${res.code} · ${res.slots} slot chuyển cho TA.`);
      state.backdate = null; state.hr = null; if (state.ta) state.ta.shifts = null; renderBackdate(view);
    });
  }

  // ---- Inbox / Việc cần làm (all roles)
  function bellCount() { const u = (state.counts || {}).unread || 0, n = document.getElementById("bellN"); n.hidden = !u; n.textContent = u > 99 ? "99+" : u; }
  async function pollCounts() {
    if (!state.session) return;
    const c = await api("counts"); if (!c.ok) return;
    const prev = state.counts; state.counts = c;
    bellCount();
    if (document.getElementById("subnav")) drawNav();
    window.PTR_NOTIF.poll(c.unread);
    if (prev && document.getElementById("toAllNotif")) renderInbox(document.getElementById("view"));
  }
  // timesheets waiting for this HR person: TA side (checked by the store, returned by HRBP, store late) or HRBP side
  const attWork = () => { const c = state.counts || {}; return hasRole("ta", "ta_lead") ? (c.attTa || 0) + (c.attLate || 0) : hasRole("hrbp") ? c.attHr || 0 : 0; };
  // a requester's unread updates, without the notices of timesheets that are already listed as a task
  const reqNews = () => { const L = window.PTR_NOTIF.list(), ids = ((state.counts || {}).attTodo || []).map(b => b.id); return L && L.filter(i => !i.read && ids.indexOf(i.batch) < 0); };
  // tasks waiting for this person, as [key, html]; the notifications themselves are behind the bell (assets/notif.js)
  function todoCards() {
    const c = state.counts || {};
    if (isRequester() && c.attLocked) return [`<button type="button" class="todo" data-lock="1"><b>${c.attLocked}</b> bảng công chờ cửa hàng kiểm tra <span class="hint">Nhập mã PIN để mở</span></button>`];
    if (isRequester()) return (c.attTodo || []).map(b => `<button type="button" class="todo${b.late ? " is-late" : ""}" data-batch="${b.id}"><b>${b.back ? "TA trả lại bảng công" : "Kiểm tra bảng công"}</b> kỳ ${esc(b.period)} · ${esc(b.label)}
      <span class="hint">${b.late ? "Đã quá hạn, vui lòng xác nhận ngay" : "Hạn " + esc(dueLabel(b.dueAt))}${b.back && b.reason ? " · " + esc(b.reason) : ""}</span></button>`);
    return [
      c.attDraft && hasRole("ta", "ta_lead", "admin") ? `<button type="button" class="todo" data-att="draft"><b>${c.attDraft}</b> bảng công chưa gửi cửa hàng kiểm tra</button>` : "",
      c.attTa && hasRole("ta", "ta_lead", "admin") ? `<button type="button" class="todo" data-att="store_done"><b>${c.attTa}</b> bảng công chờ TA kiểm tra</button>` : "",
      c.attLate && hasRole("ta", "ta_lead", "admin") ? `<button type="button" class="todo" data-att="overdue"><b>${c.attLate}</b> bảng công cửa hàng quá hạn xác nhận</button>` : "",
      c.attHr && hasRole("hrbp", "manager", "admin") ? `<button type="button" class="todo" data-att="submitted"><b>${c.attHr}</b> bảng công chờ HRBP xác nhận</button>` : "",
      c.pending && hasRole("hrbp", "manager", "admin") ? `<button type="button" class="todo" data-go="approve"><b>${c.pending}</b> yêu cầu chờ duyệt${c.pendingUrgent ? ` · <span class="urgtag">${c.pendingUrgent} gấp</span>` : ""}</button>` : "",
      c.toAssign && hasRole("ta", "ta_lead", "manager", "admin") ? `<button type="button" class="todo" data-go="shifts"><b>${c.toAssign}</b> slot còn trống trong 14 ngày tới (phạm vi bạn xếp được)</button>` : "",
      c.resets && hasRole("admin") ? `<button type="button" class="todo" data-go="admin:users"><b>${c.resets}</b> tài khoản xin đặt lại mã PIN / mật khẩu</button>` : ""].filter(Boolean);
  }
  const dueLabel = ts => { const d = new Date(ts); return pad(d.getHours()) + ":" + pad(d.getMinutes()) + " " + pad(d.getDate()) + "/" + pad(d.getMonth() + 1); };
  function renderInbox(view) {
    const N = window.PTR_NOTIF, todo = todoCards(), mine = isRequester() ? reqNews() : [];
    view.innerHTML = `
      <div class="listhead"><div><h1 class="page-title">Việc cần làm</h1><p class="page-sub" style="margin:0"><button type="button" class="linkbtn" id="toAllNotif">Tất cả thông báo</button></p></div></div>
      ${todo.length ? `<div class="todos formcol">${todo.join("")}</div>` : ""}
      ${!mine ? `<div class="skeleton"></div>` : mine.length ? `${todo.length ? `<h2 class="notif__part">Thông báo mới</h2>` : ""}<div class="card inbox formcol" id="todoList">${mine.map(N.row).join("")}</div>` : todo.length ? ""
        : `<div class="card empty"><div class="empty__icon">✓</div><div>Không có việc cần làm.</div></div>`}`;
    view.querySelector("#toAllNotif").addEventListener("click", goNotif);
    view.querySelectorAll("[data-go]").forEach(b => b.addEventListener("click", () => goHR(b.dataset.go)));
    view.querySelectorAll("[data-batch]").forEach(b => b.addEventListener("click", () => window.PTR_ATT.openBatch(Number(b.dataset.batch))));
    view.querySelectorAll("[data-lock]").forEach(b => b.addEventListener("click", () => { state.tab = "att"; renderMain(); }));
    view.querySelectorAll("[data-att]").forEach(b => b.addEventListener("click", () => window.PTR_ATT.openList(b.dataset.att)));
    if (mine && mine.length) N.wire(view);
  }
  function goNotif() { if (!leaveOK()) return; if (isRequester()) { state.tab = "notif"; renderMain(); } else { state.taTab = "notif"; renderHR(); } window.scrollTo(0, 0); }
  // what a notification leads to; "page" = it leaves the current page
  function openNotice(it) {
    if (it.batch && sess().noPin) { state.tab = "att"; renderMain(); return "page"; }
    if (it.batch) { window.PTR_ATT.openBatch(it.batch); return "page"; }
    if (it.action === "reset_request" && hasRole("admin")) { goHR("admin:users"); return "page"; }
    if (it.ticket) (async () => {
      if (isRequester()) { if (!state.list) await loadList(); const r = state.list && state.list.requests.find(x => x.id === it.ticket); if (r) openDetail(state.list, r.row); }
      else { const res = await api("list", { scope: "all", since: null }); if (res.ok) { const r = res.requests.find(x => x.id === it.ticket); if (r) openDetail(res, r.row); } }
    })();
    return "";
  }

  // ---- Password / PIN change (self-serve; forced on first login)
  function openPassword(force, typedOld) {
    const pin = sess().role === "store" || (sess().role === "dept" && !/@/.test(sess().account || ""));
    const body = openModal(`
      <h2 class="modal__title" id="modalTitle">${force ? "Đặt " + (pin ? "mã PIN" : "mật khẩu") + " mới" : "Đổi " + (pin ? "mã PIN" : "mật khẩu")}</h2>
      <p class="hint" style="margin:0 0 12px">${force ? "Đây là lần đăng nhập đầu tiên hoặc Admin vừa đặt lại mật khẩu cho bạn. Vui lòng đổi để tiếp tục." : ""}
        ${pin ? "Mã PIN gồm 6 ký tự. Bạn vui lòng báo mã mới cho đồng nghiệp cùng cửa hàng/ bộ phận." : "Mật khẩu ít nhất 8 ký tự."}</p>
      ${force && typedOld ? "" : `<label class="field"><span class="field__label">${pin ? "Mã PIN" : "Mật khẩu"} hiện tại</span><input class="input" id="pwOld" type="password" ${pin ? 'inputmode="numeric"' : ""} autocomplete="current-password"></label>`}
      <label class="field"><span class="field__label">${pin ? "Mã PIN" : "Mật khẩu"} mới</span><input class="input" id="pwNew" type="password" ${pin ? 'inputmode="numeric" maxlength="6"' : ""} autocomplete="new-password"></label>
      <label class="field"><span class="field__label">Nhập lại</span><input class="input" id="pwNew2" type="password" ${pin ? 'inputmode="numeric" maxlength="6"' : ""} autocomplete="new-password"></label>
      <div id="pwErr" class="notice notice--err" hidden></div>
      <div class="modal__actions">${force ? `<button class="btn btn--ghost" type="button" id="pwOut">Đăng xuất</button>` : `<button class="btn btn--ghost" type="button" data-close>Hủy</button>`}
        <button class="btn btn--primary" type="button" id="pwOk">Lưu</button></div>`);
    if (force) { const bd = document.querySelector("#modal .modal__backdrop"); bd.removeAttribute("data-close"); }
    const out = body.querySelector("#pwOut"); out && out.addEventListener("click", () => { closeModal(); document.querySelector("#modal .modal__backdrop").setAttribute("data-close", ""); logout(false); });
    body.querySelector("#pwOk").addEventListener("click", async ev => {
      const e = body.querySelector("#pwErr"), old = force && typedOld ? typedOld : body.querySelector("#pwOld").value, n1 = body.querySelector("#pwNew").value, n2 = body.querySelector("#pwNew2").value;
      const bad = pin ? !/^\d{6}$/.test(n1) && "Mã PIN gồm đúng 6 chữ số." : n1.length < 8 && "Mật khẩu cần ít nhất 8 ký tự.";
      if (bad) { e.textContent = bad; e.hidden = false; return; }
      if (n1 !== n2) { e.textContent = "Hai lần nhập không khớp."; e.hidden = false; return; }
      if (n1 === old) { e.textContent = "Vui lòng chọn " + (pin ? "mã PIN" : "mật khẩu") + " khác mã hiện tại."; e.hidden = false; return; }
      busy(ev.currentTarget, true, "Đang lưu…");
      const res = await api("change_password", { old, password: n1 });
      if (!res.ok) { busy(ev.currentTarget, false); e.textContent = res.error; e.hidden = false; return; }
      document.querySelector("#modal .modal__backdrop").setAttribute("data-close", "");
      closeModal(); toast("Đã đổi " + (pin ? "mã PIN" : "mật khẩu") + ".");
      if (force) { sess().mustChange = false; saveSession(state.session); startApp(); }
    });
  }

  async function loadTA(silent) {
    const T = state.ta; T.loading = true; if (!silent) drawTA();
    const [a, b] = await Promise.all([api("ta_shifts"), T.cands ? Promise.resolve({ ok: true, candidates: T.cands, hours: T.hours, maxHoursMonth: T.maxH }) : api("ta_candidates")]);
    T.loading = false;
    if (a.ok) { T.shifts = a.shifts; T.today = a.today; T.from = a.from; } else if (!a.relogin) toast(a.error, true);
    if (b.ok) { T.cands = b.candidates; T.hours = b.hours || {}; T.maxH = Number(b.maxHoursMonth || state.meta.maxHoursMonth || 90); T.maxHl = Number(b.maxHoursHl) || T.maxH; } else if (!b.relogin) toast(b.error, true);
    if (state.session && !silent) drawTA();
  }

  function shiftStats(x, today) {
    let open = 0, total = 0, filled = 0, pastOpen = 0; const openDays = [];
    Object.keys(x.dates).sort().forEach(d => {
      const o = x.dates[d];
      if (d < today) { if (o.open) pastOpen++; return; }
      open += o.open; total += o.total; filled += o.filled; if (o.open) openDays.push(d);
    });
    return { open, total, filled, openDays, pastOpen };
  }

  function drawTA() {
    const T = state.ta, view = document.getElementById("view"); if (!view || state.taTab !== "shifts") return;
    const canPick = hasRole("ta", "ta_lead", "manager", "admin");
    T.mode = canPick ? (T.mode || "shift") : "shift"; T.sel = T.sel || new Map(); T.past = T.past || new Set();
    if (T.shifts && T.mode === "person") { drawPersonMode(view); return; }
    if (!T.shifts) { view.innerHTML = `<h1 class="page-title">Ca cần xếp</h1><p class="page-sub">Đang tải ca và danh sách ứng viên…</p><div class="reqs"><div class="skeleton"></div><div class="skeleton"></div></div>`; return; }
    const today = T.today, q = normTxt(T.q), lead = sess().lead;
    const cities = [...new Set(T.shifts.map(x => x.city))].sort((a, b) => a.localeCompare(b, "vi"));
    let list = T.shifts.map(x => Object.assign({ st: shiftStats(x, today) }, x));
    const mine = list.filter(x => x.mine);
    const mineShifts = mine.filter(x => x.st.open).length, mineOpen = mine.reduce((a, x) => a + x.st.open, 0);
    list = list.filter(x => (T.scope === "all" || x.mine) && (!T.city || x.city === T.city) && (!T.openOnly || x.st.open || x.st.pastOpen)
      && (!q || normTxt([x.store, x.brand, x.code, x.city, x.owner].join(" ")).indexOf(q) >= 0));
    list.sort((a, b) => (b.mine - a.mine) || ((b.urgent && b.st.open ? 1 : 0) - (a.urgent && a.st.open ? 1 : 0)) || ((a.st.openDays[0] || "9") < (b.st.openDays[0] || "9") ? -1 : (a.st.openDays[0] || "9") > (b.st.openDays[0] || "9") ? 1 : 0) || b.st.open - a.st.open);
    const shown = list.slice(0, 120);
    view.innerHTML = `
      <div class="listhead">
        <div><h1 class="page-title">${hasRole("hrbp") ? "Ca & người đã xếp" : "Ca cần xếp"}</h1>
          <p class="page-sub" style="margin:0">${hasRole("hrbp") ? "HRBP xem được mọi ca, không xếp người." : `${hasRole("ta_lead") ? "TA Lead · phạm vi cả nhóm." : hasRole("manager", "admin") ? "Toàn quyền xếp mọi ca." : "Bạn xếp được:"} <b>${mineShifts}</b> ca còn trống · <b>${mineOpen}</b> slot từ hôm nay.${canPick ? "<br>Chạm các <b>ngày còn trống</b> (nhiều cửa hàng cũng được) rồi bấm <b>Chọn người</b>." : ""}`}</p></div>
        <button class="btn btn--ghost btn--sm" type="button" id="taReload">${T.loading ? SPIN : "↻"} Làm mới</button>
      </div>
      ${canPick ? modeSegHTML(T) : ""}
      <div class="tafilters">
        ${hasRole("hrbp") ? "" : `<div class="seg"><button type="button" class="chip" data-scope="mine" aria-pressed="${T.scope === "mine"}">Tôi xếp được</button><button type="button" class="chip" data-scope="all" aria-pressed="${T.scope === "all"}">${hasRole("ta") ? "Cả nhóm (chỉ xem ca của bạn khác)" : "Tất cả"}</button></div>`}
        <input class="input" id="taQ" type="search" placeholder="Tìm cửa hàng / brand / mã ca / TA…" value="${esc(T.q)}" autocomplete="off">
        <select class="select" id="taCity"><option value="">Tất cả tỉnh / thành</option>${cities.map(c => `<option ${c === T.city ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
        <label class="check"><input type="checkbox" id="taOpen" ${T.openOnly ? "checked" : ""}> Chỉ ca còn trống</label>
      </div>
      ${shown.length ? `<div class="reqs">${shown.map(taCardHTML).join("")}</div>${list.length > shown.length ? `<p class="hint" style="text-align:center">Hiện ${shown.length}/${list.length} ca. Dùng ô tìm kiếm hoặc lọc tỉnh để thu hẹp.</p>` : ""}`
        : `<div class="card empty"><div class="empty__icon">✓</div><div>${T.scope === "mine" ? "Không còn ca trống nào trong phạm vi của bạn." : "Không có ca phù hợp bộ lọc."}</div></div>`}`;
    view.querySelector("#taReload").addEventListener("click", () => loadTA());
    view.querySelectorAll("[data-scope]").forEach(b => b.addEventListener("click", () => { T.scope = b.dataset.scope; drawTA(); }));
    const qi = view.querySelector("#taQ");
    qi.addEventListener("input", () => { T.q = qi.value; clearTimeout(T.qt); T.qt = setTimeout(() => { drawTA(); const n = document.getElementById("taQ"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); });
    view.querySelector("#taCity").addEventListener("change", e => { T.city = e.target.value; drawTA(); });
    view.querySelector("#taOpen").addEventListener("change", e => { T.openOnly = e.target.checked; drawTA(); });
    view.querySelectorAll("[data-ta-open]").forEach(b => b.addEventListener("click", () => openTAShift(b.dataset.taOpen)));
    bindFT(view, id => T.shifts.find(s => s.row === id));
    bindModeSeg(view);
    const bindSlots = root => root.querySelectorAll("[data-slot]").forEach(b => b.addEventListener("click", () => {
      const k = b.dataset.slot;
      if (T.sel.has(k)) T.sel.delete(k); else { const sl = slotOf(k); if (sl) T.sel.set(k, sl); }
      b.classList.toggle("is-sel", T.sel.has(k)); b.setAttribute("aria-pressed", T.sel.has(k));
      drawSelBar();
    }));
    const bindPast = root => root.querySelectorAll("[data-past]").forEach(b => b.addEventListener("click", () => {
      const id = Number(b.dataset.past), x = list.find(s => s.id === id), card = b.closest(".req");
      if (T.past.has(id)) T.past.delete(id); else T.past.add(id);
      const box = document.createElement("div"); box.innerHTML = taCardHTML(x); const next = box.firstElementChild, from = card.querySelector(".datelist"), to = next.querySelector(".datelist");
      from.replaceWith(to); bindSlots(to); bindPast(to); to.querySelector("[data-past]").focus({ preventScroll: true });
    }));
    bindSlots(view); bindPast(view);
    drawSelBar();
  }

  // ================================================================ TA assignment, both ways
  // "Theo ca": tick open days on any cards (several requests) → Chọn người → check → save.
  // "Theo người": pick a part-timer → only slots with no time clash and within the monthly hours → tick → save.
  function modeSegHTML(T) {
    return `<div class="seg viewseg"><button type="button" class="chip" data-mode="shift" aria-pressed="${T.mode === "shift"}">Theo ca</button><button type="button" class="chip" data-mode="person" aria-pressed="${T.mode === "person"}">Theo người</button></div>`;
  }
  function bindModeSeg(view) {
    view.querySelectorAll("[data-mode]").forEach(b => b.addEventListener("click", () => { state.ta.mode = b.dataset.mode; drawTA(); }));
  }
  const shiftHrs = (a, b) => { const h = hoursSplit(a + "-" + b); return Math.round((h.day + h.night) * 10) / 10; };
  // monthly limit in converted hours: lower from 2027 for anyone with a shift in Hạ Long that month (the database has the last word)
  const HL_CITY = "Quảng Ninh";
  function capFor(mo, city, info) {
    const T = state.ta, base = Number((info || {}).maxHoursMonth) || T.maxH || 90, hl = Number((info || {}).maxHoursHl) || T.maxHl || base;
    return mo >= "2027-01" && (city === HL_CITY || ((info || {}).hlMonths || []).indexOf(mo) >= 0) ? Math.min(base, hl) : base;
  }
  const incomeHTML = r => (r.incomeOver || []).length ? `<div class="notice notice--err" style="margin-top:8px"><span class="notice__icon">!</span><div><b>Thu nhập dự kiến ${r.incomeOver.map(monLabel).join(", ")} vượt mức tối đa / tháng</b> theo quy định 2027. Ca vẫn được lưu; vui lòng cân nhắc xếp bớt.</div></div>` : "";
  const monLabel = mo => "T" + Number(mo.slice(5, 7)) + "/" + mo.slice(2, 4);
  function slotOf(k) {
    const T = state.ta, [id, d] = k.split("|"), x = T.shifts.find(s => String(s.id) === id);
    if (!x || !x.dates[d]) return null;
    return { key: k, ticket: x.id, code: x.code, store: x.store, city: x.city, date: d, start: x.start, end: x.end, hrs: shiftHrs(x.start, x.end), urgent: !!x.dates[d].urgent };
  }
  // all open slots the caller can assign, from T.from on
  function openSlots() {
    const T = state.ta, out = [];
    T.shifts.filter(x => x.mine).forEach(x => Object.keys(x.dates).forEach(d => { if (d >= T.from && x.dates[d].open > 0) out.push(slotOf(x.id + "|" + d)); }));
    return out.filter(Boolean).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.start < b.start ? -1 : 1);
  }
  const absMin = (iso, hhmm) => Math.round(toDate(iso).getTime() / 60000) + (+hhmm.slice(0, 2)) * 60 + (+hhmm.slice(3, 5));
  function span(date, start, end) { const a = absMin(date, start); let b = absMin(date, end); if (b <= a) b += 1440; return [a, b]; }
  const overlaps = (p, q) => { const [a, b] = span(p.date, p.start, p.end), [c, d] = span(q.date, q.start, q.end); return a < d && c < b; };
  // Why a slot can't go to this person, given the other slots already chosen ("" = fits)
  function whyNot(info, slot, chosen) {
    const T = state.ta, x = T.shifts.find(s => s.id === slot.ticket);
    if (x && x.dates[slot.date] && x.dates[slot.date].people.some(p => p.msnv === info.msnv)) return "Đã xếp người này vào ca này";
    const b = info.busy.find(b => !(b.ticket === slot.ticket && b.date === slot.date) && overlaps(b, slot));
    if (b) return `Trùng ca ${b.start}–${b.end} ${dm(b.date)} tại ${b.store}`;
    const c = chosen.find(o => o.key !== slot.key && overlaps(o, slot));
    if (c) return `Trùng với ca đã chọn ${c.start}–${c.end} ${dm(c.date)} tại ${c.store}`;
    const mo = slot.date.slice(0, 7), cap = capFor(mo, chosen.concat(slot).some(o => o.city === HL_CITY && o.date.slice(0, 7) === mo) ? HL_CITY : slot.city, info);
    const used = Number((info.hours || {})[mo] || 0) + chosen.filter(o => o.key !== slot.key && o.date.slice(0, 7) === mo).reduce((a, o) => a + o.hrs, 0);
    if (used + slot.hrs > cap + 1e-9) return `Vượt ${fmtN(cap, 1)} giờ ${monLabel(mo)} (còn ${fmtN(Math.max(0, cap - used), 1)} giờ, ca này ${fmtN(slot.hrs, 1)} giờ)`;
    return "";
  }
  function hoursBarsHTML(info, chosen, months) {
    return `<div class="hoursrow">${months.map(mo => { const cap = capFor(mo, chosen.some(o => o.city === HL_CITY && o.date.slice(0, 7) === mo) ? HL_CITY : "", info), p = Number((info.hours || {})[mo] || 0) + chosen.filter(o => o.date.slice(0, 7) === mo).reduce((a, o) => a + o.hrs, 0), left = Math.max(0, cap - p);
      return `<div class="hourscell${left < 4 ? " is-low" : ""}"><div class="hourscell__top"><b>${monLabel(mo)}</b><span>${fmtN(p, 1)}/${fmtN(cap, 1)}h · còn <b>${fmtN(left, 1)}h</b></span></div>
        <div class="progress"><div class="progress__ok" style="width:${Math.min(100, p / cap * 100)}%"></div></div></div>`; }).join("")}</div>`;
  }
  function slotRowHTML(sl, why, on, disabled) {
    return `<label class="slotrow${why ? " is-no" : ""}${on ? " is-on" : ""}"><input type="checkbox" data-pick-slot="${esc(sl.key)}" ${on ? "checked" : ""} ${disabled ? "disabled" : ""}>
      <span class="slotrow__main"><b>${dowDm(sl.date)} · ${sl.start}–${sl.end}</b>${sl.urgent ? ' <span class="urgtag">GẤP</span>' : ""}<span class="hint"> · ${fmtN(sl.hrs, 1)} giờ</span>
        <span class="slotrow__store">${esc(sl.store)} · ${esc(sl.city)} <span class="mono hint">${esc(sl.code)}</span></span>
        ${why ? `<span class="slotrow__why">⚠ ${esc(why)}</span>` : ""}</span></label>`;
  }
  // candidates, best first: hours left in the months that matter, then same city
  function candListHTML2(q, months, hrs, city) {
    const T = state.ta, t = normTxt(q), cap = capFor(months[0] || "", city);
    if (!T.cands) return `<div class="hint" style="padding:12px">Đang tải danh sách part-timer…</div>`;
    const rows = T.cands.filter(c => !t || normTxt([c.name, c.phone, c.msnv].join(" ")).indexOf(t) >= 0 || (c.phone || "").indexOf(q.replace(/\D/g, "") || "~") >= 0)
      .map(c => { const left = months.map(mo => ({ mo, left: Math.max(0, cap - Number(((T.hours || {})[c.msnv] || {})[mo] || 0)) }));
        const room = left.length ? Math.min(...left.map(l => l.left)) : cap, same = city && cityKey(c.area) === cityKey(city);
        return { c, left, score: (room >= hrs ? 4 : 0) + (same ? 2 : 0) }; })
      .sort((a, b) => b.score - a.score || a.c.name.localeCompare(b.c.name, "vi")).slice(0, 40);
    return rows.length ? rows.map(r => `<button type="button" class="storeopt" data-pp="${esc(r.c.msnv)}">
        <span class="candav" aria-hidden="true">${esc((r.c.name.split(" ").pop() || "?").charAt(0))}</span>
        <span style="flex:1;min-width:0"><span class="storeopt__name">${esc(r.c.name)}</span>
          <span class="storeopt__meta">${esc(r.c.msnv)} · ${esc(r.c.phone || "")} · ${esc(r.c.area || "?")}</span></span>
        <span class="candtags">${r.left.slice(0, 2).map(l => `<span class="tag ${l.left >= hrs ? "tag--ok" : "tag--warn"}">${l.left >= hrs ? `còn ${fmtN(l.left, 1)}h ${monLabel(l.mo)}` : `hết giờ ${monLabel(l.mo)}`}</span>`).join("")}</span>
      </button>`).join("") : `<div class="hint" style="padding:12px">Không tìm thấy part-timer (chỉ người đã xác nhận thông tin và có MSNV).</div>`;
  }
  function drawSelBar() {
    const T = state.ta; let bar = document.getElementById("selBar");
    if (!T || !T.sel || !state.session || !T.sel.size || T.mode !== "shift" || state.taTab !== "shifts") { if (bar) bar.remove(); document.body.classList.remove("has-selbar"); return; }
    const sl = [...T.sel.values()], stores = new Set(sl.map(s => s.store)).size, hrs = sl.reduce((a, s) => a + s.hrs, 0);
    if (!bar) { bar = document.createElement("div"); bar.id = "selBar"; bar.className = "selbar"; document.body.appendChild(bar); }
    document.body.classList.add("has-selbar");
    bar.innerHTML = `<div class="selbar__in"><div><b>${sl.length}</b> ca đã chọn · ${stores} cửa hàng · ${fmtN(hrs, 1)} giờ</div>
      <div style="display:flex;gap:8px"><button type="button" class="btn btn--ghost btn--sm" id="selClear">Bỏ chọn</button><button type="button" class="btn btn--primary btn--sm" id="selGo">Chọn người →</button></div></div>`;
    bar.querySelector("#selClear").addEventListener("click", () => { T.sel.clear(); drawTA(); });
    bar.querySelector("#selGo").addEventListener("click", () => pickPersonFor([...T.sel.values()]));
  }
  // "Theo ca" step 2: choose who takes the selected slots
  function pickPersonFor(slots) {
    const months = [...new Set(slots.map(s => s.date.slice(0, 7)))].sort(), hrs = Math.max(...slots.map(s => s.hrs));
    const city = (Object.entries(slots.reduce((a, s) => (a[s.city] = (a[s.city] || 0) + 1, a), {})).sort((a, b) => b[1] - a[1])[0] || [""])[0];
    let q = "";
    const body = openModal(`<h2 class="modal__title" id="modalTitle">Chọn người cho ${slots.length} ca</h2>
      <p class="hint" style="margin:0 0 10px">${[...new Set(slots.map(s => s.store))].map(esc).join(" · ")}</p>
      <input class="input" id="ppQ" type="search" placeholder="Tìm tên / SĐT / MSNV…" autocomplete="off">
      <div class="storelist" id="ppList" style="margin-top:8px">${candListHTML2(q, months, hrs, city)}</div>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Đóng</button></div>`, true);
    const qi = body.querySelector("#ppQ"); setTimeout(() => qi.focus(), 50);
    qi.addEventListener("input", () => { q = qi.value; body.querySelector("#ppList").innerHTML = candListHTML2(q, months, hrs, city); });
    body.querySelector("#ppList").addEventListener("click", async e => {
      const b = e.target.closest("[data-pp]"); if (!b) return;
      b.disabled = true; const info = await api("ta_person", { msnv: b.dataset.pp });
      if (!info.ok) { b.disabled = false; return toast(info.error, true); }
      reviewAssign(info, slots);
    });
  }
  // shared last step: each slot with ✓ or the reason it can't go to this person; save the ticked ones
  function reviewAssign(info, slots, result) {
    const chosen = [];
    slots.slice().sort((a, b) => a.date < b.date ? -1 : 1).forEach(s => { if (!whyNot(info, s, chosen)) chosen.push(s); });
    const on = new Set(chosen.map(s => s.key));
    const draw = () => {
      const picked = slots.filter(s => on.has(s.key)), months = [...new Set(slots.map(s => s.date.slice(0, 7)))].sort();
      const body = openModal(`<h2 class="modal__title" id="modalTitle">Xếp ${esc(info.name)}</h2>
        <div class="hint" style="margin-bottom:8px">MSNV ${esc(info.msnv)} · tối đa ${fmtN(Number(info.maxHoursMonth) || 90, 1)} giờ quy đổi/tháng (Hạ Long ${fmtN(Number(info.maxHoursHl) || 84, 1)} giờ) (giờ đêm, lễ tính nhiều hơn), tính mọi cửa hàng</div>
        ${hoursBarsHTML(info, picked, months)}
        ${result ? assignResultHTML(result) : ""}
        <h3 class="subhead">Ca sẽ xếp <span class="hint">(${picked.length}/${slots.length})</span></h3>
        <div class="slotlist">${slots.map(s => { const why = on.has(s.key) ? "" : whyNot(info, s, picked); return slotRowHTML(s, why, on.has(s.key), !!why && !on.has(s.key)); }).join("")}</div>
        <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>${result ? "Đóng" : "Quay lại"}</button>
          ${picked.length ? `<button class="btn btn--primary" type="button" id="raSave">Lưu ${picked.length} ca</button>` : ""}</div>`, true);
      body.querySelectorAll("[data-pick-slot]").forEach(c => c.addEventListener("change", () => { if (c.checked) on.add(c.dataset.pickSlot); else on.delete(c.dataset.pickSlot); draw(); }));
      const sv = body.querySelector("#raSave");
      sv && sv.addEventListener("click", async () => {
        busy(sv, true, "Đang lưu…");
        const res = await saveMany(info.msnv, picked);
        if (!res.ok) { busy(sv, false); return toast(res.error, true); }
        const T = state.ta; res.results.forEach(r => (r.added || []).forEach(d => T.sel.delete(r.ticket + "|" + d)));
        await loadTA(true); drawTA();
        const left = slots.filter(s => !res.results.some(r => r.ticket === s.ticket && (r.added || []).indexOf(s.date) >= 0));
        const fresh = await api("ta_person", { msnv: info.msnv });
        reviewAssign(fresh.ok ? fresh : info, left.map(s => slotOf(s.key)).filter(Boolean), res);
      });
    };
    draw();
  }
  async function saveMany(msnv, picked) {
    const by = {}; picked.forEach(s => { (by[s.ticket] = by[s.ticket] || []).push(s.date); });
    const res = await api("ta_assign_many", { msnv, items: Object.keys(by).map(t => ({ ticket: Number(t), dates: by[t] })) });
    if (res.ok && res.msnv) { const T = state.ta; T.hours = T.hours || {}; T.hours[res.msnv] = res.hours || {}; }
    return res;
  }
  function assignResultHTML(r) {
    const fails = []; (r.results || []).forEach(x => { if (x.error) fails.push(`${x.code}: ${x.error}`); Object.keys(x.fails || {}).forEach(d => fails.push(`${x.code} ${dm(d)}: ${x.fails[d]}`)); });
    return `${r.added ? `<div class="notice notice--ok" style="margin-top:10px"><span class="notice__icon">✓</span><div>Đã xếp <b>${r.added}</b> ca. Cửa hàng / người yêu cầu đã được báo.</div></div>` : ""}` +
      (fails.length ? `<div class="notice notice--err" style="margin-top:8px"><span class="notice__icon">!</span><div>Không xếp được:<br>${fails.map(esc).join("<br>")}</div></div>` : "") + incomeHTML(r);
  }
  // "Theo người": person first, then only the slots that fit
  function drawPersonMode(view) {
    const T = state.ta; T.pq = T.pq || ""; T.pon = T.pon || new Set();
    const info = T.pinfo, all = openSlots();
    const months = [...new Set(all.map(s => s.date.slice(0, 7)))].sort().slice(0, 3);
    let body;
    if (!info) {
      body = `<input class="input" id="pmQ" type="search" placeholder="Tìm part-timer theo tên / SĐT / MSNV…" autocomplete="off" value="${esc(T.pq)}">
        <div class="storelist" id="pmList" style="margin-top:8px">${candListHTML2(T.pq, months, 4, "")}</div>`;
    } else {
      const picked = all.filter(s => T.pon.has(s.key));
      T.pon.forEach(k => { if (!all.some(s => s.key === k)) T.pon.delete(k); });
      const rows = all.map(s => ({ s, why: T.pon.has(s.key) ? "" : whyNot(info, s, picked) }));
      const fit = rows.filter(r => !r.why), hidden = rows.length - fit.length, every = T.pshowAll ? rows : fit;
      const isOld = r => r.s.date < T.today, old = every.filter(isOld).length, shown = every.filter(r => T.ppast || !isOld(r) || T.pon.has(r.s.key));
      const byDate = {}; shown.forEach(r => { (byDate[r.s.date] = byDate[r.s.date] || []).push(r); });
      const mine = info.busy.filter(b => b.date >= T.today);
      body = `<div class="personcard"><div><div class="personrow__name">${esc(info.name)}</div><div class="hint">MSNV ${esc(info.msnv)}${info.active ? "" : ' · <span class="reqmark">không còn trong danh sách đã xác nhận</span>'}</div></div>
          <button type="button" class="btn btn--ghost btn--sm" id="pmChange">Đổi người</button></div>
        <div class="hint" style="margin:10px 0 4px"><b>Giờ đã xếp / tháng</b> (tối đa ${fmtN(Number(info.maxHoursMonth) || 90, 1)} giờ, tính mọi cửa hàng)</div>
        ${hoursBarsHTML(info, picked, [...new Set(months.concat(picked.map(s => s.date.slice(0, 7))))].sort())}
        <details class="peoplebox"><summary class="subhead">Ca đang làm <span class="hint">(${mine.length} từ hôm nay)</span></summary>
          ${mine.length ? `<div class="datelist">${mine.map(b => `<span class="datepill" title="${esc(b.store)}">${dowDm(b.date)} ${b.start}–${b.end}</span>`).join("")}</div>` : `<p class="hint">Chưa có ca nào.</p>`}</details>
        <h3 class="subhead">Ca phù hợp <span class="hint">· còn trống, trong phạm vi bạn xếp, không trùng giờ, còn đủ giờ tháng</span></h3>
        ${hidden ? `<label class="check" style="margin-bottom:8px"><input type="checkbox" id="pmAll" ${T.pshowAll ? "checked" : ""}> Hiện cả ${hidden} ca không phù hợp (kèm lý do)</label>` : ""}
        ${old ? `<button type="button" class="datepill pasttgl" id="pmPast" aria-expanded="${!!T.ppast}" style="margin-bottom:8px">${T.ppast ? "‹ Ẩn ca ngày đã qua" : `${old} ca ngày đã qua ›`}</button>` : ""}
        ${Object.keys(byDate).length ? `<div class="slotlist">${Object.keys(byDate).sort().map(d => byDate[d].map(r => slotRowHTML(r.s, r.why, T.pon.has(r.s.key), !!r.why)).join("")).join("")}</div>`
          : `<div class="card empty" style="padding:22px"><div>${old ? "Không còn ca nào phù hợp từ hôm nay trở đi." : "Không còn ca nào phù hợp với người này trong phạm vi bạn xếp."}</div></div>`}
        ${T.presult ? assignResultHTML(T.presult) : ""}
        ${picked.length ? `<div class="pmsave"><div><b>${picked.length}</b> ca · ${fmtN(picked.reduce((a, s) => a + s.hrs, 0), 1)} giờ</div><button type="button" class="btn btn--primary" id="pmSave">Lưu ${picked.length} ca</button></div>` : ""}`;
    }
    view.innerHTML = `<div class="listhead"><div><h1 class="page-title">Ca cần xếp</h1>
        <p class="page-sub" style="margin:0">Chọn part-timer trước, hệ thống chỉ gợi ý các ca hợp với người đó.</p></div>
        <button class="btn btn--ghost btn--sm" type="button" id="taReload">${T.loading ? SPIN : "↻"} Làm mới</button></div>
      ${modeSegHTML(T)}
      <div class="card pad formcol">${body}</div>`;
    bindModeSeg(view); drawSelBar();
    view.querySelector("#taReload").addEventListener("click", async () => { await loadTA(true); if (T.pinfo) { const f = await api("ta_person", { msnv: T.pinfo.msnv }); if (f.ok) T.pinfo = f; } drawTA(); });
    if (!info) {
      const qi = view.querySelector("#pmQ");
      qi.addEventListener("input", () => { T.pq = qi.value; view.querySelector("#pmList").innerHTML = candListHTML2(T.pq, months, 4, ""); });
      view.querySelector("#pmList").addEventListener("click", async e => {
        const b = e.target.closest("[data-pp]"); if (!b) return; b.disabled = true;
        const f = await api("ta_person", { msnv: b.dataset.pp }); if (!f.ok) { b.disabled = false; return toast(f.error, true); }
        T.pinfo = f; T.pon = new Set(); T.presult = null; drawTA();
      });
      return;
    }
    view.querySelector("#pmChange").addEventListener("click", () => { T.pinfo = null; T.pon = new Set(); T.presult = null; drawTA(); });
    const pp = view.querySelector("#pmPast"); pp && pp.addEventListener("click", () => { T.ppast = !T.ppast; drawTA(); });
    const sa = view.querySelector("#pmAll"); sa && sa.addEventListener("change", () => { T.pshowAll = sa.checked; drawTA(); });
    view.querySelectorAll("[data-pick-slot]").forEach(c => c.addEventListener("change", () => { if (c.checked) T.pon.add(c.dataset.pickSlot); else T.pon.delete(c.dataset.pickSlot); T.presult = null; drawTA(); }));
    const sv = view.querySelector("#pmSave");
    sv && sv.addEventListener("click", async () => {
      busy(sv, true, "Đang lưu…");
      const res = await saveMany(info.msnv, all.filter(s => T.pon.has(s.key)));
      if (!res.ok) { busy(sv, false); return toast(res.error, true); }
      T.presult = res; T.pon = new Set();
      await loadTA(true); const f = await api("ta_person", { msnv: info.msnv }); if (f.ok) T.pinfo = f; drawTA();
    });
  }

  // days already past are folded behind one pill; tap it to see every day (a ticked day always stays visible)
  const pastLabel = (n, open) => open ? "‹ Ẩn ngày đã qua" : `${n} ngày đã qua ›`;
  function taCardHTML(x) {
    const st = x.st, pct = st.total ? Math.round(st.filled / st.total * 100) : 0, n = { reason: x.reason, note: x.note };
    const T = state.ta, pickable = x.mine && T.mode === "shift" && hasRole("ta", "ta_lead", "manager", "admin");
    const pickDays = pickable ? Object.keys(x.dates).filter(d => d >= T.from && x.dates[d].open > 0).sort() : [];
    const past = pickDays.filter(d => d < T.today), more = !!T.past && T.past.has(x.id);
    const pills = pickable
      ? (past.length ? `<button type="button" class="datepill pasttgl" data-past="${x.id}" aria-expanded="${more}">${pastLabel(past.length, more)}</button>` : "") + pickDays.map(d => { const k = x.id + "|" + d, on = T.sel.has(k);
          return `<button type="button" class="datepill slotpick${x.dates[d].urgent ? " is-urgent" : ""}${d < T.today ? " is-past" : ""}${on ? " is-sel" : ""}"${d < T.today && !more && !on ? " hidden" : ""} data-slot="${k}" aria-pressed="${on}" title="Chọn ngày này để xếp người">${dowDm(d)} <b>·${x.dates[d].open}</b></button>`; }).join("")
      : st.openDays.slice(0, 6).map(d => `<span class="datepill${x.dates[d].urgent ? " is-urgent" : ""}">${dowDm(d)} <b>·${x.dates[d].open}</b></span>`).join("") + (st.openDays.length > 6 ? `<span class="datepill">+${st.openDays.length - 6}</span>` : "");
    return `<article class="card req${x.mine ? "" : " is-ro"}">
      <div class="req__store">${esc(x.store)}<span class="hint"> · ${esc(x.city)}${x.type !== "store" ? " · " + esc(TYPE_LABEL[x.type] || x.type) : ""}</span></div>
      <div class="req__top"><div><div class="req__time">${shiftLabel(x.start, x.end)}${x.urgent ? ' <span class="urgtag">GẤP</span>' : ""}</div><div class="req__code">${esc(x.code)} · ${esc(x.position || "")}</div></div>
        ${st.open ? `<span class="badge badge--open">Còn ${st.open} slot</span>` : st.pastOpen ? `<span class="badge badge--back">Trống ngày đã qua</span>` : `<span class="badge badge--done">Đủ người</span>`}</div>
      ${n.reason || n.note ? `<div class="req__note">${n.reason ? `<span class="reasontag">${esc(n.reason)}</span>` : ""}${esc(n.note)}</div>` : ""}
      ${ftChipHTML(x)}
      ${x.hc ? window.PTR_HC.row(x.hc, false, { id: x.storeId, name: x.store }) : ""}
      ${st.total ? `<div class="progress" aria-label="Đã xếp ${pct}%"><div class="progress__ok" style="width:${pct}%"></div><div class="progress__open" style="width:${100 - pct}%"></div></div>` : ""}
      ${pills ? `<div class="datelist" style="margin:0">${pills}</div>` : ""}
      ${x.stores && x.stores.length ? `<div class="hint">Pool ${x.stores.length} cửa hàng: ${x.stores.slice(0, 4).map(esc).join(", ")}${x.stores.length > 4 ? "…" : ""}</div>` : ""}
      ${st.pastOpen && !pickable ? `<div class="hint">${st.pastOpen} ngày đã qua còn trống (xếp bù trong 30 ngày).</div>` : ""}
      <div class="req__actions"><button class="btn ${x.mine && !pickable ? "btn--primary" : "btn--ghost"} btn--sm" type="button" data-ta-open="${esc(x.code)}">${x.mine ? (pickable ? "Chi tiết / sửa người" : "Xếp người") : "Xem"}</button></div>
      <div class="req__meta">TA phụ trách: <b>${esc(x.owner || "chưa gán")}</b> · ${esc(x.region || "?")}${x.mine ? "" : " · chỉ xem"}</div>
    </article>`;
  }

  function openTAShift(code, pickMsnv, lastResult) {
    const T = state.ta, x = T.shifts.find(s => s.code === code); if (!x) return;
    const today = T.today, from = T.from, brandFull = normTxt(state.meta.brandNames[x.brand] || x.brand);
    const people = {};
    Object.keys(x.dates).sort().forEach(d => x.dates[d].people.forEach(p => {
      const k = p.msnv || p.name; (people[k] = people[k] || { name: p.name, msnv: p.msnv, pics: new Set(), days: [] }).days.push(d); if (p.pic) people[k].pics.add(p.pic);
    }));
    let person = pickMsnv ? (T.cands || []).find(c => c.msnv === pickMsnv) || (people[pickMsnv] ? { msnv: pickMsnv, name: people[pickMsnv].name, notInDb: true } : null) : null;
    let q = "", model = null, res = lastResult || null, saving = false;
    // ---- monthly hours cap (Admin ▸ Cài đặt ▸ max_hours_month), counted over every ticket the person works on
    const cap = capFor((Object.keys(x.dates).sort().pop() || "").slice(0, 7), x.city);
    const hs = hoursSplit(x.start + "-" + x.end), hrs = Math.round((hs.day + hs.night) * 10) / 10;
    const mLabel = mo => "T" + Number(mo.slice(5, 7)) + "/" + mo.slice(2, 4);
    const usedOf = (msnv, mo) => Number(((T.hours || {})[msnv] || {})[mo] || 0);
    const shiftMonths = [...new Set(Object.keys(x.dates).filter(d => d >= from && (x.dates[d].open > 0 || d >= today)).map(d => d.slice(0, 7)))].sort();
    const hfmt = n => fmtN(n, 1);

    const held = () => new Set(person ? Object.keys(x.dates).filter(d => x.dates[d].people.some(p => p.msnv && p.msnv === person.msnv)) : []);
    const busyElsewhere = () => {
      const out = {}; if (!person) return out;
      T.shifts.forEach(s => { if (s.code === x.code) return; Object.keys(s.dates).forEach(d => { if (s.dates[d].people.some(p => p.msnv === person.msnv)) out[d] = s.store + " " + s.start + "–" + s.end; }); });
      return out;
    };
    const candRows = () => {
      const t = normTxt(q), sc = cityKey(x.city);
      return (T.cands || []).map(c => {
        const sameCity = cityKey(c.area) === sc || cityKey(c.area).indexOf(sc) >= 0 || sc.indexOf(cityKey(c.area)) >= 0 && c.area;
        const sameBrand = !!c.brand && (normTxt(c.brand) === brandFull || brandFull.indexOf(normTxt(c.brand)) >= 0 || normTxt(c.brand).indexOf(brandFull) >= 0);
        const left = shiftMonths.map(mo => ({ mo, left: Math.max(0, cap - usedOf(c.msnv, mo)) }));
        const noRoom = left.length && left.every(l => l.left < hrs);
        return { c, score: (sameCity ? 2 : 0) + (sameBrand ? 1 : 0) - (noRoom ? 10 : 0), sameCity, sameBrand, left };
      }).filter(r => !t || normTxt([r.c.name, r.c.phone, r.c.msnv].join(" ")).indexOf(t) >= 0 || r.c.phone.indexOf(q.replace(/\D/g, "") || "~") >= 0)
        .sort((a, b) => b.score - a.score || a.c.name.localeCompare(b.c.name, "vi")).slice(0, 40);
    };

    function draw() {
      const H = held(), busy = busyElsewhere(), plist = Object.keys(people).map(k => people[k]);
      const lastDate = Object.keys(x.dates).sort().pop() || state.meta.lastDate;
      const body = openModal(`
        <div class="tahead">
          <div class="req__store" style="margin:0">${esc(x.store)}<span class="hint"> · ${esc(x.city)} · ${esc(x.region)}</span></div>
          <h2 class="modal__title" id="modalTitle" style="margin:2px 0">${shiftLabel(x.start, x.end)} <span class="hint" style="font-weight:500">· ${durationText(x.start, x.end)}</span></h2>
          <div class="req__code">${esc(x.code)} · ${esc(x.position || "")} · TA: ${esc(x.owner || "chưa gán")}</div>
          ${x.stores && x.stores.length ? `<div class="hint">Pool: ${x.stores.map(esc).join(", ")}</div>` : ""}
          <div class="hint"><span class="reasontag">${esc(x.reason || "")}</span>${esc(x.note || "")}${x.urgentReason ? " · Gấp: " + esc(x.urgentReason) : ""}</div>
        </div>
        ${res ? resultHTML(res) : ""}
        ${!x.mine ? `<div class="notice notice--info" style="margin-top:12px"><span class="notice__icon">👁</span><div>Ca này thuộc phạm vi của <b>${esc(x.owner || "TA khác")}</b>. Bạn chỉ xem được.</div></div>` : ""}
        <details class="peoplebox" ${person && plist.length > 2 ? "" : "open"}><summary class="subhead">Đã xếp <span class="hint">(${plist.length} người)</span></summary>
        ${plist.length ? `<div class="people">${plist.map(p => `<div class="personrow">
            <div><div class="personrow__name">${esc(p.name)} <span class="hint">· ${esc(p.msnv || "—")}</span></div>
              <div class="datelist" style="margin-top:4px">${p.days.map(d => `<span class="datepill${d < today ? " is-past" : ""}">${dowDm(d)}</span>`).join("")}</div>
              <div class="hint">PIC: ${esc([...p.pics].join(", ") || "—")}</div></div>
            ${x.mine && p.msnv ? `<button type="button" class="btn btn--ghost btn--sm" data-pick="${esc(p.msnv)}">Sửa / gỡ</button>` : ""}</div>`).join("")}</div>`
          : `<p class="hint">Chưa có ai được xếp vào ca này.</p>`}</details>
        ${x.mine ? `
        <h3 class="subhead">${person ? "Ứng viên" : "Chọn ứng viên"}</h3>
        ${person ? `<div class="personcard">
            <div><div class="personrow__name">${esc(person.name)}</div>
              <div class="hint">MSNV ${esc(person.msnv)}${person.phone ? ` · ${esc(person.phone)}` : ""}${person.cccd4 ? ` · CCCD ••••${esc(person.cccd4)}` : ""}</div>
              <div class="hint">${esc(person.area || "")}${person.brand ? " · " + esc(person.brand) : ""}${person.fp ? ' · <span class="st st--ok">đã có vân tay</span>' : ""}${person.notInDb ? ' · <span class="reqmark">không còn trong danh sách đã xác nhận</span>' : ""}</div></div>
            <button type="button" class="btn btn--ghost btn--sm" id="chgPerson">Đổi người</button></div>
          <div class="hoursbox" id="taHours"></div>
          <h3 class="subhead">Ngày làm <span class="hint">· chọn để xếp, bỏ chọn để gỡ</span></h3>
          <div id="taCal"></div>
          <div id="taDiff" class="tadiff"></div>
          <div id="taErr" class="notice notice--err" style="margin-top:10px" hidden></div>`
        : `<input class="input" id="candQ" type="search" placeholder="Tìm tên / SĐT / MSNV…" autocomplete="off" value="${esc(q)}">
          <div class="storelist" id="candList" style="margin-top:8px">${candListHTML()}</div>`}` : ""}
        <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Đóng</button>
          ${x.mine && person ? `<button class="btn btn--primary" type="button" id="taSave" disabled>Lưu</button>` : ""}</div>`, true);

      body.querySelectorAll("[data-pick]").forEach(b => b.addEventListener("click", () => {
        const m = b.dataset.pick; person = (T.cands || []).find(c => c.msnv === m) || { msnv: m, name: people[m] ? people[m].name : m, notInDb: true }; res = null; draw();
      }));
      if (!x.mine) return;
      if (!person) {
        const qi = body.querySelector("#candQ");
        qi.addEventListener("input", () => { q = qi.value; body.querySelector("#candList").innerHTML = candListHTML(); });
        body.querySelector("#candList").addEventListener("click", e => {
          const b = e.target.closest("[data-cand]"); if (!b) return;
          person = T.cands.find(c => c.msnv === b.dataset.cand); res = null; draw();
        });
        setTimeout(() => qi.focus(), 50);
        return;
      }
      body.querySelector("#chgPerson").addEventListener("click", () => { person = null; res = null; draw(); });
      const firstOpen = Object.keys(x.dates).sort().find(d => d >= today && (x.dates[d].open || H.has(d))) || today;
      model = {
        simple: true, days: {}, month: (model && model.month) || firstOpen.slice(0, 7), focus: null, defaultHc: 1,
        first: from, last: lastDate, today: today,
        can: iso => iso >= from && !!x.dates[iso] && (x.dates[iso].open > 0 || H.has(iso)) && fits(iso),
        badge: iso => !x.dates[iso] ? "" : H.has(iso) ? "✓" : !x.dates[iso].open ? "đủ" : !fits(iso) ? "hết giờ" : "còn " + x.dates[iso].open,
        cls: iso => [busy[iso] && !H.has(iso) ? "is-busy" : "", x.dates[iso] && !x.dates[iso].open && !H.has(iso) ? "is-full" : "", x.dates[iso] && x.dates[iso].open && !fits(iso) ? "is-cap" : "", iso < today && x.dates[iso] ? "is-pastshift" : ""].join(" "),
        hint: "Chạm hoặc <b>vuốt</b> để chọn ngày. Ngày viền cam = người này đã có ca khác trong phạm vi bạn thấy (hệ thống kiểm tra trùng giờ trên toàn bộ ca). Xếp bù ngày đã qua tối đa 30 ngày.",
        legendHTML: '<span><i style="background:var(--wine)"></i>✓ Ngày xếp cho người này</span><span><i style="background:#fff;border:2px solid #E9B45A"></i>Đã có ca khác</span><span><i style="background:#EFEBE8"></i>Đủ người</span><span><i style="background:#FDECEA;border:1px dashed var(--err)"></i>Hết giờ trong tháng</span>'
      };
      // projected hours in a month with the current selection (this ticket's held days are already in usedOf)
      function projected(mo) {
        const sel = model.days;
        return usedOf(person.msnv, mo) - [...H].filter(d => d.slice(0, 7) === mo && !sel[d]).length * hrs
          + Object.keys(sel).filter(d => !H.has(d) && d.slice(0, 7) === mo).length * hrs;
      }
      function fits(iso) { return !!model.days[iso] || H.has(iso) || projected(iso.slice(0, 7)) + hrs <= cap + 1e-9; }
      function drawHours() {
        const months = [...new Set(shiftMonths.concat(Object.keys(model.days).map(d => d.slice(0, 7))))].sort();
        const el = body.querySelector("#taHours"); if (!el) return;
        el.innerHTML = `<div class="hint"><b>Giờ đã xếp / tháng</b> (tối đa ${hfmt(cap)} giờ, tính mọi cửa hàng) · ca này <b>${hfmt(hrs)} giờ</b></div>
          <div class="hoursrow">${months.map(mo => { const p = projected(mo), left = Math.max(0, cap - p), pctv = Math.min(100, p / cap * 100);
            return `<div class="hourscell${left < hrs ? " is-low" : ""}"><div class="hourscell__top"><b>${mLabel(mo)}</b><span>${hfmt(p)}/${hfmt(cap)}h · còn <b>${hfmt(left)}h</b></span></div>
              <div class="progress"><div class="progress__ok" style="width:${pctv}%"></div></div></div>`; }).join("")}</div>`;
      }
      H.forEach(d => { model.days[d] = 1; });
      const busyTitle = Object.keys(busy).filter(d => !H.has(d));
      Calendar(body.querySelector("#taCal"), model, diff);
      function diff() {
        drawHours();
        const sel = new Set(Object.keys(model.days)), add = [...sel].filter(d => !H.has(d)).sort(), rem = [...H].filter(d => !sel.has(d)).sort();
        const warn = add.filter(d => busy[d]);
        body.querySelector("#taDiff").innerHTML = (add.length || rem.length)
          ? `<div class="notice notice--info"><span class="notice__icon">±</span><div>${add.length ? `Xếp <b>${add.length}</b> ngày: ${add.map(dm).join(", ")}` : ""}${add.length && rem.length ? "<br>" : ""}${rem.length ? `Gỡ <b>${rem.length}</b> ngày: ${rem.map(dm).join(", ")}` : ""}</div></div>` +
            (warn.length ? `<div class="notice notice--warn" style="margin-top:8px"><span class="notice__icon">⚠</span><div>${warn.map(d => `${dm(d)}: đã có ca tại ${esc(busy[d])}`).join("<br>")}. Hệ thống sẽ từ chối nếu trùng giờ ở cửa hàng khác.</div></div>` : "")
          : `<p class="hint">${busyTitle.length ? "" : ""}Chưa có thay đổi.</p>`;
        const sb = body.querySelector("#taSave"); sb.disabled = saving || !(add.length || rem.length);
        return { add, rem };
      }
      diff();
      body.querySelector("#taSave").addEventListener("click", async ev => {
        const d = diff(); if (!d.add.length && !d.rem.length) return;
        saving = true; busy_(ev.currentTarget, true, "Đang lưu…");
        const r = await api("ta_save", { id: x.id, msnv: person.msnv, add: d.add, remove: d.rem });
        saving = false;
        if (r.ok && r.msnv) { T.hours = T.hours || {}; T.hours[r.msnv] = r.hours || {}; if (r.maxHoursMonth) T.maxH = Number(r.maxHoursMonth); }
        if (!r.ok) { busy_(ev.currentTarget, false); const e = body.querySelector("#taErr"); e.textContent = r.error; e.hidden = false; return; }
        await loadTA(true);
        const nx = state.ta.shifts.find(s => s.code === code);
        closeModal(); drawTA();
        if (nx) openTAShift(code, person.msnv, r); else toast("Đã lưu.");
      });
    }
    const busy_ = busy;
    function candListHTML() {
      const rows = candRows();
      if (!T.cands) return `<div class="hint" style="padding:12px">Đang tải danh sách ứng viên…</div>`;
      return rows.length ? rows.map(r => `<button type="button" class="storeopt" data-cand="${esc(r.c.msnv)}">
          <span class="candav" aria-hidden="true">${esc((r.c.name.split(" ").pop() || "?").charAt(0))}</span>
          <span style="flex:1;min-width:0"><span class="storeopt__name">${esc(r.c.name)}</span>
            <span class="storeopt__meta">${esc(r.c.msnv)} · ${esc(r.c.phone)} · CCCD ••••${esc(r.c.cccd4)}</span>
            <span class="storeopt__meta">${esc(r.c.area || "?")}${r.c.brand ? " · " + esc(r.c.brand) : ""}</span></span>
          <span class="candtags">${r.left.slice(0, 2).map(l => `<span class="tag ${l.left >= hrs ? "tag--ok" : "tag--warn"}" title="Giờ còn được xếp trong ${mLabel(l.mo)} (tối đa ${hfmt(cap)} giờ/tháng)">${l.left >= hrs ? `còn ${hfmt(l.left)}h ${mLabel(l.mo)}` : `hết giờ ${mLabel(l.mo)}`}</span>`).join("")}${r.sameCity ? "" : '<span class="tag tag--warn">khác khu vực</span>'}${r.sameBrand ? '<span class="tag tag--ok">đúng brand</span>' : ""}${r.c.fp ? '<span class="tag">vân tay</span>' : ""}</span>
        </button>`).join("") : `<div class="hint" style="padding:12px">Không tìm thấy ứng viên (chỉ người đã xác nhận thông tin và có MSNV).</div>`;
    }
    function resultHTML(r) {
      const fails = Object.keys(r.fails || {});
      const parts = [];
      if (r.added && r.added.length) parts.push(`đã xếp ${r.added.length} ngày (${r.added.map(dm).join(", ")})`);
      if (r.removed && r.removed.length) parts.push(`đã gỡ ${r.removed.length} ngày (${r.removed.map(dm).join(", ")})`);
      return `${parts.length ? `<div class="notice notice--ok" style="margin-top:12px"><span class="notice__icon">✓</span><div>${parts.join(" · ")} (PIC: ${esc(sess().name)}). Người yêu cầu đã được báo.</div></div>` : ""}` +
        (fails.length ? `<div class="notice notice--err" style="margin-top:8px"><span class="notice__icon">!</span><div>Không xếp được:<br>${fails.map(d => `${dm(d)}: ${esc(r.fails[d])}`).join("<br>")}</div></div>` : "") +
        incomeHTML(r) + (r.nothing ? `<div class="notice notice--info" style="margin-top:12px"><span class="notice__icon">ℹ</span><div>${esc(r.message)}</div></div>` : "");
    }
    draw();
  }

  // ---------------------------------------------------------------- DASHBOARD
  const DAY_S = 360, DAY_E = 1320;   // 06:00–22:00 = ngày, 22:00–06:00 = đêm
  const splitCache = {};
  function hoursSplit(shift) {
    if (splitCache[shift]) return splitCache[shift];
    const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(shift || "");
    let out = { day: 0, night: 0 };
    if (m) {
      const a = +m[1] * 60 + +m[2]; let b = +m[3] * 60 + +m[4];
      if (a !== b) {
        if (b < a) b += 1440;
        let day = 0; [0, 1440].forEach(off => { const s = Math.max(a, DAY_S + off), e = Math.min(b, DAY_E + off); if (e > s) day += e - s; });
        out = { day: day / 60, night: (b - a - day) / 60 };
      }
    }
    return (splitCache[shift] = out);
  }
  const fmtN = (n, d) => (Math.round(n * Math.pow(10, d || 0)) / Math.pow(10, d || 0)).toLocaleString("vi-VN");
  const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 : 0;
  const addD = (iso, n) => { const d = toDate(iso); d.setDate(d.getDate() + n); return isoOf(d); };
  const monthStart = iso => iso.slice(0, 8) + "01";
  const monthEnd = iso => { const d = toDate(monthStart(iso)); d.setMonth(d.getMonth() + 1); d.setDate(0); return isoOf(d); };
  const weekStart = iso => { const d = toDate(iso); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return isoOf(d); };
  const PRESETS = [["month", "Tháng này"], ["prev", "Tháng trước"], ["last30", "30 ngày qua"], ["next30", "30 ngày tới"], ["pm15", "±15 ngày"], ["all", "Toàn bộ"], ["custom", "Tùy chọn"]];
  function presetRange(p, today, data) {
    if (p === "month") return [monthStart(today), monthEnd(today)];
    if (p === "prev") { const d = toDate(monthStart(today)); d.setDate(0); const e = isoOf(d); return [monthStart(e), e]; }
    if (p === "next30") return [today, addD(today, 29)];
    if (p === "last30") return [addD(today, -29), today];
    if (p === "pm15") return [addD(today, -15), addD(today, 15)];
    if (p === "all" && data && data.rows.length) return [data.rows[0][0], data.rows[data.rows.length - 1][0]];
    return [today, today];
  }
  function brandLabel(code) {
    if (code === (state.meta.auditBrand || "AUD")) return "Audit";
    const d = (state.meta.depts || []).find(x => x[1] === code); if (d) return d[0] + " (bộ phận)";
    return state.meta.brandNames[code] && state.meta.brandNames[code] !== code ? code + " · " + state.meta.brandNames[code] : code;
  }

  function renderDashPage(container) {
    if (!state.dash) state.dash = { data: null, loading: false, preset: "month", from: "", to: "", brand: "", city: "", type: "", group: "day", storeQ: "", sortB: "slots", sortS: "slots", allStores: false };
    const D = state.dash;
    if (!D.data && !D.loading) loadDash(container);
    else drawDash(container);
  }
  async function loadDash(container) {
    const D = state.dash; D.loading = true; drawDash(container);
    const r = await api("dash_data"); D.loading = false;
    if (r.ok) D.data = r; else if (!r.relogin) toast(r.error, true);
    if (state.session) drawDash(container);
  }

  function aggregate(D) {
    const d = D.data, [from, to] = D.range;
    const tot = { slots: 0, f: 0, o: 0, e: 0, x: 0, u: 0, dS: 0, nS: 0, dH: 0, nH: 0, codes: new Set() };
    const byB = new Map(), byS = new Map(), byT = new Map();
    const bucket = iso => D.group === "month" ? iso.slice(0, 7) : D.group === "week" ? weekStart(iso) : iso;
    d.rows.forEach(r => {
      if (r[0] < from || r[0] > to) return;
      const brand = d.brands[r[1]], city = d.cities[r[2]];
      if (D.brand && brand !== D.brand) return;
      if (D.city && city !== D.city) return;
      if (D.type && (d.types || [])[r[9]] !== D.type) return;
      const f = r[6], o = r[7], e = r[0] < d.today ? o : 0, x = r[8], slots = f + o, hs = hoursSplit(d.shifts[r[4]]), night = hs.night > 0, urg = r[10] ? slots : 0;
      const add = (o2) => {
        o2.slots += slots; o2.f += f; o2.o += o; o2.e += e; o2.x += x; o2.u += urg;
        if (night) o2.nS += slots; else o2.dS += slots;
        o2.dH += slots * hs.day; o2.nH += slots * hs.night;
      };
      add(tot); if (slots) tot.codes.add(r[5]);
      const nb = () => ({ slots: 0, f: 0, o: 0, e: 0, x: 0, u: 0, dS: 0, nS: 0, dH: 0, nH: 0 });
      if (!byB.has(brand)) byB.set(brand, nb()); add(byB.get(brand));
      const sk = d.stores[r[3]];
      if (!byS.has(sk)) byS.set(sk, Object.assign(nb(), { brand, city })); add(byS.get(sk));
      const t = bucket(r[0]); if (!byT.has(t)) byT.set(t, { f: 0, o: 0, e: 0 }); const bt = byT.get(t); bt.f += f; bt.o += o; bt.e += e;
    });
    return { tot, byB, byS, byT };
  }

  function drawDash(container) {
    const D = state.dash, el = container || document.getElementById("view"); if (!el) return;
    if (!D.data) { el.innerHTML = `<h1 class="page-title">Dashboard</h1><p class="page-sub">Đang tổng hợp dữ liệu…</p><div class="kpis">${"<div class='skeleton' style='height:92px'></div>".repeat(5)}</div>`; return; }
    const d = D.data, today = d.today;
    if (D.preset !== "custom") { const r = presetRange(D.preset, today, d); D.from = r[0]; D.to = r[1]; }
    D.range = [D.from, D.to];
    const A = aggregate(D), T = A.tot, live = o => o.slots - o.e;            // e = expired: open shifts whose day has passed
    const ftC = d.ftCodes || {}, ftHit = [...T.codes].filter(i => ftC[d.codes[i]] > 0).length;   // T.codes holds indexes into d.codes
    const brands = [...new Set(d.brands)].sort((a, b) => brandLabel(a).localeCompare(brandLabel(b)));
    const cities = [...new Set(d.cities)].filter(Boolean).sort((a, b) => a.localeCompare(b, "vi"));
    const sortRows = (m, key) => [...m.entries()].sort((a, b) => key === "name" ? a[0].localeCompare(b[0]) : key === "rate" ? pct(b[1].f, b[1].slots) - pct(a[1].f, a[1].slots) : key === "arate" ? pct(b[1].f, live(b[1])) - pct(a[1].f, live(a[1])) : key === "u" ? pct(b[1].u, b[1].slots) - pct(a[1].u, a[1].slots) : b[1][key] - a[1][key]);
    const tableHead = (kind, first) => {
      const cur = kind === "b" ? D.sortB : D.sortS;
      const th = (k, label, cls) => `<th class="${cls || ""}"><button type="button" data-sort${kind}="${k}" class="${cur === k ? "is-sorted" : ""}">${label}</button></th>`;
      return `<thead><tr>${th("name", first, "l")}${kind === "s" ? `<th class="l">Brand · TP</th>` : ""}${th("dS", "Ca ngày")}${th("dH", "Giờ ngày")}${th("nS", "Ca đêm")}${th("nH", "Giờ đêm")}${th("slots", "Tổng lượt")}${th("f", "Đã xếp")}${th("e", "Quá hạn")}${th("rate", "Tỉ lệ tổng thể")}${th("arate", "Tỉ lệ còn hiệu lực")}${th("u", "% gấp")}</tr></thead>`;
    };
    const cells = o => `<td>${fmtN(o.dS)}</td><td>${fmtN(o.dH, 1)}</td><td>${fmtN(o.nS)}</td><td>${fmtN(o.nH, 1)}</td><td><b>${fmtN(o.slots)}</b></td><td>${fmtN(o.f)}</td><td class="hint">${o.e ? fmtN(o.e) : "–"}</td>
      ${[o.slots, live(o)].map(n => `<td><span class="ratecell"><span class="ratebar"><i style="width:${pct(o.f, n)}%"></i></span>${n ? fmtN(pct(o.f, n), 1) + "%" : "–"}</span></td>`).join("")}
      <td>${o.slots && o.u ? `<span class="urgtxt">${fmtN(pct(o.u, o.slots), 1)}%</span>` : "–"}</td>`;
    const bRows = sortRows(A.byB, D.sortB);
    const q = normTxt(D.storeQ);
    let sRows = sortRows(A.byS, D.sortS).filter(([k, o]) => !q || normTxt(k + " " + o.brand + " " + o.city).indexOf(q) >= 0);
    const sCount = sRows.length; if (!D.allStores) sRows = sRows.slice(0, 25);
    // trend chart
    const buckets = [...A.byT.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1);
    const maxV = Math.max(1, ...buckets.map(([, v]) => v.f + v.o));
    const tick = (() => { const raw = maxV / 4, p = Math.pow(10, Math.floor(Math.log10(raw))); const n = [1, 2, 2.5, 5, 10].find(k => k * p >= raw) * p; return n; })();
    const top = Math.ceil(maxV / tick) * tick;
    const lab = k => D.group === "month" ? "T" + Number(k.slice(5, 7)) + "/" + k.slice(2, 4) : D.group === "week" ? dm(k) : dm(k);
    const bars = buckets.map(([k, v]) => {
      const tot = v.f + v.o, a = v.o - v.e, h = n => n / top * 100;
      const tip = `${D.group === "week" ? "Tuần từ " : ""}${D.group === "month" ? lab(k) : (D.group === "day" ? DOW[toDate(k).getDay()] + " " : "") + dm(k)} · ${fmtN(tot)} lượt · đã xếp ${fmtN(v.f)} ${a ? ` · còn trống ${fmtN(a)}` : ""}${v.e ? ` · quá hạn ${fmtN(v.e)}` : ""} · ${fmtN(pct(v.f, tot), 1)}%`;
      return `<div class="bar" data-tip="${esc(tip)}" tabindex="0" aria-label="${esc(tip)}"><div class="bar__stack">${v.e ? `<i class="bar__e" style="height:${h(v.e)}%"></i>` : ""}${a ? `<i class="bar__o" style="height:${h(a)}%"></i>` : ""}${v.f ? `<i class="bar__f" style="height:${h(v.f)}%"></i>` : ""}</div><span class="bar__x">${lab(k)}</span></div>`;
    }).join("");
    el.innerHTML = `
      <div class="listhead">
        <div><h1 class="page-title">Dashboard</h1><p class="page-sub" style="margin:0">Yêu cầu đã duyệt${hasRole("ta", "ta_lead") ? " trong phạm vi nhóm" : ""} · cập nhật ${esc(d.generated)}${d.pending ? ` · <b>${d.pending}</b> yêu cầu đang chờ HRBP duyệt (chưa tính)` : ""}</p></div>
        <button class="btn btn--ghost btn--sm" type="button" id="dReload">${D.loading ? SPIN : "↻"} Làm mới</button>
      </div>
      ${window.PTR_ATT ? `<div id="dAtt"></div>` : ""}
      <div class="dfilters">
        <select class="select" id="dPreset" aria-label="Thời gian">${PRESETS.map(p => `<option value="${p[0]}" ${p[0] === D.preset ? "selected" : ""}>${p[1]}</option>`).join("")}</select>
        <input class="input" type="date" id="dFrom" value="${D.from}" aria-label="Từ ngày">
        <input class="input" type="date" id="dTo" value="${D.to}" aria-label="Đến ngày">
        <select class="select" id="dBrand" aria-label="Brand"><option value="">Tất cả brand</option>${brands.map(b => `<option value="${esc(b)}" ${b === D.brand ? "selected" : ""}>${esc(brandLabel(b))}</option>`).join("")}</select>
        <select class="select" id="dCity" aria-label="Tỉnh / thành"><option value="">Tất cả tỉnh / thành</option>${cities.map(c => `<option ${c === D.city ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
        <select class="select" id="dType" aria-label="Loại yêu cầu"><option value="">Mọi loại yêu cầu</option>${(d.types || []).map(t => `<option value="${t}" ${t === D.type ? "selected" : ""}>${esc(TYPE_LABEL[t] || t)}</option>`).join("")}</select>
      </div>
      <div class="kpis${d.ftCodes ? " kpis--6" : ""}">
        <div class="kpi"><div class="kpi__label">Lượt yêu cầu</div><div class="kpi__value">${fmtN(T.slots)}</div><div class="kpi__sub">${fmtN(T.codes.size)} ca yêu cầu (cửa hàng × giờ ca)</div></div>
        <div class="kpi"><div class="kpi__label">Giờ yêu cầu</div><div class="kpi__value">${fmtN(T.dH + T.nH, 0)}</div><div class="kpi__sub">Ngày ${fmtN(T.dH, 0)} h · Đêm ${fmtN(T.nH, 0)} h</div></div>
        <div class="kpi kpi--main" id="kOverall"><div class="kpi__label">Tỉ lệ xếp tổng thể</div><div class="kpi__value">${T.slots ? fmtN(pct(T.f, T.slots), 1) + "%" : "–"}</div><div class="kpi__sub">${fmtN(T.f)} / ${fmtN(T.slots)} lượt, gồm cả quá hạn</div></div>
        <div class="kpi kpi--main" id="kActive"><div class="kpi__label">Tỉ lệ xếp còn hiệu lực</div><div class="kpi__value">${live(T) ? fmtN(pct(T.f, live(T)), 1) + "%" : "–"}</div><div class="kpi__sub">${fmtN(T.f)} / ${fmtN(live(T))} lượt, không tính quá hạn</div></div>
        <div class="kpi"><div class="kpi__label">Còn trống</div><div class="kpi__value">${fmtN(T.o - T.e)}</div><div class="kpi__sub">${fmtN(T.e)} lượt quá hạn · ${fmtN(T.x)} đã hủy (không tính)</div></div>
        <div class="kpi kpi--urgent"><div class="kpi__label">Yêu cầu gấp</div><div class="kpi__value">${T.slots ? fmtN(pct(T.u, T.slots), 1) + "%" : "–"}</div><div class="kpi__sub">${fmtN(T.u)} lượt đặt trước ≤ ${state.meta.urgentDays || 2} ngày</div></div>
        ${d.ftCodes ? `<div class="kpi kpi--ft"><div class="kpi__label">PT ở cửa hàng còn tuyển FT</div><div class="kpi__value">${T.codes.size ? fmtN(pct(ftHit, T.codes.size), 1) + "%" : "–"}</div>
          <div class="kpi__sub">${fmtN(ftHit)} / ${fmtN(T.codes.size)} ca yêu cầu · FT đang tuyển: <b>${fmtN(d.ftTotal)}</b>${d.ftLate ? ` (<span class="urgtxt">${fmtN(d.ftLate)} trễ</span>)` : ""} tại ${fmtN(d.ftStores)} cửa hàng</div></div>` : ""}
      </div>
      <section class="card dcard">
        <div class="dcard__head"><h2 class="section__title">Lượt yêu cầu theo thời gian</h2>
          <div class="seg">${[["day", "Ngày"], ["week", "Tuần"], ["month", "Tháng"]].map(g => `<button type="button" class="chip" data-group="${g[0]}" aria-pressed="${D.group === g[0]}">${g[1]}</button>`).join("")}</div></div>
        <div class="legend" style="margin:0 0 8px"><span><i style="background:var(--viz-f)"></i>Đã xếp</span><span><i style="background:var(--viz-o)"></i>Còn trống</span><span><i style="background:var(--viz-e)"></i>Quá hạn, chưa xếp</span></div>
        ${buckets.length ? `<div class="chart"><div class="chart__y"><span>${fmtN(top)}</span><span>${fmtN(top / 2)}</span><span>0</span></div>
          <div class="chart__plot"><div class="chart__grid"><i></i><i></i><i></i></div><div class="chart__bars${buckets.length > 31 ? " is-dense" : ""}" style="--n:${buckets.length}">${bars}</div></div></div>
          <div class="ctip" id="ctip" hidden></div>` : `<p class="hint">Không có dữ liệu trong khoảng đã chọn.</p>`}
      </section>
      <section class="card dcard">
        <div class="dcard__head"><h2 class="section__title">Theo brand</h2><span class="hint">${bRows.length} brand</span></div>
        <div class="tscroll"><table class="dtable">${tableHead("b", "Brand")}<tbody>${bRows.map(([k, o]) => `<tr><td class="l"><b>${esc(brandLabel(k))}</b></td>${cells(o)}</tr>`).join("")}
          <tr class="dtotal"><td class="l">Tổng</td>${cells(T)}</tr></tbody></table></div>
      </section>
      <section class="card dcard">
        <div class="dcard__head"><h2 class="section__title">Theo cửa hàng</h2>
          <input class="input input--sm" id="dStoreQ" type="search" placeholder="Tìm cửa hàng…" value="${esc(D.storeQ)}" autocomplete="off"></div>
        <div class="tscroll"><table class="dtable">${tableHead("s", "Cửa hàng")}<tbody>${sRows.map(([k, o]) => `<tr><td class="l"><b>${esc(k)}</b></td><td class="l hint">${esc(o.brand)} · ${esc(o.city)}</td>${cells(o)}</tr>`).join("")}</tbody></table></div>
        ${sCount > 25 ? `<button type="button" class="linkbtn" id="dAll" style="margin-top:10px">${D.allStores ? "Thu gọn" : `Hiện tất cả ${sCount} cửa hàng`}</button>` : ""}
      </section>
      <p class="hint dnote">Cách tính: <b>Lượt</b> = 1 người × 1 ngày × 1 ca, không tính slot đã hủy. <b>Quá hạn</b> = lượt chưa xếp được người và ngày làm đã qua. <b>Tỉ lệ tổng thể</b> = Đã xếp ÷ (Đã xếp + Còn trống + Quá hạn). <b>Tỉ lệ còn hiệu lực</b> = Đã xếp ÷ (Đã xếp + Còn trống).
        Giờ ngày 06:00–22:00, giờ đêm 22:00–06:00 (ca 18:00–24:00 = 4 h ngày + 2 h đêm). <b>Ca đêm</b> = ca có ít nhất 1 giờ đêm. Ca không giờ cố định (00:00–00:00) tính 0 giờ.
        <b>% gấp</b> = lượt có ngày làm trong vòng ${state.meta.urgentDays || 2} ngày kể từ lúc gửi. Audit pool hiển thị “AUDIT POOL &lt;tỉnh&gt;”.
        <b>PT ở cửa hàng còn tuyển FT</b> = số ca yêu cầu trong bộ lọc mà cửa hàng (hoặc pool) hiện còn vị trí full-time trạng thái Processing ÷ tổng ca yêu cầu; số FT là tổng hiện tại, không theo bộ lọc${d.ftSynced ? ` (đồng bộ ${esc(d.ftSynced)})` : ""}.
        Lọc thời gian theo ngày làm. Giờ thực tế (chấm công) xem ở khối <b>Chấm công</b> phía trên và tab Chấm công.</p>`;
    const re = () => drawDash(container);
    if (window.PTR_ATT && window.PTR_ATT.dashCard) window.PTR_ATT.dashCard(el.querySelector("#dAtt"));
    el.querySelector("#dReload").addEventListener("click", () => { D.data = null; if (window.PTR_ATT && window.PTR_ATT.dashCard) window.PTR_ATT.dashCard(el.querySelector("#dAtt"), true); loadDash(container); });
    el.querySelector("#dPreset").addEventListener("change", e => { D.preset = e.target.value; re(); });
    el.querySelector("#dFrom").addEventListener("change", e => { if (!e.target.value) return re(); D.from = e.target.value; D.preset = "custom"; if (D.to < D.from) D.to = D.from; re(); });
    el.querySelector("#dTo").addEventListener("change", e => { if (!e.target.value) return re(); D.to = e.target.value; D.preset = "custom"; if (D.from > D.to) D.from = D.to; re(); });
    el.querySelector("#dBrand").addEventListener("change", e => { D.brand = e.target.value; re(); });
    el.querySelector("#dCity").addEventListener("change", e => { D.city = e.target.value; re(); });
    el.querySelector("#dType").addEventListener("change", e => { D.type = e.target.value; re(); });
    el.querySelectorAll("[data-group]").forEach(b => b.addEventListener("click", () => { D.group = b.dataset.group; re(); }));
    el.querySelectorAll("[data-sortb]").forEach(b => b.addEventListener("click", () => { D.sortB = b.dataset.sortb; re(); }));
    el.querySelectorAll("[data-sorts]").forEach(b => b.addEventListener("click", () => { D.sortS = b.dataset.sorts; re(); }));
    const sq = el.querySelector("#dStoreQ");
    sq.addEventListener("input", () => { D.storeQ = sq.value; clearTimeout(D.qt); D.qt = setTimeout(() => { re(); const n = document.getElementById("dStoreQ"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); });
    const all = el.querySelector("#dAll"); all && all.addEventListener("click", () => { D.allStores = !D.allStores; re(); });
    // tooltip
    const tip = el.querySelector("#ctip");
    if (tip) {
      const show = (bar, x, y) => { tip.textContent = bar.dataset.tip; tip.hidden = false; const r = tip.getBoundingClientRect(); tip.style.left = Math.min(window.innerWidth - r.width - 8, Math.max(8, x - r.width / 2)) + "px"; tip.style.top = (y - r.height - 12) + "px"; };
      el.querySelectorAll(".bar").forEach(bar => {
        bar.addEventListener("pointerenter", e => show(bar, e.clientX, bar.getBoundingClientRect().top + 20));
        bar.addEventListener("pointermove", e => show(bar, e.clientX, bar.getBoundingClientRect().top + 20));
        bar.addEventListener("pointerleave", () => { tip.hidden = true; });
        bar.addEventListener("focus", () => { const r = bar.getBoundingClientRect(); show(bar, r.left + r.width / 2, r.top + 20); });
        bar.addEventListener("blur", () => { tip.hidden = true; });
      });
    }
  }

  // ---------------------------------------------------------------- ADMIN
  // One Save button for a screen of settings (class setgrid: [saveSlot] sits beside the tabs on a computer, at the end and always in view on a phone).
  // items: [{ el, label, save(value) → api result, check(value) → error text }] · all: one call for the whole screen instead. Off until something changed.
  const SAVEBAR = '<div class="savebar"><span class="hint" aria-live="polite"></span><button class="btn btn--primary" type="button" data-saveall disabled>Lưu thay đổi</button></div>';
  function bindSave(root, scope, o) {
    const bar = root.querySelector(".savebar"), btn = bar.querySelector("button"), note = bar.querySelector("span");
    const list = () => o.items ? o.items.filter(i => i.el.value !== i.was) : (o.state() !== was ? [1] : []);
    let was = o.state ? o.state() : ""; if (o.items) o.items.forEach(i => { i.was = i.el.value; });
    const show = () => { const n = list().length; btn.disabled = !n; bar.classList.toggle("is-dirty", !!n); note.textContent = n ? (o.items ? n + " thay đổi chưa lưu" : "Có thay đổi chưa lưu") : ""; if (o.items) o.items.forEach(i => i.el.classList.toggle("is-edited", i.el.value !== i.was)); };
    scope.addEventListener("input", show); scope.addEventListener("change", show); show();
    btn.addEventListener("click", async () => {
      const todo = list(); if (!todo.length) return;
      if (o.items) { const bad = todo.map(i => [i, i.check && i.check(i.el.value)]).find(x => x[1]); if (bad) { toast(bad[0].label + ": " + bad[1], true); bad[0].el.focus(); return; } }
      busy(btn, true, "Đang lưu…"); let err = "";
      if (o.items) for (const i of todo) { const r = await i.save(i.el.value); if (r.ok) i.was = i.el.value; else { err = i.label + ": " + r.error; break; } }   // saved ones stay saved
      else { const r = await o.save(); if (r && r.ok) was = o.state(); else err = r ? r.error : " "; }
      busy(btn, false); show();
      if (err) { if (err.trim()) toast(err, true); return; }
      toast(o.done || "Đã lưu."); if (o.after) o.after();
    });
    return show;
  }
  const unsaved = () => !!document.querySelector(".savebar.is-dirty");
  const leaveOK = () => !unsaved() || confirm("Bạn có thay đổi chưa lưu. Bỏ các thay đổi này?");
  window.addEventListener("beforeunload", e => { if (unsaved()) { e.preventDefault(); e.returnValue = ""; } });

  const REGION_LABEL = { North: "Miền Bắc", South: "Miền Nam", "*": "Cả 2 miền" };
  async function loadAdmin(view) {
    const r = await api("admin_data");
    if (r.ok) { state.admin = Object.assign(state.admin || { sec: "users", roleF: "" }, { data: r }); }
    else toast(r.error, true);
    if (state.taTab === "admin" && document.body.contains(view)) renderAdmin(view);
  }
  function renderAdmin(view) {
    const A = state.admin || (state.admin = { sec: "users", roleF: "", data: null });
    if (!A.data) { view.innerHTML = `<h1 class="page-title">Admin</h1><div class="skeleton"></div>`; loadAdmin(view); return; }
    view.innerHTML = `
      <div class="listhead"><div><h1 class="page-title">${esc((ADMIN_SECS.find(x => x[0] === A.sec) || ["", "Admin"])[1])}</h1><p class="page-sub" style="margin:0">${A.data.stores} cửa hàng · ${A.data.people} part-timer đang hoạt động · ${A.data.profiles.length} tài khoản</p></div>
        <button class="btn btn--ghost btn--sm" type="button" id="adReload">↻ Làm mới</button></div>
      <div id="adBody"></div>`;
    view.querySelector("#adReload").addEventListener("click", () => { if (!leaveOK()) return; A.data = null; renderAdmin(view); });
    const el = view.querySelector("#adBody"), reload = () => { A.data = null; renderAdmin(view); };
    ({ users: adUsers, resp: adResp, mkt: adMkt, events: adEvents, reasons: adReasons, settings: adSettings, sync: adSync })[A.sec](el, A, reload);
  }

  async function resetUser(p, done) {
      const pin = p.role === "requester" && ["audit", "project"].indexOf(p.kind) < 0 && !/@/.test(p.username), secret = randomSecret(pin ? "pin" : "pw");
      if (!confirm(`Đặt lại ${pin ? "mã PIN" : "mật khẩu"} cho ${p.username}?\nMã tạm mới: ${secret}\nNgười dùng phải đổi khi đăng nhập.`)) return;
      const res = await api("admin_user", { payload: { action: "reset", id: p.id, password: secret } });
      if (res.ok && done) done();
      if (res.ok) openModal(`<h2 class="modal__title">Đã đặt lại</h2><p>${esc(p.username)} · mã tạm: <b class="mono">${esc(secret)}</b></p><p class="hint">Gửi mã này cho người dùng qua kênh riêng.</p><div class="modal__actions"><button class="btn btn--primary" data-close>Đóng</button></div>`);
      else toast(res.error, true);
  }
  function adUsers(el, A, reload) {
    const P = A.data.profiles, leads = P.filter(p => p.role === "ta_lead" && p.active);
    const rows = P.filter(p => !A.roleF || p.role === A.roleF || (A.roleF === "requester" && p.role === "requester"));
    el.innerHTML = `
      <div id="rsBox" hidden></div>
      <div class="toolbar">
        <select class="select" id="uRole"><option value="">Mọi vai trò</option>${["admin", "manager", "hrbp", "ta_lead", "ta", "cb_lead", "cb", "requester"].map(r => `<option value="${r}" ${A.roleF === r ? "selected" : ""}>${r === "requester" ? "Người yêu cầu" : ROLE_LABEL[r]}</option>`).join("")}</select>
        <button class="btn btn--primary btn--sm" type="button" id="uNew">+ Thêm tài khoản</button>
        <button class="btn btn--ghost btn--sm" type="button" id="uBulk">Nhập nhiều tài khoản</button>
        <button class="btn btn--ghost btn--sm" type="button" id="uStores">Tạo tài khoản + PIN cho cửa hàng chưa có</button>
      </div>
      <div class="card tscroll tablecard"><table class="dtable admintable"><thead><tr><th class="l">Tài khoản</th><th class="l">Tên</th><th class="l">Vai trò</th><th class="l">Cửa hàng / Bộ phận / Miền</th><th class="l">TA Lead</th><th class="l">Đăng nhập gần nhất</th><th></th></tr></thead>
        <tbody>${rows.map(p => `<tr class="${p.active ? "" : "is-off"}"><td class="l mono">${esc(p.username)}</td><td class="l">${esc(p.name)}</td>
          <td class="l">${esc(p.role === "requester" ? (p.kind === "store" ? "Cửa hàng" : p.kind === "audit" ? "Audit" : p.kind === "project" ? "Sale Project · Project Team" : "Marketing") : ROLE_LABEL[p.role])}${p.active ? "" : " · <b>đã khóa</b>"}${p.mustChange ? ' · <span class="hint">chưa đổi MK</span>' : ""}</td>
          <td class="l">${esc(p.store || p.dept || (p.region ? REGION_LABEL[p.region] : ""))}</td><td class="l">${esc(p.lead || "")}</td><td class="l hint">${esc(p.lastLogin || "—")}</td>
          <td><button class="linkbtn" data-uedit="${p.id}">Sửa</button> · <button class="linkbtn" data-ureset="${p.id}">Đặt lại MK</button></td></tr>`).join("")}</tbody></table></div>`;
    el.querySelector("#uRole").addEventListener("change", e => { A.roleF = e.target.value; adUsers(el, A, reload); });
    const mktOpts = cur => { const g = (A.data.settings.depts || []).map(x => [x[1], x[0]]); if (cur && !g.some(x => x[0] === cur)) g.push([cur, cur]);
      return g.map(x => `<option value="${esc(x[0])}" ${x[0] === cur ? "selected" : ""}>${esc(x[1])}</option>`).join(""); };
    const form = (p) => {
      const isNew = !p; p = p || { role: "ta", active: true };
      const body = openModal(`
        <h2 class="modal__title" id="modalTitle">${isNew ? "Thêm tài khoản" : "Sửa " + esc(p.username)}</h2>
        ${isNew ? `<label class="field"><span class="field__label" id="fULabel">Email công ty</span><input class="input" id="fU" autocapitalize="none" spellcheck="false" placeholder="ten.ho@acfc.com.vn"></label>` : ""}
        <label class="field"><span class="field__label">Tên hiển thị</span><input class="input" id="fN" value="${esc(p.name || "")}"></label>
        <label class="field"><span class="field__label">Vai trò</span><select class="select" id="fR">${["admin", "manager", "hrbp", "ta_lead", "ta", "cb_lead", "cb", "requester"].map(r => `<option value="${r}" ${p.role === r ? "selected" : ""}>${r === "requester" ? "Người yêu cầu" : ROLE_LABEL[r]}</option>`).join("")}</select></label>
        <div id="fReq"><label class="field"><span class="field__label">Loại người yêu cầu</span><select class="select" id="fK">${[["store", "Cửa hàng"], ["audit", "Finance / Audit"], ["marketing", "Marketing"], ["project", "Sale Project · Project Team"]].map(k => `<option value="${k[0]}" ${p.kind === k[0] ? "selected" : ""}>${k[1]}</option>`).join("")}</select></label>
          <label class="field" id="fSw"><span class="field__label">Cửa hàng</span><select class="select" id="fS"><option value="">—</option>${state.meta.stores.map(s => `<option ${p.store === s[2] ? "selected" : ""}>${esc(s[2])}</option>`).join("")}</select></label>
          <label class="field" id="fDw"><span class="field__label">Nhóm Marketing <span class="en">· quyết định brand được yêu cầu</span></span><select class="select" id="fD">${mktOpts(p.dept)}</select></label></div>
        <label class="field"><span class="field__label">Miền (hiển thị)</span><select class="select" id="fG"><option value="">—</option><option value="North" ${p.region === "North" ? "selected" : ""}>Miền Bắc</option><option value="South" ${p.region === "South" ? "selected" : ""}>Miền Nam</option></select></label>
        <label class="field" id="fLw"><span class="field__label">TA Lead quản lý</span><select class="select" id="fL"><option value="">— chưa có —</option>${leads.map(l => `<option value="${l.id}" ${p.leadId === l.id ? "selected" : ""}>${esc(l.name)}</option>`).join("")}</select></label>
        ${isNew ? `<label class="field"><span class="field__label">Mật khẩu / PIN tạm (người dùng phải đổi khi đăng nhập lần đầu)</span><input class="input mono" id="fP" value="${esc(randomSecret("ta"))}"></label>`
          : `<label class="check"><input type="checkbox" id="fA" ${p.active ? "checked" : ""}> Đang hoạt động</label>`}
        <div id="fErr" class="notice notice--err" hidden></div>
        <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Hủy</button><button class="btn btn--primary" type="button" id="fOk">Lưu</button></div>`);
      const sync = () => { const r = body.querySelector("#fR").value, k = body.querySelector("#fK").value;
        body.querySelector("#fReq").hidden = r !== "requester"; body.querySelector("#fSw").hidden = k !== "store"; body.querySelector("#fDw").hidden = k !== "marketing"; body.querySelector("#fLw").hidden = r !== "ta";
        const shortName = r === "requester" && k === "store", ul = body.querySelector("#fULabel"), ui = body.querySelector("#fU");
        if (ul) { ul.innerHTML = shortName ? 'Tên đăng nhập <span class="en">· nên tạo bằng nút “Tạo tài khoản + PIN cho cửa hàng chưa có”</span>' : 'Email công ty <span class="en">· dùng để đăng nhập</span>'; ui.placeholder = shortName ? "st-0001" : "ten.ho@acfc.com.vn"; }
        const pw = body.querySelector("#fP"); if (pw && !pw.dataset.touched) pw.value = randomSecret(shortName ? "pin" : "pw"); };
      body.querySelector("#fR").addEventListener("change", sync); body.querySelector("#fK").addEventListener("change", sync);
      const pw = body.querySelector("#fP"); pw && pw.addEventListener("input", () => { pw.dataset.touched = "1"; });
      sync();
      body.querySelector("#fOk").addEventListener("click", async ev => {
        const v = id => (body.querySelector(id) || {}).value || "";
        const payload = { id: p.id, name: v("#fN"), role: v("#fR"), kind: v("#fR") === "requester" ? v("#fK") : null, store: v("#fS"), dept: v("#fK") === "marketing" ? v("#fD") : "", region: v("#fG"), leadId: v("#fL"), active: isNew ? true : body.querySelector("#fA").checked };
        busy(ev.currentTarget, true, "Đang lưu…");
        const res = isNew ? await api("admin_user", { payload: Object.assign({ action: "create", username: v("#fU"), password: v("#fP") }, payload) }) : await api("admin_profile", { payload });
        if (!res.ok) { busy(ev.currentTarget, false); const e = body.querySelector("#fErr"); e.textContent = res.error; e.hidden = false; return; }
        closeModal(); toast(isNew ? `Đã tạo ${v("#fU")} · mật khẩu tạm: ${v("#fP")}` : "Đã lưu."); reload();
      });
    };
    el.querySelector("#uNew").addEventListener("click", () => form(null));
    el.querySelector("#uBulk").addEventListener("click", () => bulkImport(A, reload));
    el.querySelectorAll("[data-uedit]").forEach(b => b.addEventListener("click", () => form(A.data.profiles.find(p => p.id === b.dataset.uedit))));
    el.querySelectorAll("[data-ureset]").forEach(b => b.addEventListener("click", () => resetUser(A.data.profiles.find(x => x.id === b.dataset.ureset))));
    // ---- "Quên mã PIN / mật khẩu" requests from the sign-in screen
    const box = el.querySelector("#rsBox");
    const drawResets = list => {
      if (!box) return;
      box.hidden = !list.length; if (!list.length) { box.innerHTML = ""; return; }
      box.innerHTML = `<div class="card pad resetcard"><h2 class="section__title">🔑 Xin đặt lại mã PIN / mật khẩu <span class="tab__count tab__count--hot">${list.length}</span></h2>
        <p class="hint" style="margin:0 0 10px">Gửi từ màn hình đăng nhập. Kiểm tra đúng người (gọi lại cửa hàng / người dùng) trước khi gửi mã tạm.</p>
        ${list.map(r => `<div class="personrow"><div><div class="personrow__name">${esc(r.name)} <span class="hint">· ${esc(r.username)}</span></div>
          <div class="hint">${esc(r.at)}${r.times > 1 ? ` · gửi ${r.times} lần` : ""}${r.note ? " · " + esc(r.note) : ""}</div></div>
          <div style="display:flex;gap:6px"><button class="btn btn--primary btn--sm" type="button" data-rsdo="${esc(r.profileId)}">Đặt lại</button>
          <button class="btn btn--ghost btn--sm" type="button" data-rsno="${esc(r.profileId)}">Bỏ qua</button></div></div>`).join("")}</div>`;
      box.querySelectorAll("[data-rsdo]").forEach(b => b.addEventListener("click", () => {
        const p = A.data.profiles.find(x => x.id === b.dataset.rsdo); if (!p) return toast("Không tìm thấy tài khoản.", true);
        resetUser(p, async () => { await api("admin_reset_done", { id: p.id, how: "reset" }); A.resets = A.resets.filter(x => x.profileId !== p.id); drawResets(A.resets); pollCounts(); });
      }));
      box.querySelectorAll("[data-rsno]").forEach(b => b.addEventListener("click", async () => {
        if (!confirm("Bỏ qua yêu cầu này (không đặt lại)?")) return;
        const res = await api("admin_reset_done", { id: b.dataset.rsno, how: "dismissed" });
        if (!res.ok) return toast(res.error, true);
        A.resets = A.resets.filter(x => x.profileId !== b.dataset.rsno); drawResets(A.resets); pollCounts();
      }));
    };
    if (A.resets) drawResets(A.resets);
    api("admin_resets").then(r => { if (r.ok) { A.resets = r.requests; if (document.body.contains(el)) drawResets(A.resets); } });
    el.querySelector("#uStores").addEventListener("click", () => {
      const body = openModal(`<h2 class="modal__title" id="modalTitle">Tạo tài khoản cho cửa hàng chưa có</h2>
        <p class="hint" style="margin:0 0 10px">Mỗi cửa hàng đang mở chưa có tài khoản sẽ được tạo 1 tài khoản. Cửa hàng phải đổi PIN ở lần đăng nhập đầu.</p>
        <label class="check"><input type="radio" name="pinMode" value="random" checked> PIN ngẫu nhiên riêng cho từng cửa hàng <span class="hint">(an toàn hơn, phát qua file CSV)</span></label>
        <label class="check"><input type="radio" name="pinMode" value="shared"> Một PIN mặc định chung cho tất cả <span class="hint">(dễ phát, nhưng ai biết PIN có thể vào cửa hàng chưa đổi)</span></label>
        <label class="field" id="sharedWrap" hidden style="margin-top:8px"><span class="field__label">PIN mặc định (6 chữ số)</span><input class="input mono" id="sharedPin" inputmode="numeric" maxlength="6" value="${randomSecret("pin")}"></label>
        <div id="bsErr" class="notice notice--err" hidden></div>
        <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Hủy</button><button class="btn btn--primary" type="button" id="bsGo">Tạo tài khoản</button></div>`);
      body.querySelectorAll('[name="pinMode"]').forEach(r => r.addEventListener("change", () => { body.querySelector("#sharedWrap").hidden = !body.querySelector('[value="shared"]').checked; }));
      body.querySelector("#bsGo").addEventListener("click", ev => {
        const shared = body.querySelector('[value="shared"]').checked ? body.querySelector("#sharedPin").value.trim() : "";
        if (shared && !/^\d{6}$/.test(shared)) { const e = body.querySelector("#bsErr"); e.textContent = "PIN mặc định gồm đúng 6 chữ số."; e.hidden = false; return; }
        bulkStores(ev.currentTarget, shared);
      });
    });
    async function bulkStores(btn, shared) {
      busy(btn, true, "Đang tạo…");
      const res = { ok: true, created: [], failed: [] };
      for (let round = 0; round < 20; round++) {                // 60 stores per call
        const r = await api("admin_user", { payload: { action: "bulk_stores", limit: 60, pin: shared || undefined } });
        if (!r.ok) { res.ok = res.created.length > 0; res.error = r.error; break; }
        res.created = res.created.concat(r.created); res.failed = res.failed.concat(r.failed || []);
        btn.textContent = `Đã tạo ${res.created.length}…`;
        if (!r.remaining || !r.created.length) break;
      }
      busy(btn, false);
      if (!res.ok) { toast(res.error, true); return; }
      if (res.error) toast("Dừng giữa chừng: " + res.error + ". Tải file rồi bấm lại để tạo tiếp.", true);
      const csv = "Store,Username,PIN\n" + res.created.map(c => `"${c.store}",${c.username},${c.pin}`).join("\n");
      const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" }));
      openModal(`<h2 class="modal__title">Đã tạo ${res.created.length} tài khoản cửa hàng</h2><p class="hint">${shared
          ? `Tất cả dùng PIN mặc định <b class="mono">${esc(shared)}</b> và phải đổi ở lần đăng nhập đầu. Theo dõi cột “chưa đổi MK” để nhắc cửa hàng.`
          : "Tải file và gửi PIN cho từng cửa hàng qua kênh riêng. File chỉ hiện 1 lần, hệ thống không lưu PIN dạng đọc được."}</p>
        <div class="modal__actions"><a class="btn btn--primary" href="${url}" download="store-pins.csv">Tải store-pins.csv</a><button class="btn btn--ghost" data-close>Đóng</button></div>`);
      reload();
    }
  }
  // ---- Bulk import of personal accounts (paste from Google Sheets: tab-separated)
  // Columns: Email | Họ tên | Vai trò | Miền | Email TA Lead | Phụ trách (brand codes; * = all; OFFICE, STORE; AUDIT, MKT, SPJ)
  const ROLE_ALIASES = { "admin": "admin", "manager": "manager", "quản lý": "manager", "hrbp": "hrbp", "ta lead": "ta_lead", "ta_lead": "ta_lead", "talead": "ta_lead", "lead": "ta_lead",
    "c&b lead": "cb_lead", "cb lead": "cb_lead", "cb_lead": "cb_lead", "c&b": "cb", "cb": "cb",
    "ta": "ta", "audit": "audit", "finance": "audit", "finance/audit": "audit", "finance / audit": "audit",
    "project": "project", "project team": "project", "sale project": "project", "sp": "project" };
  const TYPE_TOKENS = { AUDIT: "audit", MKT: "marketing", MARKETING: "marketing", SPJ: "sale_project", "SALE PROJECT": "sale_project", SALEPROJECT: "sale_project" };
  function parseBulk(text, A) {
    const domains = (A.data.settings.login_domains || ["acfc.com.vn"]).map(d => String(d).toLowerCase());
    const brands = new Set(A.data.brands.map(b => String(b).toUpperCase()));
    const existing = new Map(A.data.profiles.map(p => [p.username, p]));
    const lines = text.split(/\r?\n/).map(l => l.replace(/\s+$/, "")).filter(l => l.trim());
    const rows = [];
    lines.forEach((line, i) => {
      const c = line.split("\t").map(x => x.trim());
      if (i === 0 && !/@/.test(c[0] || "")) return;                       // header row
      const r = { line: i + 1, email: (c[0] || "").toLowerCase(), name: c[1] || "", roleRaw: c[2] || "", regionRaw: c[3] || "", leadEmail: (c[4] || "").toLowerCase(), coverRaw: c[5] || "", errors: [], cover: [] };
      const m = /^[a-z0-9._%+-]+@([a-z0-9.-]+\.[a-z]{2,})$/.exec(r.email);
      if (!m) r.errors.push("email không hợp lệ"); else if (domains.indexOf(m[1]) < 0) r.errors.push("không phải email công ty");
      if (!r.name) r.errors.push("thiếu họ tên");
      const role = ROLE_ALIASES[normTxt(r.roleRaw)] || ROLE_ALIASES[r.roleRaw.toLowerCase()];
      if (!role) r.errors.push("vai trò không rõ (TA, TA Lead, HRBP, Manager, Admin, C&B, C&B Lead, Audit, Project Team)");
      r.role = role === "audit" || role === "project" ? "requester" : role; r.kind = role === "audit" || role === "project" ? role : null;
      const rg = normTxt(r.regionRaw);
      r.region = /^(north|bac|mien bac|mb)$/.test(rg) ? "North" : /^(south|nam|mien nam|mn)$/.test(rg) ? "South" : "";
      if (r.regionRaw && !r.region) r.errors.push("miền không rõ (North / South)");
      if (r.leadEmail && role !== "ta") r.errors.push("chỉ TA mới có TA Lead");
      r.coverRaw.split(/[,;\s]+/).map(x => x.trim().toUpperCase()).filter(Boolean).forEach(tok => {
        if (VBRANDS[tok]) VBRANDS[tok].forEach(type => r.cover.push({ type, brand: tok }));
        else if (TYPE_TOKENS[tok]) r.cover.push({ type: TYPE_TOKENS[tok], brand: "*" });
        else if (tok === "*" || tok === "ALL" || tok === "TẤT CẢ") r.cover.push({ type: "store", brand: "*" });
        else if (brands.has(tok)) r.cover.push({ type: "store", brand: tok });
        else r.errors.push("brand lạ: " + tok);
      });
      if (r.cover.length && ["ta", "ta_lead"].indexOf(role) < 0) r.errors.push("chỉ TA / TA Lead mới có phụ trách");
      if (r.cover.length && !r.region) r.errors.push("cần miền để gán phụ trách");
      r.exists = existing.has(r.email);
      rows.push(r);
    });
    const emails = new Set(rows.map(r => r.email));
    rows.forEach(r => {
      if (rows.filter(x => x.email === r.email).length > 1) r.errors.push("email bị trùng trong danh sách");
      if (r.leadEmail && !emails.has(r.leadEmail) && !(existing.get(r.leadEmail) || {}).role === "ta_lead" && !existing.has(r.leadEmail)) r.errors.push("không tìm thấy TA Lead " + r.leadEmail);
    });
    return rows;
  }
  function bulkImport(A, reload) {
    let rows = [];
    const body = openModal(`
      <h2 class="modal__title" id="modalTitle">Nhập nhiều tài khoản</h2>
      <p class="hint" style="margin:0 0 8px">Copy từ Google Sheets (giữ nguyên cột) rồi dán vào ô dưới. Dòng tiêu đề có thể giữ lại.</p>
      <div class="tscroll" style="margin-bottom:8px"><table class="dtable admintable"><thead><tr><th class="l">Email</th><th class="l">Họ tên</th><th class="l">Vai trò</th><th class="l">Miền</th><th class="l">Email TA Lead</th><th class="l">Phụ trách</th></tr></thead>
        <tbody><tr><td class="l mono">loan.mai@acfc.com.vn</td><td class="l">Mai Hoang Thao Loan</td><td class="l">TA</td><td class="l">South</td><td class="l mono">lead@acfc.com.vn</td><td class="l mono">CS, GAP, ODS</td></tr></tbody></table></div>
      <p class="hint" style="margin:0 0 8px">Vai trò: TA · TA Lead · HRBP · Manager · Admin · Audit. Phụ trách (chỉ TA / TA Lead, theo miền của người đó): mã brand, <b>*</b> = mọi brand, thêm <b>AUDIT</b> / <b>MKT</b> / <b>SPJ</b> nếu phụ trách loại yêu cầu đó. Mỗi người nhận mật khẩu tạm riêng, phải đổi khi đăng nhập lần đầu.</p>
      <textarea class="textarea mono" id="bkText" rows="8" placeholder="Dán dữ liệu ở đây…" style="font-size:12.5px"></textarea>
      <div id="bkPreview" style="margin-top:10px"></div>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Hủy</button><button class="btn btn--primary" type="button" id="bkGo" disabled>Tạo tài khoản</button></div>`, true);
    const ta = body.querySelector("#bkText"), pv = body.querySelector("#bkPreview"), go = body.querySelector("#bkGo");
    const draw = () => {
      rows = parseBulk(ta.value, A);
      const bad = rows.filter(r => r.errors.length), fresh = rows.filter(r => !r.exists && !r.errors.length);
      pv.innerHTML = rows.length ? `<div class="tscroll"><table class="dtable admintable"><thead><tr><th class="l">#</th><th class="l">Kiểm tra</th><th class="l">Email</th><th class="l">Họ tên</th><th class="l">Vai trò</th><th class="l">Miền</th><th class="l">TA Lead</th><th class="l">Phụ trách</th></tr></thead><tbody>
        ${rows.map(r => `<tr><td class="l">${r.line}</td><td class="l" style="white-space:normal;min-width:180px">${r.errors.length ? `<span style="color:var(--err)">✕ ${esc(r.errors.join("; "))}</span>` : r.exists ? '<span class="hint">đã có · chỉ thêm phụ trách / TA Lead</span>' : '<span style="color:var(--ok)">✓ tạo mới</span>'}</td><td class="l mono">${esc(r.email)}</td><td class="l">${esc(r.name)}</td><td class="l">${esc(r.role === "requester" ? "Audit" : ROLE_LABEL[r.role] || r.roleRaw)}</td><td class="l">${esc(r.region ? REGION_LABEL[r.region] : "")}</td>
          <td class="l mono">${esc(r.leadEmail)}</td><td class="l mono">${esc([...new Set(r.cover.map(c => c.type === "store" || VBRANDS[c.brand] ? c.brand : c.type === "audit" ? "AUDIT" : c.type === "marketing" ? "MKT" : "SPJ"))].join(", "))}</td></tr>`).join("")}
        </tbody></table></div><p class="hint">${fresh.length} tạo mới · ${rows.filter(r => r.exists && !r.errors.length).length} đã có · ${bad.length} lỗi${bad.length ? " (sửa trong Google Sheets rồi dán lại)" : ""}</p>` : "";
      go.disabled = !rows.length || bad.length > 0;
      go.textContent = `Tạo ${fresh.length} tài khoản`;
    };
    ta.addEventListener("input", () => { clearTimeout(ta._t); ta._t = setTimeout(draw, 200); });
    go.addEventListener("click", async () => {
      busy(go, true, "Đang tạo…");
      const ids = new Map(A.data.profiles.map(p => [p.username, p.id])), out = [], fails = [];
      const order = rows.slice().sort((a, b) => (a.role === "ta_lead" ? 0 : 1) - (b.role === "ta_lead" ? 0 : 1));   // leads first
      let n = 0;
      for (const r of order) {
        go.textContent = `Đang tạo ${++n}/${order.length}…`;
        const leadId = r.leadEmail ? ids.get(r.leadEmail) || "" : "";
        if (!r.exists) {
          const pw = randomSecret("pw");
          const res = await api("admin_user", { payload: { action: "create", username: r.email, password: pw, name: r.name, role: r.role, kind: r.kind, region: r.region, leadId } });
          if (!res.ok) { fails.push(r.email + ": " + res.error); continue; }
          ids.set(r.email, res.id); out.push({ email: r.email, name: r.name, role: r.role === "requester" ? "Audit" : ROLE_LABEL[r.role], password: pw });
        } else if (r.role === "ta" && leadId) {
          const p = A.data.profiles.find(x => x.username === r.email);
          const res = await api("admin_profile", { payload: { id: p.id, name: p.name, role: p.role, kind: p.kind, store: p.store, dept: p.dept, region: p.region || r.region, leadId, active: p.active } });
          if (!res.ok) fails.push(r.email + ": " + res.error);
        }
        for (const c of r.cover) {
          const res = await api("admin_resp_save", { payload: { taId: ids.get(r.email), type: c.type, brand: c.brand, region: r.region } });
          if (!res.ok) fails.push(r.email + " · " + c.brand + ": " + res.error);
        }
      }
      busy(go, false);
      const csv = "Email,Ho ten,Vai tro,Mat khau tam\n" + out.map(o => `${o.email},"${o.name}",${o.role},${o.password}`).join("\n");
      const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" }));
      openModal(`<h2 class="modal__title">Đã tạo ${out.length} tài khoản</h2>
        ${fails.length ? `<div class="notice notice--err"><span class="notice__icon">!</span><div>${fails.map(esc).join("<br>")}</div></div>` : ""}
        <p class="hint">Tải file mật khẩu tạm và gửi riêng cho từng người (tin nhắn / email cá nhân). File chỉ hiện 1 lần. Mỗi người phải đổi mật khẩu khi đăng nhập lần đầu.</p>
        <div class="modal__actions">${out.length ? `<a class="btn btn--primary" href="${url}" download="ta-accounts.csv">Tải ta-accounts.csv</a>` : ""}<button class="btn btn--ghost" data-close>Đóng</button></div>`);
      reload();
    });
  }

  function randomSecret(kind) {
    const a = new Uint32Array(4); crypto.getRandomValues(a);
    if (kind === "pin") return String(100000 + (a[0] % 900000));
    const ch = "abcdefghjkmnpqrstuvwxyz23456789"; let s = ""; for (let i = 0; i < 10; i++) s += ch[(a[i % 4] >>> (i * 3)) % ch.length]; return s;
  }

  function adResp(el, A, reload) {
    const R = A.data.responsibilities, tas = A.data.profiles.filter(p => (p.role === "ta" || p.role === "ta_lead") && p.active);
    const brands = ["*"].concat(A.data.brands.slice().sort());
    // coverage gaps for store tickets: brand × region pairs that exist in stores but have no owner
    const pairs = [...new Set(state.meta.stores.map(s => s[0] + "|" + s[3]))];
    const covered = (t, b, r) => R.some(x => x.type === t && (x.brand === "*" || x.brand === b) && (x.region === "*" || x.region === r));
    const gaps = pairs.filter(k => { const [b, r] = k.split("|"); return !covered("store", b, r); });
const REGIONS = ["South", "North"];
    const gapsOther = [["audit", "OFFICE", "OFFICE: Audit"], ["marketing", "OFFICE", "OFFICE: Marketing"], ["sale_project", "OFFICE", "OFFICE: Sale Project (Project Team)"], ["sale_project", "STORE", "STORE: Sale Project (Cashier…)"]]
      .flatMap(([t, b, l]) => REGIONS.filter(r => !covered(t, b, r)).map(r => l + " · " + REGION_LABEL[r]));
    el.innerHTML = `
      <p class="hint" style="margin-top:0">Mỗi dòng: <b>TA</b> phụ trách <b>loại yêu cầu × brand × miền</b>. Brand “*” = mọi brand. <b>OFFICE</b> = Audit, Marketing và Sale Project (Project Team); <b>STORE</b> = Sale Project (Cashier và vị trí khác). TA thấy yêu cầu của cả nhóm (cùng TA Lead) nhưng chỉ xếp được dòng của mình; TA Lead xếp được cho cả nhóm.</p>
      ${gaps.length || gapsOther.length ? `<div class="notice notice--warn" style="margin-bottom:14px"><span class="notice__icon">⚠</span><div><b>Chưa có người phụ trách:</b> ${gaps.map(k => esc(k.replace("|", " · "))).join(", ")}${gaps.length && gapsOther.length ? "; " : ""}${gapsOther.map(esc).join(", ")}. Yêu cầu thuộc các nhóm này chỉ Manager/Admin xếp được.</div></div>` : `<div class="notice notice--ok" style="margin-bottom:14px"><span class="notice__icon">✓</span><div>Mọi brand × miền đều đã có TA phụ trách.</div></div>`}
      <div class="card toolbar">
        <select class="select" id="rTa"><option value="">Chọn TA</option>${tas.map(t => `<option value="${t.id}">${esc(t.name)}${t.role === "ta_lead" ? " (Lead)" : ""}</option>`).join("")}</select>
        <select class="select" id="rType">${Object.keys(TYPE_LABEL).map(k => `<option value="${k}">${TYPE_LABEL[k]}</option>`).join("")}</select>
        <select class="select" id="rBrand">${brands.map(b => `<option value="${esc(b)}">${b === "*" ? "* Mọi brand" : esc(b)}</option>`).join("")}${Object.keys(VBRANDS).map(b => `<option value="${b}">${esc(VBRAND_LABEL[b])}</option>`).join("")}</select>
        <select class="select" id="rRegion"><option value="South">Miền Nam</option><option value="North">Miền Bắc</option><option value="*">Cả 2 miền</option></select>
        <button class="btn btn--primary btn--sm" type="button" id="rAdd">+ Thêm</button></div>
      <div class="card tscroll tablecard"><table class="dtable admintable"><thead><tr><th class="l">TA</th><th class="l">Loại</th><th class="l">Brand</th><th class="l">Miền</th><th></th></tr></thead>
        <tbody>${R.map(x => `<tr><td class="l">${esc(x.ta)}</td><td class="l">${esc(TYPE_LABEL[x.type])}</td><td class="l mono">${esc(x.brand)}</td><td class="l">${esc(REGION_LABEL[x.region])}</td>
          <td><button class="linkbtn" data-rdel="${x.id}">Xóa</button></td></tr>`).join("") || `<tr><td class="l hint" colspan="5">Chưa có dòng nào.</td></tr>`}</tbody></table></div>`;
    el.querySelector("#rBrand").addEventListener("change", e => { el.querySelector("#rType").disabled = !!VBRANDS[e.target.value]; });
    el.querySelector("#rAdd").addEventListener("click", async () => {
      const v = id => el.querySelector(id).value; if (!v("#rTa")) return toast("Chọn TA.", true);
      let res = { ok: true };
      for (const type of VBRANDS[v("#rBrand")] || [v("#rType")]) { if (res.ok) res = await api("admin_resp_save", { payload: { taId: v("#rTa"), type, brand: v("#rBrand"), region: v("#rRegion") } }); }
      if (res.ok) { toast("Đã thêm."); reload(); } else toast(res.error, true);
    });
    el.querySelectorAll("[data-rdel]").forEach(b => b.addEventListener("click", async () => { const res = await api("admin_resp_delete", { id: Number(b.dataset.rdel) }); if (res.ok) reload(); else toast(res.error, true); }));
  }

  // Marketing groups: a name, a code and its brands. People sign in with their own e-mail; Admin ▸ Tài khoản puts each one in a group (dept_code = code).
  function adMkt(el, A, reload) {
    const groups = (A.data.settings.depts || []).map(g => ({ name: g[0] || "", code: g[1] || "", user: g[2] || "", brands: Array.isArray(g[3]) ? g[3] : [] }));
    const people = g => A.data.profiles.filter(p => p.kind === "marketing" && p.active && ((g.code && p.dept === g.code) || (g.user && p.username === g.user)));
    el.innerHTML = `
      <p class="hint" style="margin-top:0">Mỗi người Marketing đăng nhập bằng <b>email công ty</b> của mình và chỉ yêu cầu được cho cửa hàng thuộc brand của nhóm (để trống = mọi brand).
        Thêm người ở <b>Tài khoản ▸ + Thêm tài khoản</b>, loại <b>Marketing</b>, rồi chọn nhóm.</p>
      <div class="setgrid formcol"><div class="setgrid__top"><button class="btn btn--ghost btn--sm" type="button" id="mkAdd">+ Thêm nhóm</button></div>${SAVEBAR}
        <div class="setgrid__body"><div id="mkRows">${groups.map(mkRow).join("")}</div><div id="mkMsg"></div></div></div>`;
    function mkRow(g) {
      const who = people(g);
      return `<div class="card pad mkrow" data-user="${esc(g.user)}">
        <div class="toolbar" style="margin:0">
          <label class="field" style="flex:2 1 220px;margin:0"><span class="field__label">Tên nhóm</span><input class="input" data-k="name" value="${esc(g.name)}" placeholder="Marketing – Nhóm 1"></label>
          <label class="field" style="flex:0 1 130px;margin:0"><span class="field__label">Mã</span><input class="input mono" data-k="code" value="${esc(g.code)}" ${who.length ? "readonly" : ""} placeholder="MKT1"></label>
        </div>
        <label class="field" style="margin:10px 0 0"><span class="field__label">Brand của nhóm <span class="en">· mã brand, cách nhau bởi dấu phẩy; để trống = mọi brand</span></span>
          <input class="input mono" data-k="brands" value="${esc(g.brands.join(", "))}" placeholder="GAP, BR, MNG"></label>
        <p class="hint" style="margin:10px 0 0">${who.length ? `${who.length} người: ${who.map(p => esc(p.name)).join(", ")}` : "Chưa có người trong nhóm."}</p>
      </div>`;
    }
    el.querySelector("#mkAdd").addEventListener("click", () => {
      const box = el.querySelector("#mkRows"), used = [...box.querySelectorAll('[data-k="code"]')].map(x => x.value.trim().toUpperCase());
      let n = 1; while (used.indexOf("MKT" + n) >= 0) n++;
      box.insertAdjacentHTML("beforeend", mkRow({ name: "", code: "MKT" + n, user: "", brands: [] })); box.lastElementChild.querySelector("input").focus();
    });
    const mkState = () => JSON.stringify([...el.querySelectorAll(".mkrow")].map(r => [...r.querySelectorAll("[data-k]")].map(x => x.value.trim())).filter(v => v[0] || v[2]));   // name, code, brands; an untouched new row doesn't count
    bindSave(el, el, { state: mkState, done: "Đã lưu nhóm Marketing.", after: reload, save: async () => {
      const known = new Set(A.data.brands.map(b => String(b).toUpperCase())), msg = el.querySelector("#mkMsg"), bad = [];
      const rows = [...el.querySelectorAll(".mkrow")].map(r => {
        const v = k => r.querySelector(`[data-k="${k}"]`).value.trim();
        return { name: v("name"), code: v("code").toUpperCase(), user: r.dataset.user, brands: v("brands").split(/[,;\s]+/).map(x => x.trim().toUpperCase()).filter(Boolean) };
      }).filter(g => g.name || g.user || g.brands.length);
      rows.forEach(g => {
        if (!g.name || !g.code) bad.push((g.name || g.code || "Nhóm mới") + ": thiếu tên hoặc mã");
        g.brands.filter(b => !known.has(b)).forEach(b => bad.push(g.name + ": brand lạ " + b));
      });
      if (new Set(rows.map(g => g.code)).size !== rows.length) bad.push("Mã nhóm bị trùng");
      const fail = list => { msg.innerHTML = `<div class="notice notice--err"><span class="notice__icon">!</span><div>${list.map(esc).join("<br>")}</div></div>`; };
      msg.innerHTML = "";
      if (bad.length) { fail(bad); return null; }
      const res = await api("admin_setting", { key: "depts", value: rows.map(g => [g.name, g.code, g.user, g.brands]) });
      if (!res.ok) { fail([res.error]); return null; }
      return res;
    } });
  }

  // ---- HR ▸ Sale Project: HRBP / Manager / Admin create projects; the Operations Project Team requests part-timers for them
  async function loadSP() {
    const res = await api("sp_events");
    state.sp = res.ok ? res : { error: res.error };
    if (state.session && state.taTab === "sp") renderSPPage(document.getElementById("view"));
  }
  function renderSPPage(view) {
    const S = state.sp;
    if (!S) { view.innerHTML = `<h1 class="page-title">Sale Project</h1><div class="reqs"><div class="skeleton"></div></div>`; loadSP(); return; }
    if (S.error) { view.innerHTML = `<h1 class="page-title">Sale Project</h1><div class="notice notice--err"><span class="notice__icon">!</span><div>${esc(S.error)}</div></div>`; return; }
    const pos = (state.spPos = state.spPos || S.positions.slice());
    const yr = iso => dm(iso) + "/" + iso.slice(0, 4);
    view.innerHTML = `
      <div class="listhead">
        <div><h1 class="page-title">Sale Project</h1>
          <p class="page-sub" style="margin:0">HR tạo Sale Project (tên, thời gian, Tỉnh / Thành, địa điểm). Khi <b>đang bật</b> và chưa kết thúc, <b>Project Team</b> (Operations) thấy và gửi yêu cầu Part-time cho Sale Project đó. Yêu cầu vẫn qua HRBP duyệt rồi tới TA.</p></div>
        <button class="btn btn--primary btn--sm" type="button" data-spedit="">+ Tạo Sale Project</button>
      </div>
      ${S.projectTeam ? "" : `<div class="notice notice--warn" style="margin-bottom:14px"><span class="notice__icon">⚠</span><div>Chưa có tài khoản Project Team. Admin tạo ở <b>Admin ▸ Tài khoản</b>, vai trò “Người yêu cầu”, loại <b>Sale Project · Project Team</b> (email công ty).</div></div>`}
      <div class="card tscroll tablecard"><table class="dtable admintable" id="spTable"><thead><tr><th class="l">Sale Project</th><th class="l">Thời gian</th><th class="l">Tỉnh / Thành</th><th class="l">Địa điểm</th><th>Yêu cầu</th><th class="l">Trạng thái</th><th></th></tr></thead>
      <tbody>${S.events.map(e => `<tr><td class="l"><b>${esc(e.name)}</b>${e.updatedBy ? `<div class="hint">Sửa bởi ${esc(e.updatedBy)}</div>` : ""}</td><td class="l">${yr(e.starts_on)} → ${yr(e.ends_on)}</td>
        <td class="l">${e.city ? esc(e.city) + ` <span class="hint">· ${e.region === "North" ? "miền Bắc" : "miền Nam"}</span>` : '<span class="hint">chưa có</span>'}</td><td class="l">${e.location ? esc(e.location) : '<span class="hint">chưa có</span>'}</td>
        <td>${e.tickets ? `<b>${e.slots}</b> lượt <span class="hint">· ${e.tickets} phiếu</span>` : '<span class="hint">—</span>'}</td>
        <td class="l">${e.enabled && e.ends_on >= state.meta.today && e.city && e.location ? '<span class="badge badge--done">Đang mở</span>' : e.enabled && e.ends_on < state.meta.today ? '<span class="badge badge--past">Đã kết thúc</span>' : e.enabled ? '<span class="badge badge--warn">Thiếu địa điểm</span>' : '<span class="badge badge--past">Tắt</span>'}</td>
        <td><button class="linkbtn" data-spedit="${e.id}">Sửa</button></td></tr>`).join("") || `<tr><td class="l hint" colspan="7">Chưa có Sale Project.</td></tr>`}</tbody></table></div>
      <div class="card pad" style="margin-top:18px">
        <h2 class="section__title" style="margin:0 0 4px">Vị trí cho Project Team chọn <span class="en">· Positions</span></h2>
        <p class="hint" style="margin:0 0 12px">Dùng chung cho mọi Sale Project. Project Team chọn 1 vị trí cho mỗi yêu cầu.</p>
        <div class="chips" id="spPos">${pos.map((x, i) => `<span class="pick">${esc(x)}<button type="button" data-posdel="${i}" aria-label="Bỏ ${esc(x)}">×</button></span>`).join("")}</div>
        <div class="toolbar" style="margin-top:12px"><input class="input" id="spPosNew" maxlength="60" placeholder="Thêm vị trí, VD: Kho" style="max-width:260px">
          <button class="btn btn--ghost btn--sm" type="button" id="spPosAdd">+ Thêm</button>
          <button class="btn btn--primary btn--sm" type="button" id="spPosSave" ${JSON.stringify(pos) === JSON.stringify(S.positions) ? "disabled" : ""}>Lưu danh sách</button></div>
      </div>`;
    view.querySelector("#spPos").addEventListener("click", e => { const b = e.target.closest("[data-posdel]"); if (!b) return; pos.splice(+b.dataset.posdel, 1); renderSPPage(view); });
    const add = () => { const i = view.querySelector("#spPosNew"), v = i.value.trim(); if (!v) return;
      if (pos.some(x => x.toLowerCase() === v.toLowerCase())) { toast("Vị trí đã có.", true); return; } pos.push(v); renderSPPage(view); };
    view.querySelector("#spPosAdd").addEventListener("click", add);
    view.querySelector("#spPosNew").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); add(); } });
    view.querySelector("#spPosSave").addEventListener("click", async e => {
      busy(e.currentTarget, true, "Đang lưu…");
      const res = await api("sp_positions", { list: pos });
      if (!res.ok) { busy(e.currentTarget, false); toast(res.error, true); return; }
      toast("Đã lưu danh sách vị trí."); state.spPos = null; state.sp = null; renderSPPage(view);
    });
    view.querySelectorAll("[data-spedit]").forEach(b => b.addEventListener("click", () => editSP(S.events.find(x => String(x.id) === b.dataset.spedit), S, view)));
  }
  function editSP(e, S, view) {
    const t = state.meta.today, x = e || { name: "", starts_on: addDaysIso(t, 1), ends_on: addDaysIso(t, 7), city: "", location: "", enabled: true };
    const body = openModal(`<h2 class="modal__title" id="modalTitle">${e ? "Sửa Sale Project" : "Tạo Sale Project"}</h2>
      <label class="field"><span class="field__label">Tên Sale Project <span class="reqmark">*</span></span><input class="input" id="spN" maxlength="80" value="${esc(x.name)}" placeholder="VD: Super Sale 2026"></label>
      <div class="timepair"><label class="field" style="margin:0"><span class="field__label">Từ ngày <span class="reqmark">*</span></span><input class="input" type="date" id="spS" value="${x.starts_on}"></label><div class="timepair__arrow">→</div>
        <label class="field" style="margin:0"><span class="field__label">Đến ngày <span class="reqmark">*</span></span><input class="input" type="date" id="spE" value="${x.ends_on}"></label></div>
      <label class="field" style="margin-top:12px"><span class="field__label">Tỉnh / Thành <span class="reqmark">*</span> <span class="en">· quyết định miền và TA phụ trách</span></span>
        <select class="select" id="spC"><option value="">Chọn tỉnh / thành</option>${S.cities.map(c => `<option value="${esc(c[0])}" ${c[0] === x.city ? "selected" : ""}>${esc(c[0])} · ${c[1] === "North" ? "miền Bắc" : "miền Nam"}</option>`).join("")}</select></label>
      <label class="field"><span class="field__label">Địa điểm <span class="reqmark">*</span></span><input class="input" id="spL" maxlength="120" value="${esc(x.location || "")}" placeholder="VD: SECC Q7, Hall B"></label>
      <label class="check"><input type="checkbox" id="spOn" ${x.enabled ? "checked" : ""}> Mở cho Project Team gửi yêu cầu</label>
      <div id="spErr" class="notice notice--err" style="margin-top:12px" hidden></div>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Hủy</button><button class="btn btn--primary" type="button" id="spOk">Lưu</button></div>`);
    body.querySelector("#spOk").addEventListener("click", async ev => {
      const v = id => body.querySelector(id).value;
      busy(ev.currentTarget, true, "Đang lưu…");
      const res = await api("admin_event", { payload: { id: e ? e.id : null, name: v("#spN"), starts_on: v("#spS"), ends_on: v("#spE"), city: v("#spC"), location: v("#spL"), enabled: body.querySelector("#spOn").checked } });
      if (!res.ok) { busy(ev.currentTarget, false); const er = body.querySelector("#spErr"); er.textContent = res.error; er.hidden = false; return; }
      closeModal(); toast(e ? "Đã lưu Sale Project." : "Đã tạo Sale Project."); state.sp = null; renderSPPage(view);
    });
  }

  function adEvents(el, A, reload) {
    const E = A.data.events;
    el.innerHTML = `<p class="hint" style="margin-top:0">Khi sự kiện <b>đang bật</b> và chưa kết thúc, Cửa hàng và Marketing thấy lựa chọn “Sale Project · tên sự kiện”, chỉ đặt được ngày trong khoảng sự kiện.</p>
      <div class="toolbar"><button class="btn btn--primary btn--sm" type="button" data-ev="">+ Thêm sự kiện</button></div>
      <div class="card tscroll tablecard"><table class="dtable admintable"><thead><tr><th class="l">Sự kiện</th><th class="l">Từ</th><th class="l">Đến</th><th class="l">Vị trí</th><th class="l">Trạng thái</th><th></th></tr></thead>
      <tbody>${E.map(e => `<tr><td class="l"><b>${esc(e.name)}</b></td><td class="l">${dm(e.starts_on)}/${e.starts_on.slice(0, 4)}</td><td class="l">${dm(e.ends_on)}/${e.ends_on.slice(0, 4)}</td><td class="l">${esc(e.position)}</td>
        <td class="l">${e.enabled ? '<span class="badge badge--done">Đang bật</span>' : '<span class="badge badge--past">Tắt</span>'}</td><td><button class="linkbtn" data-ev="${e.id}">Sửa</button></td></tr>`).join("") || `<tr><td class="l hint" colspan="6">Chưa có sự kiện.</td></tr>`}</tbody></table></div>`;
    el.querySelectorAll("[data-ev]").forEach(b => b.addEventListener("click", () => {
      const e = E.find(x => String(x.id) === b.dataset.ev) || { name: "", starts_on: state.meta.today, ends_on: state.meta.today, position: "Sale Project Staff", enabled: false };
      const body = openModal(`<h2 class="modal__title">${e.id ? "Sửa sự kiện" : "Thêm sự kiện"}</h2>
        <label class="field"><span class="field__label">Tên</span><input class="input" id="eN" value="${esc(e.name)}" placeholder="Super Sale 2026"></label>
        <div class="timepair"><label class="field" style="margin:0"><span class="field__label">Từ ngày</span><input class="input" type="date" id="eS" value="${e.starts_on}"></label><div class="timepair__arrow">→</div>
          <label class="field" style="margin:0"><span class="field__label">Đến ngày</span><input class="input" type="date" id="eE" value="${e.ends_on}"></label></div>
        <label class="field" style="margin-top:12px"><span class="field__label">Vị trí</span><input class="input" id="eP" value="${esc(e.position)}"></label>
        <label class="check"><input type="checkbox" id="eOn" ${e.enabled ? "checked" : ""}> Bật cho người yêu cầu</label>
        <div class="modal__actions"><button class="btn btn--ghost" data-close>Hủy</button><button class="btn btn--primary" id="eOk">Lưu</button></div>`);
      body.querySelector("#eOk").addEventListener("click", async () => {
        const v = id => body.querySelector(id).value;
        const res = await api("admin_event", { payload: { id: e.id, name: v("#eN"), starts_on: v("#eS"), ends_on: v("#eE"), position: v("#eP"), enabled: body.querySelector("#eOn").checked } });
        if (res.ok) { closeModal(); reload(); } else toast(res.error, true);
      });
    }));
  }

  function adReasons(el, A, reload) {
    const R = A.data.reasons, SC = { store: "Cửa hàng", audit: "Audit", marketing: "Marketing", sale_project: "Sale Project", all: "Tất cả" };
    el.innerHTML = `<div class="toolbar"><button class="btn btn--primary btn--sm" type="button" data-rs="">+ Thêm lý do</button></div>
      <div class="card tscroll tablecard"><table class="dtable admintable"><thead><tr><th class="l">Lý do</th><th class="l">Áp dụng</th><th class="l">Cần ghi chú</th><th class="l">Thứ tự</th><th class="l">Bật</th><th></th></tr></thead>
      <tbody>${R.map(r => `<tr class="${r.active ? "" : "is-off"}"><td class="l">${esc(r.label)}</td><td class="l">${SC[r.scope]}</td><td class="l">${r.note_required ? "✓" : ""}</td><td class="l">${r.sort}</td><td class="l">${r.active ? "✓" : "—"}</td><td><button class="linkbtn" data-rs="${r.id}">Sửa</button></td></tr>`).join("")}</tbody></table></div>`;
    el.querySelectorAll("[data-rs]").forEach(b => b.addEventListener("click", () => {
      const r = R.find(x => String(x.id) === b.dataset.rs) || { label: "", scope: "store", note_required: false, sort: 100, active: true };
      const body = openModal(`<h2 class="modal__title">${r.id ? "Sửa lý do" : "Thêm lý do"}</h2>
        <label class="field"><span class="field__label">Lý do</span><input class="input" id="rL" value="${esc(r.label)}"></label>
        <label class="field"><span class="field__label">Áp dụng cho</span><select class="select" id="rS">${Object.keys(SC).map(k => `<option value="${k}" ${r.scope === k ? "selected" : ""}>${SC[k]}</option>`).join("")}</select></label>
        <label class="field"><span class="field__label">Thứ tự</span><input class="input" type="number" id="rO" value="${r.sort}"></label>
        <label class="check"><input type="checkbox" id="rN" ${r.note_required ? "checked" : ""}> Bắt buộc ghi chú</label>
        <label class="check"><input type="checkbox" id="rA" ${r.active ? "checked" : ""}> Đang dùng</label>
        <div class="modal__actions"><button class="btn btn--ghost" data-close>Hủy</button><button class="btn btn--primary" id="rOk">Lưu</button></div>`);
      body.querySelector("#rOk").addEventListener("click", async () => {
        const res = await api("admin_reason", { payload: { id: r.id, label: body.querySelector("#rL").value, scope: body.querySelector("#rS").value, sort: Number(body.querySelector("#rO").value), note_required: body.querySelector("#rN").checked, active: body.querySelector("#rA").checked } });
        if (res.ok) { closeModal(); reload(); } else toast(res.error, true);
      });
    }));
  }

  const SETTING_HELP = {
    urgent_days: "Số ngày tính là GẤP (mặc định 2: ngày mai và ngày kia)", max_headcount: "Số người tối đa mỗi ngày trong 1 yêu cầu",
    max_days_per_ticket: "Số ngày tối đa trong 1 yêu cầu (mặc định 15; áp dụng cả Nhập bù)",
    split_login: "Tách trang đăng nhập: true = trang chính chỉ có Cửa hàng, email đăng nhập tại /hr/ (tạm thời)", store_no_pin: "Cửa hàng vào không cần mã PIN: true / false. Bảng công vẫn cần PIN (tạm thời)",
    max_hours_month: "Số giờ quy đổi tối đa xếp cho 1 part-timer trong 1 tháng, tính mọi cửa hàng (mặc định 90; giờ đêm, lễ tính nhiều hơn)", max_audit_stores: "Số cửa hàng tối đa trong 1 nhóm Audit",
    horizon_days: "Đặt trước tối đa bao nhiêu ngày", quick_shifts: "Ca chọn nhanh (JSON)", positions: "Vị trí theo loại yêu cầu (JSON)", depts: "Nhóm Marketing đăng nhập bằng PIN: [tên, mã, tài khoản, [brand]] (sửa ở tab Nhóm Marketing)",
    hr_contact: "Email hỗ trợ hiện ở màn hình đăng nhập", sync_url: "URL /exec của Apps Script đồng bộ (cho nút Đồng bộ ngay)",
    login_domains: "Tên miền email công ty được phép đăng nhập, vd. [\"acfc.com.vn\"] (JSON)"
  };
  function adSettings(el, A, reload) {
    const S = A.data.settings;
    el.innerHTML = `<div class="setgrid formcol"><p class="hint setgrid__top">Giá trị theo định dạng JSON: số viết thẳng (2), chữ trong ngoặc kép ("…").</p>${SAVEBAR}<div class="card pad setgrid__body">${Object.keys(SETTING_HELP).map(k => `<label class="field"><span class="field__label"><span class="mono">${k}</span> <span class="en">· ${esc(SETTING_HELP[k])}</span></span>
      <input class="input mono" data-set="${k}" value="${esc(JSON.stringify(S[k] === undefined ? "" : S[k]))}"></label>`).join("")}</div></div>`;
    bindSave(el, el, {
      items: [...el.querySelectorAll("[data-set]")].map(x => ({ el: x, label: x.dataset.set, check: v => { try { JSON.parse(v); return ""; } catch (e) { return "giá trị JSON không hợp lệ."; } },
        save: v => api("admin_setting", { key: x.dataset.set, value: JSON.parse(v) }) })),
      after: async () => { const m = await api("meta"); if (m.ok && !m.public) state.meta = m; reload(); } });
  }

  function adSync(el, A, reload) {
    const url = A.data.settings.sync_url || "", runs = A.data.syncRuns;
    el.innerHTML = `<div class="card pad"><h2 class="section__title">Đồng bộ ngay</h2>
      <p class="hint">Tự động: part-timer, cửa hàng và tuyển dụng full-time (RRT Tracking ▸ NEW MASTER) mỗi giờ, sao lưu sang Google Sheet mỗi đêm. Bấm nút khi cần cập nhật ngay.</p>
      ${url ? "" : `<div class="notice notice--warn"><span class="notice__icon">⚠</span><div>Chưa có <span class="mono">sync_url</span> (Cài đặt). Dán URL /exec của Apps Script đồng bộ vào đó.</div></div>`}
      <div class="cal__quick">${[["people", "Part-timer (PT DB)"], ["stores", "Cửa hàng (RRT Set up)"], ["fulltime", "Tuyển dụng FT (NEW MASTER)"], ["rrt", "Ca part-time (RRT)"], ["mirror", "Sao lưu sang Google Sheet"]].map(k => `<button class="btn btn--ghost btn--sm" type="button" data-sync="${k[0]}" ${url ? "" : "disabled"}>↻ ${k[1]}</button>`).join("")}</div></div>
      <div class="card tscroll tablecard"><table class="dtable admintable"><thead><tr><th class="l">Lúc</th><th class="l">Loại</th><th class="l">Bởi</th><th class="l">Kết quả</th></tr></thead>
      <tbody>${runs.map(r => `<tr><td class="l">${esc(new Date(r.started_at).toLocaleString("vi-VN"))}</td><td class="l">${esc(r.kind)}</td><td class="l">${esc(r.requested_by || "tự động")}</td>
        <td class="l">${r.ok === null ? SPIN + " đang chạy" : r.ok ? "✓ " + esc(r.message || "") : '<span style="color:var(--err)">✕ ' + esc(r.message || "") + "</span>"}</td></tr>`).join("") || `<tr><td class="l hint" colspan="4">Chưa chạy lần nào.</td></tr>`}</tbody></table></div>`;
    el.querySelectorAll("[data-sync]").forEach(b => b.addEventListener("click", async ev => {
      busy(ev.currentTarget, true, "Đang đồng bộ…");
      const res = await api("force_sync", { kind: b.dataset.sync, url });
      busy(ev.currentTarget, false);
      if (res.ok) { toast(res.message || "Đã đồng bộ."); reload(); } else toast(res.error, true);
    }));
  }

  // ---------------------------------------------------------------- toolkit for assets/att.js (Phase 2)
  window.PTR_UI = { recount: pollCounts, SAVEBAR, bindSave, leaveOK, api, esc, toast, openModal, closeModal, busy, sess, hasRole, isRequester, state, CFG, pad, dm, toDate, isoOf, addDaysIso, DOW,
    go: tab => { if (isRequester()) { state.tab = tab; renderMain(); } else { state.taTab = tab; renderHR(); } } };

  // ---------------------------------------------------------------- boot
  document.getElementById("logoutBtn").addEventListener("click", () => { document.getElementById("menu").hidden = true; logout(false); });
  window.PTR_NAV.help = html => openModal(html);
  document.getElementById("swapBtn").addEventListener("click", () => {
    if (state.draft && Object.keys(state.draft.days || {}).length && !confirm("Yêu cầu đang tạo chưa được gửi. Đổi cửa hàng và bỏ yêu cầu này?")) return;
    logout(true);
  });
  document.getElementById("instBtn").addEventListener("click", () => { document.getElementById("menu").hidden = true; window.PTR_NAV.start(); });
  document.getElementById("pwBtn").addEventListener("click", () => { document.getElementById("menu").hidden = true; openPassword(false); });
  document.getElementById("menuBtn").addEventListener("click", e => { const m = document.getElementById("menu"); m.hidden = !m.hidden; e.currentTarget.setAttribute("aria-expanded", String(!m.hidden)); });
  document.addEventListener("click", e => { if (!e.target.closest(".menuwrap")) document.getElementById("menu").hidden = true; });
  window.PTR_NOTIF.init({ api, esc, user: () => (state.session ? sess().id || sess().account : null), open: openNotice, goAll: goNotif, recount: () => pollCounts(),
    changed: () => {                                                    // read or new: bell and menu follow at once, without waiting for the next count
      if (!state.counts || !document.getElementById("subnav")) return;
      state.counts.unread = window.PTR_NOTIF.unread(); bellCount(); drawNav();
      if (isRequester() && state.tab === "inbox") renderInbox(document.getElementById("view"));
    } });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && state.session) pollCounts(); });
  // the tab bar is redrawn on every tab change: keep its horizontal scroll, and only nudge it if the selected tab is hidden
  (async function boot() {
    if (!CFG.SUPABASE_URL && !window.PTR_SUPABASE_MOCK) {
      app.innerHTML = `<div class="card empty"><div class="empty__icon">⚙</div><div>Chưa cấu hình máy chủ (config.js ▸ SUPABASE_URL / SUPABASE_KEY).</div></div>`; return;
    }
    // never spin forever: after 20 s show "Thử lại" (a stuck sign-in refresh, a blocked script, a slow network)
    const meta = await Promise.race([api("meta"), new Promise(ok => setTimeout(() => ok({ ok: false, error: "Không kết nối được máy chủ sau 20 giây. Kiểm tra mạng, đóng các tab khác của trang này rồi thử lại." }), 20000))]);
    if (!meta.ok) {
      app.innerHTML = `<div class="card empty"><div class="empty__icon">⚠</div><div>${esc(meta.error || "Không tải được dữ liệu.")}</div>
        <button class="btn btn--primary" type="button" onclick="location.reload()" style="margin-top:14px">Thử lại</button></div>`;
      return;
    }
    state.publicMeta = meta.public ? meta : Object.assign({}, meta);
    state.meta = meta;
    state.session = loadSession();
    if (state.session && meta.public) state.session = null;           // Supabase session gone → log in again
    if (!state.session) { try { window.PTR_STORE.removeItem(KEY_SESSION); } catch (e) { /* ignore */ } renderLogin(); return; }
    const s = await api("session");
    if (!s.ok) { renderLogin(); return; }
    state.session.session = s.session; state.session.exp = Date.now() + 365 * 864e5; saveSession(state.session);   // every visit renews it
    if (toOwnEntry()) return;
    if (s.session.mustChange) { renderLogin(); openPassword(true); return; }
    restorePlace();
    startApp();
  })();
})();
