/* ACFC Part-time 2.0 — Phase 2: chấm công (timesheets), tổng hợp giờ, bảng lương, lương & chấm công (Admin).
   Uses the toolkit app.js puts on window.PTR_UI. Every rule lives in the database (migrations 0019–0024). */
(function () {
  "use strict";
  const U = () => window.PTR_UI;
  const esc = s => U().esc(s);
  const A = { route: "periods", periods: null, period: null, batches: null, batchId: null, batch: null, filter: { status: "", q: "", issues: false },
              version: "w", people: null, peopleMonth: null, peopleWarn: false, peopleSort: "projected", admin: null, adminSec: "settings", cycles: null,
              picks: {}, mode: null, listView: "store", shiftRows: null, lineView: "line", shiftFocus: "" };
  try { A.version = localStorage.getItem(((window.PTR_CONFIG || {}).STORAGE_PREFIX || "") + "ptr.att.version") || "w"; } catch (e) { /* ignore */ }

  // ---------------------------------------------------------------- labels
  const STATUS = {
    draft: ["Chưa gửi cửa hàng", "badge--wait"], with_store: ["Chờ cửa hàng xác nhận", "badge--open"], store_done: ["Chờ TA kiểm tra", "badge--sync"],
    submitted: ["Chờ HRBP xác nhận", "badge--back"], returned: ["HRBP trả lại TA", "badge--err"], confirmed: ["Đã chốt", "badge--done"] };
  const FLAG = {
    no_scan: ["Không quẹt", "err"], missing_in: ["Thiếu giờ vào", "err"], missing_out: ["Thiếu giờ ra", "err"], unknown_person: ["MSNV chưa có", "err"],
    wrong_location: ["⚠ Khác địa điểm", "warn"], over_end: ["Ra sau giờ ca", "warn"], no_shift: ["Quẹt khi không có ca", "warn"],
    b2b: ["Liền ca", "info"], registration: ["Ngày đăng ký vân tay", "info"],
    late_in: ["Vào trễ", ""], early_out: ["Về sớm", ""], outside_scans: ["Có quẹt ngoài ca", ""], extra_scans: ["Quẹt thừa", ""] };
  const ISSUE_FLAGS = ["no_scan", "missing_in", "missing_out", "wrong_location", "over_end", "no_shift", "unknown_person", "registration"];
  const STORE_ST = { pending: ["Chờ", ""], ok: ["Đồng ý", "ok"], disputed: ["Không đồng ý", "err"], no_answer: ["Chưa xác nhận", "warn"] };
  const HRBP_ST = { pending: ["Chờ", ""], accepted: ["Đã duyệt", "ok"], rejected: ["Từ chối", "err"] };
  const POS_LABEL = p => p === "store" ? "Cửa hàng" : p === "optician" ? "Optician (OWNDAYS)" : p === "audit" ? "Audit" : p === "marketing" ? "Event Staff (Marketing)" : p.indexOf("sp:") === 0 ? "Sale Project · " + p.slice(3) : p;
  const BUCKET = { reg_day: "Ngày thường – ngày (06–22)", reg_night: "Ngày thường – đêm (22–06)", hol_day: "Ngày lễ – ngày", hol_night: "Ngày lễ – đêm" };
  const SETTING = {
    max_hours_month: ["Giờ quy đổi tối đa / người / tháng", "giờ"], max_hours_month_hl: ["Giờ quy đổi tối đa / người / tháng · Hạ Long (từ 01/2027)", "giờ"], pay_threshold: ["Thu nhập tối đa / người / tháng, từ 01/2027 (chỉ cảnh báo, 0 = không đặt)", "VND"],
    att_reach_before_min: ["Quẹt trước giờ vào ca tối đa", "phút"], att_reach_after_min: ["Quẹt sau giờ hết ca tối đa", "phút"],
    att_b2b_gap_min: ["Khoảng cách tối đa để tính là Liền ca", "phút"], att_reg_guard_days: ["Ngày đăng ký vân tay: trong vòng … ngày sau khi TA xác minh", "ngày"],
    att_over_end_min: ["Quẹt ra sau giờ hết ca từ … thì đánh dấu “Ra sau giờ ca”", "phút"],
    att_store_days: ["Số ngày cửa hàng có để xác nhận", "ngày"], att_merge_min: ["Hai lần quẹt cách nhau ≤ … là một", "phút"],
    att_min_pair_min: ["Cặp vào–ra ngắn hơn … là một lần quẹt", "phút"] };

  const num = (n, d) => (Math.round((Number(n) || 0) * Math.pow(10, d == null ? 1 : d)) / Math.pow(10, d == null ? 1 : d)).toLocaleString("vi-VN");
  const vnd = n => (Number(n) || 0).toLocaleString("vi-VN") + " đ";
  const hm = ts => ts ? ts.slice(11, 16) : "";
  const dmy = iso => iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) : "";
  const dmyFull = iso => iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4) : "";
  const dtLabel = ts => ts ? hm(ts) + " " + dmy(ts.slice(0, 10)) : "";
  const tsLocal = ts => { if (!ts) return ""; const d = new Date(ts); return U().pad(d.getHours()) + ":" + U().pad(d.getMinutes()) + " " + U().pad(d.getDate()) + "/" + U().pad(d.getMonth() + 1); };
  const badge = st => { const s = STATUS[st] || [st, ""]; return `<span class="badge ${s[1]}">${esc(s[0])}</span>`; };
  const flagTags = (flags, skip) => (flags || []).filter(f => !(skip || []).includes(f)).map(f => { const x = FLAG[f] || [f, ""]; return `<span class="tag atag atag--${x[1] || "muted"}">${esc(x[0])}</span>`; }).join(" ");
  const pill = (map, st) => { const x = map[st] || [st, ""]; return `<span class="tag${x[1] ? " tag--" + (x[1] === "err" ? "err" : x[1]) : ""}">${esc(x[0])}</span>`; };
  const isIssue = l => (l.flags || []).some(f => ISSUE_FLAGS.includes(f)) || l.b2b === "pending" || l.store.status === "disputed" || l.hrbp.status === "rejected"
    || (l.taNote && l.store.status === "pending") || (hrRole() && l.adjRole === "store" && l.hrbp.status === "pending");
  const fixed = l => l.adjIn || l.adjOut || l.override;
  const noTime = l => l.kind === "shift" && (!(l.adjIn || l.scanIn) || !(l.adjOut || l.scanOut));
  const inStatus = (b, st) => !st || b.status === st || (st === "overdue" && b.overdue) || (st === "ta" && (b.status === "store_done" || b.status === "returned"));
  const hrRole = () => !U().isRequester();
  const role = () => U().sess().role;
  const can = (...r) => r.includes(role());
  function rerender() { const v = document.getElementById("view"); if (v) render(A.tab, v); }

  // ---------------------------------------------------------------- entry
  function render(tab, view) {
    A.tab = tab;
    if (tab !== "att" || A.route !== "batch") dropBar();
    if (tab === "people") return renderPeople(view);
    if (tab === "payroll") return renderPayroll(view);
    if (tab === "attadmin") return renderAdmin(view);
    if (A.route === "batch" && A.batchId) return renderBatch(view);
    if (A.route === "batches" && A.period) return renderBatches(view);
    return renderPeriods(view);
  }
  function openBatch(id) { A.route = "batch"; A.batchId = id; A.batch = null; A.picks = {}; A.mode = null; U().go("att"); }
  // from "Việc cần làm": the newest period that has timesheets in this state
  async function openList(status) {
    const st = status === "store_done" ? "ta" : status, keys = st === "ta" ? ["store_done", "returned"] : st === "overdue" ? ["with_store"] : [st];
    const r = await U().api("att_periods"); if (!r.ok) { if (!r.relogin) U().toast(r.error, true); return; }
    const p = r.periods.find(x => keys.some(k => (x.batches || {})[k]));
    A.periods = r; A.batches = null; A.filter.status = p ? st : ""; A.filter.issues = false; A.filter.q = ""; A.listView = "store";
    if (p) { A.period = { month: p.month, half: p.half }; A.route = "batches"; } else A.route = "periods";
    U().go("att");
  }
  // where the person is, for the refresh (app.js); called with a saved place it goes back there
  function place(p) {
    if (!p) return { route: A.route, period: A.period, batchId: A.batchId, status: A.filter.status, listView: A.listView, lineView: A.lineView, adminSec: A.adminSec, peopleMonth: A.peopleMonth };
    Object.assign(A, { route: p.route || "periods", period: p.period || null, batchId: p.batchId || null, listView: p.listView || "store", lineView: p.lineView || "line", adminSec: p.adminSec || "settings", peopleMonth: p.peopleMonth || null });
    A.filter.status = p.status || "";
  }
  // signing out: nothing of this person's stays for the next one
  function reset() {
    Object.assign(A, { route: "periods", periods: null, period: null, batches: null, batchId: null, batch: null, people: null, peopleMonth: null, admin: null, adminSec: "settings", cycles: null, picks: {}, mode: null, listView: "store", shiftRows: null, lineView: "line", shiftFocus: "" });
    A.filter = { status: "", q: "", issues: false }; DASH.at = 0; DASH.data = null; dropBar();
  }

  // ---------------------------------------------------------------- PERIODS
  async function loadPeriods(view) {
    const r = await U().api("att_periods");
    if (!r.ok) { if (!r.relogin) view.innerHTML = `<div class="notice atn notice--err">${esc(r.error)}</div>`; return; }
    A.periods = r; if (document.body.contains(view)) renderPeriods(view);
  }
  function renderPeriods(view) {
    A.route = "periods";
    const P = A.periods;
    const store = !hrRole();
    view.innerHTML = `
      <div class="listhead"><div><h1 class="page-title">${store ? "Bảng công" : "Bảng chấm công"}</h1>
        <p class="page-sub" style="margin:0">${store ? "Bảng công của cửa hàng theo từng kỳ (01–15, 16–cuối tháng). Kiểm tra giờ, sửa dòng chưa đúng rồi xác nhận để gửi TA." :
          "Dữ liệu máy chấm công theo kỳ (01–15, 16–cuối tháng) → bấm gửi cửa hàng kiểm tra, sửa → TA kiểm tra, sửa hoặc trả lại → HRBP xác nhận → C&B xuất file."}</p></div>
        <div style="display:flex;gap:8px">${P && P.canUpload ? `<button class="btn btn--primary btn--sm" type="button" id="atUp">⬆ Tải dữ liệu chấm công</button>` : ""}
          <button class="btn btn--ghost btn--sm" type="button" id="atRe">↻ Làm mới</button></div></div>
      ${!P ? `<div class="skeleton"></div>` : !P.periods.length ? `<div class="card empty"><div class="empty__icon">⏱</div><div>${store ? "Chưa có bảng công nào cho cửa hàng." : "Chưa có dữ liệu chấm công. " + (P.canUpload ? "Bấm “Tải dữ liệu chấm công” để bắt đầu." : "Admin / TA Lead sẽ tải dữ liệu máy chấm công.")}</div></div>` :
        `<div class="atperiods">${P.periods.map(p => periodCard(p, P)).join("")}</div>`}`;
    view.querySelector("#atRe").addEventListener("click", () => { A.periods = null; renderPeriods(view); });
    const up = view.querySelector("#atUp"); if (up) up.addEventListener("click", () => openUpload());
    view.querySelectorAll("[data-period]").forEach(b => b.addEventListener("click", () => {
      const [m, h] = b.dataset.period.split("|"); A.period = { month: m, half: Number(h) }; A.batches = null; A.route = "batches"; renderBatches(view);
    }));
    view.querySelectorAll("[data-reup]").forEach(b => b.addEventListener("click", () => { const [m, h] = b.dataset.reup.split("|"); openUpload(m, Number(h)); }));
    view.querySelectorAll("[data-rebuild]").forEach(b => b.addEventListener("click", async ev => {
      const [m, h] = b.dataset.rebuild.split("|");
      U().busy(ev.currentTarget, true, "Đang tính…");
      const r = await U().api("att_rebuild", { month: m, half: Number(h) });
      U().busy(ev.currentTarget, false);
      if (r.ok) { U().toast("Đã tính lại: " + (r.message || "")); A.periods = null; renderPeriods(view); } else U().toast(r.error, true);
    }));
    if (!P) loadPeriods(view);
  }
  function periodCard(p, P) {
    const b = p.batches || {}, total = Object.values(b).reduce((a, x) => a + x, 0);
    const c = p.cycle || {};
    const key = p.month + "|" + p.half;
    return `<div class="card atperiod">
      <div class="atperiod__head"><div><div class="atperiod__title">Kỳ ${esc(p.label)}</div>
        ${c.code ? `<div class="hint">Kỳ lương ${esc(c.code)} · Cửa hàng xác nhận trước <b>${esc(dtLabel(c.storeDeadline))}</b> · Gửi C&B ${esc(dmyFull(c.cbDeadline))} · Trả lương ${esc(dmyFull(c.payDate))}</div>` : ""}</div>
        <button class="btn btn--primary btn--sm" type="button" data-period="${key}">Mở bảng công →</button></div>
      ${p.upload ? `<div class="hint">📄 ${esc(p.upload.file || "")} · ${num(p.upload.rows, 0)} dòng · ${num(p.upload.people, 0)} người${p.upload.unknown ? ` · <span style="color:var(--err)">${p.upload.unknown} MSNV lạ</span>` : ""} · tải bởi ${esc(p.upload.by || "")} lúc ${esc(tsLocal(p.upload.at))}</div>` :
        `<div class="hint">Chưa có dữ liệu máy chấm công cho kỳ này.</div>`}
      <div class="atstat">${total ? Object.keys(STATUS).filter(k => b[k]).map(k => `${badge(k)} <b>${b[k]}</b>`).join(" &nbsp; ") : `<span class="hint">Chưa có bảng công.</span>`}</div>
      ${P.canUpload ? `<div class="atperiod__foot"><button class="linkbtn" type="button" data-reup="${key}">Tải lại dữ liệu kỳ này</button> · <button class="linkbtn" type="button" data-rebuild="${key}">Tính lại (sau khi đổi máy / cài đặt)</button></div>` : ""}
    </div>`;
  }

  // ---------------------------------------------------------------- UPLOAD (machine export → rows)
  let xlsxLoading = null;
  function loadXlsx() {
    if (window.XLSX) return Promise.resolve();
    if (xlsxLoading) return xlsxLoading;
    xlsxLoading = new Promise((ok, bad) => { const s = document.createElement("script"); s.src = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js"; s.onload = ok; s.onerror = () => bad(new Error("Không tải được thư viện đọc Excel.")); document.head.appendChild(s); });
    return xlsxLoading;
  }
  // cell → "YYYY-MM-DD" / "HH:MM:SS"
  function cellDate(v) {
    if (v == null || v === "") return null;
    if (v instanceof Date && !isNaN(v)) return v.getFullYear() + "-" + U().pad(v.getMonth() + 1) + "-" + U().pad(v.getDate());
    if (typeof v === "number" && v > 20000 && v < 80000) { const d = new Date(Math.round((v - 25569) * 864e5)); return d.getUTCFullYear() + "-" + U().pad(d.getUTCMonth() + 1) + "-" + U().pad(d.getUTCDate()); }
    const s = String(v).trim();
    let m = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/.exec(s); if (m) return m[3] + "-" + U().pad(m[2]) + "-" + U().pad(m[1]);
    m = /^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/.exec(s); if (m) return m[1] + "-" + U().pad(m[2]) + "-" + U().pad(m[3]);
    return null;
  }
  function cellTime(v) {
    if (v == null || v === "") return null;
    if (v instanceof Date && !isNaN(v)) return U().pad(v.getHours()) + ":" + U().pad(v.getMinutes()) + ":" + U().pad(v.getSeconds());
    if (typeof v === "number") { const f = v % 1; if (f === 0 && v !== 0) return null; const sec = Math.round(f * 86400); return U().pad(Math.floor(sec / 3600) % 24) + ":" + U().pad(Math.floor(sec / 60) % 60) + ":" + U().pad(sec % 60); }
    const m = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i.exec(String(v));
    if (!m) return null;
    let h = Number(m[1]); if (m[4]) { const pm = m[4].toUpperCase() === "PM"; if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
    return U().pad(h) + ":" + m[2] + ":" + (m[3] || "00");
  }
  const HDR = { code: /^(mã|ma)\b|msnv|mã nv|ma nv|employee|code|enroll|user ?id|^id$|^no\.?$|ac-?no/i, date: /ngày|ngay|date/i, time: /giờ|gio|time/i, machine: /máy|may cham|machine|device|thiết bị|location|terminal/i };
  function guessColumns(rows) {
    let header = -1, map = { code: -1, date: -1, time: -1, machine: -1 };
    for (let i = 0; i < Math.min(rows.length, 15) && header < 0; i++) {
      const r = rows[i] || [], m = { code: -1, date: -1, time: -1, machine: -1 };
      r.forEach((c, j) => { const s = String(c == null ? "" : c).trim(); if (!s || s.length > 40) return;
        Object.keys(HDR).forEach(k => { if (m[k] < 0 && HDR[k].test(s) && !(k === "date" && HDR.time.test(s) && /giờ|time/i.test(s) && !/ngày|date/i.test(s))) m[k] = j; }); });
      if (m.code >= 0 && m.date >= 0) { header = i; map = m; }
    }
    const start = header + 1, sample = rows.slice(start, start + 40);
    const cols = Math.max(0, ...sample.map(r => (r || []).length));
    const score = (j, f) => sample.filter(r => f(r && r[j])).length;
    if (map.code < 0) for (let j = 0; j < cols; j++) if (score(j, v => /^\d{4,6}$/.test(String(v == null ? "" : v).trim())) > sample.length * .7) { map.code = j; break; }
    if (map.date < 0) for (let j = 0; j < cols; j++) if (j !== map.code && score(j, v => cellDate(v)) > sample.length * .7) { map.date = j; break; }
    if (map.time < 0) for (let j = 0; j < cols; j++) if (j !== map.code && j !== map.date && score(j, v => cellTime(v) && !(typeof v === "number" && v > 1)) > sample.length * .7) { map.time = j; break; }
    if (map.machine < 0) for (let j = 0; j < cols; j++) if (![map.code, map.date, map.time].includes(j) && score(j, v => /[a-z]{2,}/i.test(String(v == null ? "" : v)) && String(v).length > 4) > sample.length * .5) { map.machine = j; break; }
    return { header, map, cols };
  }
  function mapRows(rows, g) {
    const out = [];
    rows.slice(g.header + 1).forEach(r => {
      if (!r) return;
      const code = String(r[g.map.code] == null ? "" : r[g.map.code]).replace(/\D/g, "");
      const dv = r[g.map.date];
      const d = cellDate(dv);
      const t = g.map.time >= 0 ? cellTime(r[g.map.time]) : cellTime(dv);
      if (!code || !d || !t) return;
      out.push([code.padStart(6, "0"), d, t, g.map.machine >= 0 ? String(r[g.map.machine] == null ? "" : r[g.map.machine]).trim() : ""]);
    });
    return out;
  }
  function openUpload(month, half) {
    const today = U().state.meta.today, months = [];
    for (let i = 0; i < 3; i++) { const d = U().toDate(today.slice(0, 7) + "-01"); d.setMonth(d.getMonth() - i); months.push(d.getFullYear() + "-" + U().pad(d.getMonth() + 1)); }
    const defHalf = half || (Number(today.slice(8, 10)) > 15 ? 1 : 2);
    const defMonth = month || (defHalf === 2 && Number(today.slice(8, 10)) <= 15 ? months[1] : months[0]);
    const M = U().openModal(`
      <h2 class="modal__title">Tải dữ liệu máy chấm công</h2>
      <p class="hint" style="margin-top:0">File Excel / CSV xuất từ máy chấm công: mã nhân viên, ngày, giờ quẹt, tên máy. Tải lại cùng kỳ sẽ <b>thay</b> dữ liệu cũ; bảng công đã chốt không bị đổi.</p>
      <div class="row2"><label class="field"><span class="field__label">Tháng</span><select class="select" id="upM">${months.map(m => `<option value="${m}"${m === defMonth ? " selected" : ""}>Tháng ${Number(m.slice(5))}/${m.slice(0, 4)}</option>`).join("")}</select></label>
        <label class="field"><span class="field__label">Kỳ</span><select class="select" id="upH"><option value="1"${defHalf === 1 ? " selected" : ""}>01 – 15</option><option value="2"${defHalf === 2 ? " selected" : ""}>16 – cuối tháng</option></select></label></div>
      <label class="field"><span class="field__label">File</span><input class="input" type="file" id="upF" accept=".xlsx,.xls,.csv"></label>
      <div id="upP"></div>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Đóng</button><button class="btn btn--primary" type="button" id="upGo" disabled>Tải lên</button></div>`, true);
    let parsed = null, grid = null, guess = null;
    const preview = () => {
      const P = M.querySelector("#upP");
      if (!grid) { P.innerHTML = ""; return; }
      parsed = mapRows(grid, guess);
      const m = M.querySelector("#upM").value, h = Number(M.querySelector("#upH").value);
      const lo = h === 1 ? m + "-01" : m + "-16", last = new Date(Number(m.slice(0, 4)), Number(m.slice(5)), 0).getDate(), hi = h === 1 ? m + "-15" : m + "-" + last;
      const inP = parsed.filter(r => r[1] >= lo && r[1] <= hi).length, dates = parsed.map(r => r[1]).sort();
      const people = new Set(parsed.map(r => r[0])).size, machines = new Set(parsed.map(r => r[3]).filter(Boolean)).size;
      const colSel = (k, label) => `<label class="field" style="margin:0"><span class="field__label">${label}</span><select class="select" data-col="${k}"><option value="-1">(không có)</option>${Array.from({ length: guess.cols }, (_, j) => `<option value="${j}"${guess.map[k] === j ? " selected" : ""}>Cột ${String.fromCharCode(65 + j)}${guess.header >= 0 && grid[guess.header][j] != null ? " · " + esc(String(grid[guess.header][j]).slice(0, 18)) : ""}</option>`).join("")}</select></label>`;
      P.innerHTML = `
        <div class="atcols">${colSel("code", "Mã NV")}${colSel("date", "Ngày")}${colSel("time", "Giờ")}${colSel("machine", "Tên máy")}</div>
        <div class="notice atn ${parsed.length && inP ? "notice--info" : "notice--err"}" style="margin:10px 0">
          ${parsed.length ? `<b>${num(parsed.length, 0)}</b> lần quẹt hợp lệ · <b>${people}</b> người · <b>${machines}</b> máy · từ ${esc(dmyFull(dates[0]))} đến ${esc(dmyFull(dates[dates.length - 1]))}<br>
          <b>${num(inP, 0)}</b> lần quẹt trong kỳ ${esc(dmy(lo))}–${esc(dmy(hi))}${parsed.length - inP ? ` · ${num(parsed.length - inP, 0)} ngoài kỳ (chỉ giữ 1 ngày trước/sau cho ca qua đêm)` : ""}` :
          "Không đọc được dòng nào. Kiểm tra lại cột Mã NV / Ngày / Giờ."}</div>
        ${parsed.length ? `<div class="tscroll"><table class="dtable atsticky"><thead><tr><th class="l">Mã NV</th><th class="l">Ngày</th><th class="l">Giờ</th><th class="l">Máy</th></tr></thead>
          <tbody>${parsed.slice(0, 6).map(r => `<tr><td class="l mono">${esc(r[0])}</td><td class="l">${esc(dmyFull(r[1]))}</td><td class="l mono">${esc(r[2])}</td><td class="l">${esc(r[3])}</td></tr>`).join("")}</tbody></table></div>` : ""}`;
      P.querySelectorAll("[data-col]").forEach(s => s.addEventListener("change", () => { guess.map[s.dataset.col] = Number(s.value); preview(); }));
      M.querySelector("#upGo").disabled = !(parsed.length && inP);
    };
    M.querySelector("#upM").addEventListener("change", preview);
    M.querySelector("#upH").addEventListener("change", preview);
    M.querySelector("#upF").addEventListener("change", async ev => {
      const f = ev.target.files[0]; if (!f) return;
      M.querySelector("#upP").innerHTML = `<div class="hint"><span class="spinner"></span> Đang đọc file…</div>`;
      try {
        await loadXlsx();
        // CSV: read as text so "01/12/2026" stays 1 December (SheetJS would read it US-style)
        const wb = /\.csv$/i.test(f.name) ? window.XLSX.read(await f.text(), { type: "string", raw: true })
          : window.XLSX.read(await f.arrayBuffer(), { type: "array", cellDates: true });
        // the sheet with most rows
        let best = null; wb.SheetNames.forEach(n => { const g = window.XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null }); if (!best || g.length > best.length) best = g; });
        grid = best || []; guess = guessColumns(grid); preview();
      } catch (e) { M.querySelector("#upP").innerHTML = `<div class="notice atn notice--err">${esc(e.message || "Không đọc được file.")}</div>`; }
    });
    M.querySelector("#upGo").addEventListener("click", async ev => {
      const btn = ev.currentTarget, m = M.querySelector("#upM").value, h = Number(M.querySelector("#upH").value), f = M.querySelector("#upF").files[0];
      U().busy(btn, true, "Bắt đầu…");
      let r = await U().api("att_upload_begin", { payload: { month: m, half: h, file: f ? f.name : "" } });
      if (!r.ok) { U().busy(btn, false); U().toast(r.error, true); return; }
      const id = r.upload, CH = 2500;
      for (let i = 0; i < parsed.length; i += CH) {
        btn.innerHTML = `<span class="spinner"></span> Đang gửi ${Math.min(i + CH, parsed.length).toLocaleString("vi-VN")}/${parsed.length.toLocaleString("vi-VN")}…`;
        r = await U().api("att_upload_rows", { id, rows: parsed.slice(i, i + CH) });
        if (!r.ok) { U().busy(btn, false); U().toast(r.error, true); return; }
      }
      btn.innerHTML = `<span class="spinner"></span> Đang tính bảng công…`;
      r = await U().api("att_upload_finish", { id });
      U().busy(btn, false);
      if (!r.ok) { U().toast(r.error, true); return; }
      M.innerHTML = `<h2 class="modal__title">✓ Đã tải dữ liệu kỳ ${esc(h === 1 ? "01–15" : "16–cuối")}/${esc(m.slice(5))}/${esc(m.slice(0, 4))}</h2>
        <div class="notice atn notice--ok">${num(r.rows, 0)} lần quẹt · ${num(r.people, 0)} người${r.bad ? ` · ${num(r.bad, 0)} dòng bỏ qua (mã sai / ngoài kỳ)` : ""}<br>Bảng công: ${esc(r.build && r.build.message || "")} · ${r.build ? r.build.batches : 0} cửa hàng${r.build && r.build.waiting ? `<br><b>${r.build.waiting}</b> bảng công chưa gửi cửa hàng. Xem lại rồi bấm “Gửi cửa hàng kiểm tra”.` : ""}${r.build && r.build.toTa ? `<br><b>${r.build.toTa}</b> bảng công chuyển thẳng cho TA (chưa có tài khoản cửa hàng, máy chưa rõ hoặc đã quá hạn kỳ)` : ""}</div>
        ${r.unknownCodes && r.unknownCodes.length ? `<div class="notice atn notice--warn" style="margin-top:10px">${r.unknownCodes.length} MSNV không có trong danh sách part-time: <span class="mono">${esc(r.unknownCodes.slice(0, 30).join(", "))}${r.unknownCodes.length > 30 ? "…" : ""}</span></div>` : ""}
        <div class="modal__actions"><button class="btn btn--primary" type="button" id="upOpen">Mở bảng công</button></div>`;
      M.querySelector("#upOpen").addEventListener("click", () => { U().closeModal(); A.periods = null; A.period = { month: m, half: h }; A.batches = null; A.route = "batches"; rerender(); });
    });
  }

  // ---------------------------------------------------------------- BATCHES (one period)
  async function loadBatches(view) {
    const r = await U().api("att_batches", A.period);
    if (!r.ok) { if (!r.relogin) U().toast(r.error, true); return; }
    A.batches = r.batches; if (document.body.contains(view) && A.route === "batches") renderBatches(view);
  }
  function renderBatches(view) {
    A.route = "batches";
    const B = A.batches, F = A.filter, P = A.period;
    const label = (P.half === 1 ? "01–15" : "16–cuối") + "/" + P.month.slice(5) + "/" + P.month.slice(0, 4);
    const list = (B || []).filter(b => inStatus(b, F.status) && (!F.issues || b.issues > 0)
      && (!F.q || (b.label || "").toLowerCase().includes(F.q.toLowerCase())));
    const unsent = (B || []).filter(b => b.status === "draft" && b.canEdit);
    const tot = (B || []).reduce((a, b) => { a.lines += b.lines; a.issues += b.issues; a.conv += Number(b.conv); return a; }, { lines: 0, issues: 0, conv: 0 });
    view.innerHTML = `
      <div class="listhead"><div><button class="linkbtn" type="button" id="atBack">← Các kỳ</button>
        <h1 class="page-title">Bảng công kỳ ${esc(label)}</h1>
        <p class="page-sub" style="margin:0">${B ? `${B.length} bảng công · ${num(tot.lines, 0)} dòng · ${num(tot.issues, 0)} dòng cần xem · ${num(tot.conv)} giờ quy đổi` : "Đang tải…"}</p></div>
        <div class="atactions">${unsent.length ? `<button class="btn btn--primary btn--sm" type="button" id="atSendAll">Gửi cửa hàng kiểm tra (${unsent.length})</button>` : ""}<button class="btn btn--ghost btn--sm" type="button" id="atRe">↻ Làm mới</button></div></div>
      <div class="seg viewseg" role="group" aria-label="Cách xem">
        <button class="chip" type="button" data-lv="store" aria-pressed="${A.listView === "store"}">Theo cửa hàng</button>
        <button class="chip" type="button" data-lv="shift" aria-pressed="${A.listView === "shift"}">Theo ca</button></div>
      <div class="toolbar">
        <input class="input" id="atQ" style="max-width:280px" placeholder="Tìm cửa hàng…" value="${esc(F.q)}">
        <select class="select" id="atS" style="max-width:260px"><option value="">Mọi trạng thái</option>${Object.keys(STATUS).map(k => `<option value="${k}"${F.status === k ? " selected" : ""}>${esc(STATUS[k][0])}</option>`).join("")}<option value="ta"${F.status === "ta" ? " selected" : ""}>Cần TA xử lý (gồm HRBP trả lại)</option><option value="overdue"${F.status === "overdue" ? " selected" : ""}>Cửa hàng quá hạn</option></select>
        <label class="check"><input type="checkbox" id="atI"${F.issues ? " checked" : ""}> ${A.listView === "shift" ? "Chỉ ca còn thiếu" : "Chỉ bảng có dòng cần xem"}</label></div>
      ${A.listView === "shift" ? shiftTable(F) : !B ? `<div class="skeleton"></div>` : !list.length ? `<div class="card empty"><div>Không có bảng công phù hợp.</div></div>` : `
      <div class="card tscroll tablecard"><table class="dtable atsticky atbatches"><thead><tr><th class="l">Cửa hàng / đơn vị</th><th class="l">Trạng thái</th><th>Dòng</th><th>Cần xem</th><th>Liền ca chờ</th><th>Cửa hàng sửa</th><th>Giờ quy đổi</th><th class="l">Hạn cửa hàng</th></tr></thead>
        <tbody>${list.map(b => `<tr data-batch="${b.id}" class="atrow">
          <td class="l"><b>${esc(b.label)}</b><div class="hint">${b.people} người${b.canEdit ? " · bạn phụ trách" : ""}</div></td>
          <td class="l">${badge(b.status)}${b.overdue ? ` <span class="tag tag--warn">quá hạn</span>` : ""}${b.status === "with_store" && b.backAt ? ' <span class="tag">TA trả lại</span>' : ""}${b.noAnswer ? ' <span class="tag tag--warn">Cửa hàng chưa xác nhận</span>' : ""}</td>
          <td>${b.lines}</td><td>${b.issues ? `<b style="color:var(--err)">${b.issues}</b>` : "–"}</td><td>${b.b2bPending || "–"}</td><td>${b.storeAdjusted || "–"}</td>
          <td>${num(b.conv)}</td><td class="l">${b.status === "with_store" && b.dueAt ? esc(tsLocal(b.dueAt)) : "–"}</td></tr>`).join("")}</tbody></table></div>`}`;
    view.querySelector("#atBack").addEventListener("click", () => { A.route = "periods"; A.periods = null; renderPeriods(view); });
    view.querySelector("#atRe").addEventListener("click", () => { A.batches = null; A.shiftRows = null; renderBatches(view); });
    const sa = view.querySelector("#atSendAll"); if (sa) sa.addEventListener("click", () => sendStores(P, unsent, () => { A.batches = null; A.shiftRows = null; renderBatches(view); }));
    const q = view.querySelector("#atQ"); q.addEventListener("input", () => { F.q = q.value; clearTimeout(q._t); q._t = setTimeout(() => { renderBatches(view); const n = view.querySelector("#atQ"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); });
    view.querySelector("#atS").addEventListener("change", e => { F.status = e.target.value; renderBatches(view); });
    view.querySelector("#atI").addEventListener("change", e => { F.issues = e.target.checked; renderBatches(view); });
    view.querySelectorAll("[data-batch]").forEach(tr => tr.addEventListener("click", () => {
      A.batchId = Number(tr.dataset.batch); A.batch = null; A.picks = {}; A.mode = null; A.route = "batch";
      if (tr.dataset.shift) { A.lineView = "grid"; A.shiftFocus = tr.dataset.shift; } else { A.lineView = "line"; A.shiftFocus = ""; }
      renderBatch(view); }));
    view.querySelectorAll("[data-lv]").forEach(x => x.addEventListener("click", () => { A.listView = x.dataset.lv; renderBatches(view); }));
    if (!B) loadBatches(view);
    if (A.listView === "shift" && (!A.shiftRows || A.shiftRows.key !== P.month + "|" + P.half)) loadShiftRows(view);
  }
  // tell the stores their timesheet is ready (nothing is sent by the upload itself)
  function sendStores(P, list, after) {
    const issues = list.reduce((a, b) => a + b.issues, 0), one = list.length === 1;
    const M = U().openModal(`<h2 class="modal__title">Gửi ${one ? esc(list[0].label) : list.length + " bảng công cho cửa hàng"}?</h2>
      <p style="margin:0 0 10px">Cửa hàng nhận thông báo, thấy bảng công trong “Việc cần làm” và có thời hạn để kiểm tra, sửa giờ.</p>
      <p class="hint" style="margin:0">${issues} dòng cần xem (thiếu giờ, khác địa điểm…). Dữ liệu máy sai? Hãy tải lại trước khi gửi.</p>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Để sau</button><button class="btn btn--primary" type="button" id="atSendOk">Gửi cửa hàng</button></div>`);
    M.querySelector("#atSendOk").addEventListener("click", async ev => {
      U().busy(ev.currentTarget, true, "Đang gửi…"); const r = await U().api("att_send", { month: P.month, half: P.half, id: one ? list[0].id : null }); U().busy(ev.currentTarget, false);
      if (!r.ok) { U().toast(r.error, true); return; }
      U().closeModal(); U().toast(`Đã gửi ${r.sent} bảng công cho cửa hàng.${r.toTa ? ` ${r.toTa} chuyển thẳng cho TA.` : ""}`); after(); U().recount();
    });
  }
  // View 2 by shift: store × shift with outstanding shifts / hours (pt_att_shifts)
  async function loadShiftRows(view) {
    const P = A.period, key = P.month + "|" + P.half;
    const r = await U().api("att_shifts", P);
    if (!r.ok) { if (!r.relogin) U().toast(r.error, true); return; }
    A.shiftRows = { key, rows: r.rows };
    if (document.body.contains(view) && A.route === "batches" && A.listView === "shift") renderBatches(view);
  }
  function shiftTable(F) {
    const P = A.period, S = A.shiftRows && A.shiftRows.key === P.month + "|" + P.half ? A.shiftRows.rows : null;
    if (!S) return `<div class="skeleton"></div>`;
    const rows = S.filter(r => (!F.status || F.status === "overdue" ? !F.status || r.status === "with_store" : inStatus(r, F.status)) && (!F.issues || r.open > 0) && (!F.q || r.label.toLowerCase().includes(F.q.toLowerCase())));
    if (!rows.length) return `<div class="card empty"><div>Không có ca phù hợp.</div></div>`;
    const t = rows.reduce((a, r) => { a.s += r.shifts; a.d += r.done; a.o += r.open; a.p += Number(r.planned); a.c += Number(r.counted); a.m += Number(r.missing); return a; }, { s: 0, d: 0, o: 0, p: 0, c: 0, m: 0 });
    return `<p class="hint" style="margin:0 0 8px">Ca <b>đủ</b> = có giờ vào và giờ ra (máy, giờ chuẩn Liền ca / ngày đăng ký, hoặc cửa hàng / TA điều chỉnh). Giờ còn thiếu = giờ ca chuẩn − giờ đã tính, cộng theo từng ca (chưa quy đổi). Bấm một dòng để xem lưới ca × ngày.</p>
      <div class="card tscroll tablecard"><table class="dtable atsticky atbatches atshifts"><thead><tr><th class="l">Cửa hàng / đơn vị</th><th class="l">Ca</th><th class="l">Trạng thái</th>
        <th>Ca đã xếp</th><th>Ca đủ</th><th>Ca còn thiếu</th><th>Giờ ca chuẩn</th><th>Giờ đã tính</th><th>Giờ còn thiếu</th></tr></thead>
        <tbody>${rows.map(r => `<tr data-batch="${r.batch}" data-shift="${esc(r.shift)}" class="atrow">
          <td class="l c-store"><b>${esc(r.label)}</b><div class="hint">${r.people} người · ${r.days} ngày</div></td><td class="l mono c-shift">${esc(r.shift)}</td><td class="l c-st">${badge(r.status)}</td>
          <td data-l="Ca đã xếp">${r.shifts}</td><td data-l="Ca đủ">${r.done}</td><td data-l="Ca còn thiếu">${r.open ? `<b style="color:var(--err)">${r.open}</b>${r.noScan ? `<div class="hint">${r.noScan} không quẹt</div>` : ""}` : "–"}</td>
          <td data-l="Giờ ca chuẩn">${num(r.planned)}</td><td data-l="Giờ đã tính">${num(r.counted)}</td><td data-l="Giờ còn thiếu">${Number(r.missing) > 0 ? `<b style="color:var(--err)">${num(r.missing)}</b>` : "–"}</td></tr>`).join("")}</tbody>
        <tfoot><tr><td class="l c-store"><b>Tổng</b></td><td class="c-shift"></td><td class="c-st"></td><td data-l="Ca đã xếp"><b>${t.s}</b></td><td data-l="Ca đủ"><b>${t.d}</b></td><td data-l="Ca còn thiếu"><b>${t.o}</b></td><td data-l="Giờ ca chuẩn"><b>${num(t.p)}</b></td><td data-l="Giờ đã tính"><b>${num(t.c)}</b></td><td data-l="Giờ còn thiếu"><b>${num(t.m)}</b></td></tr></tfoot></table></div>`;
  }

  // ---------------------------------------------------------------- BATCH (View 2: one store × period)
  async function loadBatch(view) {
    const r = await U().api("att_batch", { id: A.batchId });
    if (!r.ok) { if (!r.relogin) { U().toast(r.error, true); A.route = "periods"; renderPeriods(view); } return; }
    A.batch = r; if (!A.period) A.period = { month: r.batch.month, half: r.batch.half };
    if (document.body.contains(view) && A.route === "batch") renderBatch(view);
  }
  const ver = l => A.version === "a" ? l.a : l.w;
  function inOutCell(l, side) {
    const scan = side === "in" ? l.scanIn : l.scanOut, adj = side === "in" ? l.adjIn : l.adjOut, src = side === "in" ? l.inSrc : l.outSrc;
    const nextDay = t => t && l.date && t.slice(0, 10) !== l.date ? `<sup title="${esc(dmy(t.slice(0, 10)))}">+1</sup>` : "";
    if (adj) return `<span class="atadj" title="${l.adjRole === "store" ? "Cửa hàng" : "TA"} điều chỉnh: ${esc(l.adjReason || "")}">✎ ${esc(hm(adj))}${nextDay(adj)}</span>${scan ? ` <s class="hint">${esc(hm(scan))}</s>` : ""}`;
    if (!scan) return `<span class="atmiss">—</span>`;
    const tag = src === "b2b" ? ` <span class="tag atag--info" title="Liền ca: giờ chuẩn">LC</span>` : src === "reg" ? ` <span class="tag atag--info" title="Ngày đăng ký vân tay: tính từ giờ vào ca">ĐK</span>` : "";
    return `<span class="mono">${esc(hm(scan))}</span>${nextDay(scan)}${tag}`;
  }
  function hoursCell(v) {
    const parts = [["rd", "N"], ["rn", "Đ"], ["hd", "LN"], ["hn", "LĐ"]].filter(([k]) => Number(v[k]) > 0).map(([k, t]) => `${t} ${num(v[k], 2)}`);
    return parts.length ? `<span class="hint">${parts.join(" · ")}</span>` : `<span class="hint">0</span>`;
  }
  function renderBatch(view) {
    A.route = "batch";
    const R = A.batch;
    if (!R) { view.innerHTML = `<button class="linkbtn" type="button" id="atBack">← Quay lại</button><div class="skeleton" style="margin-top:10px"></div>`;
      view.querySelector("#atBack").addEventListener("click", () => { A.route = A.period ? "batches" : "periods"; rerender(); }); loadBatch(view); return; }
    const b = R.batch, C = R.can, mode = A.mode;   // mode: null | "return" (TA) | "decide" (HRBP); the store works line by line without a mode
    const lines = R.lines.filter(l => !A.filter.issuesOnly || isIssue(l))
      .slice().sort((x, y) => (x.date + (x.stdStart || x.scanIn || "") + x.name).localeCompare(y.date + (y.stdStart || y.scanIn || "") + y.name));
    const tot = R.lines.reduce((a, l) => { a.conv += Number(ver(l).conv); a.pay += l.pay ? Number(A.version === "a" ? l.pay.a : l.pay.w) : 0; return a; }, { conv: 0, pay: 0 });
    const deadline = b.deadline ? tsLocal(b.deadline) : "";
    const store = !hrRole();
    const info = b.status === "draft" ? `Chưa gửi cửa hàng: cửa hàng chưa thấy bảng công này. ${C.send ? "Xem lại dữ liệu rồi bấm <b>Gửi cửa hàng kiểm tra</b>." : "TA sẽ gửi cửa hàng kiểm tra."}` :
      b.status === "with_store" ? `${store ? "Kiểm tra từng dòng, sửa giờ chưa đúng rồi xác nhận" : "Cửa hàng xác nhận"} trước <b>${esc(tsLocal(b.dueAt))}</b>${b.overdue ? ` <span class="tag tag--warn">đã quá hạn${store ? "" : ", TA có thể tiếp tục"}</span>` : ""} · hạn cuối kỳ <b>${esc(deadline)}</b>` :
      b.status === "returned" ? `HRBP trả lại ${b.rejected} dòng. TA sửa rồi gửi lại, hoặc trả lại cửa hàng.` :
      b.status === "submitted" ? `TA đã gửi HRBP${b.submittedBy ? " (" + esc(b.submittedBy) + ", " + esc(tsLocal(b.submittedAt)) + ")" : ""}. HRBP kiểm tra lần cuối.` :
      b.status === "confirmed" ? `HRBP đã chốt${b.decidedBy ? " (" + esc(b.decidedBy) + ", " + esc(tsLocal(b.decidedAt)) + ")" : ""}. C&B xuất file từ Bảng lương.${C.late ? ` Cửa hàng còn được cập nhật lại mỗi dòng <b>1 lần</b> đến ${esc(deadline)}.` : ""}` :
      `${b.noAnswer ? "Cửa hàng chưa xác nhận đúng hạn." : b.storeAt ? `Cửa hàng đã xác nhận${b.storeBy ? " (" + esc(b.storeBy) + ", " + esc(tsLocal(b.storeAt)) + ")" : ""}${b.storeAdjusted ? ` · sửa <b>${b.storeAdjusted}</b> dòng` : ""}.` : "Chưa có xác nhận của cửa hàng."}${R.noStore && hrRole() ? " Chưa có tài khoản cửa hàng để xác nhận bảng công này." : ""} ${store ? "TA đang kiểm tra." : "TA kiểm tra, sửa rồi gửi HRBP, hoặc trả lại cửa hàng."}`;
    const actions = [];
    if (C.send) actions.push(`<button class="btn btn--primary btn--sm" type="button" id="atSend">Gửi cửa hàng kiểm tra →</button>`);
    if (C.sendBack) actions.push(`<button class="btn btn--ghost btn--sm" type="button" id="atBackGo">↩ Trả lại cửa hàng</button>`);
    if (C.submit) actions.push(`<button class="btn btn--primary btn--sm" type="button" id="atSubmit">Gửi HRBP →</button>`);
    if (C.take) actions.push(`<button class="btn btn--primary btn--sm" type="button" id="atTake">Tiếp tục thay cửa hàng →</button>`);
    if (C.decide && mode !== "decide") actions.push(`<button class="btn btn--primary btn--sm" type="button" id="atDecideGo">Xem & duyệt</button>`);
    if (C.reopen && !mode) actions.push(`<button class="btn btn--ghost btn--sm" type="button" id="atReopen">Mở lại</button>`);
    const showPay = R.pay;
    view.innerHTML = `
      <div class="listhead"><div><button class="linkbtn" type="button" id="atBack">← ${A.period ? "Kỳ " + esc(b.period) : "Chấm công"}</button>
        <h1 class="page-title">${esc(b.label)} ${badge(b.status)}</h1>
        <p class="page-sub" style="margin:0">Kỳ ${esc(b.period)} · ${b.people} người · ${R.lines.length} dòng · ${store ? R.lines.filter(isIssue).length : b.issues} cần xem · <b>${num(tot.conv)}</b> giờ quy đổi${showPay ? ` · <b>${vnd(tot.pay)}</b>` : ""}</p></div>
        ${mode ? "" : `<div class="atactions">${actions.join("")}</div>`}</div>
      ${flowCard(b, info)}
      ${mode === "decide" ? `<div id="atPrev" class="card atcheck"><span class="spinner"></span> Đang tính phần chi thêm so với dữ liệu máy…</div>` : ""}
      <div class="toolbar">
        ${mode ? "" : `<div class="seg" role="group" aria-label="Cách xem">
          <button class="chip" type="button" data-lnv="line" aria-pressed="${A.lineView !== "grid"}">Theo dòng</button>
          <button class="chip" type="button" data-lnv="grid" aria-pressed="${A.lineView === "grid"}">Theo ca × ngày</button></div>`}
        <div class="seg" role="group" aria-label="Phiên bản giờ">
          <button class="chip" type="button" data-ver="w" aria-pressed="${A.version === "w"}">Trong ca (chính thức)</button>
          <button class="chip" type="button" data-ver="a" aria-pressed="${A.version === "a"}">Thực tế</button></div>
        <label class="check"><input type="checkbox" id="atOnly"${A.filter.issuesOnly ? " checked" : ""}> Chỉ dòng cần xem</label>
        <span class="hint attool__legend">N = ngày · Đ = đêm (22–06) · LN/LĐ = ngày lễ · làm tròn 0,5 mỗi ca</span></div>
      ${A.lineView === "grid" && !mode ? shiftGrid(R) : `<div class="card tscroll tablecard"><table class="dtable atsticky atlines${mode || C.verify ? " is-mode" : ""}"><thead><tr>
        <th class="l">Ngày</th><th class="l">Nhân viên</th><th class="l">Ca</th><th class="l">Vào</th><th class="l">Ra</th><th class="l">Giờ</th><th>Quy đổi</th>${showPay ? "<th>Tạm tính</th>" : ""}
        <th class="l">Ghi chú</th><th class="l">Cửa hàng</th><th class="l">HRBP</th><th class="l">${mode === "return" ? "Cửa hàng xem lại?" : mode === "decide" ? "HRBP quyết định" : ""}</th></tr></thead>
        <tbody>${lines.map(l => lineRow(l, C, mode, showPay)).join("") || `<tr><td class="l hint" colspan="12">Không có dòng.</td></tr>`}</tbody></table></div>`}`;
    // events
    view.querySelector("#atBack").addEventListener("click", () => { A.batch = null; A.mode = null; A.picks = {}; dropBar(); A.route = A.period ? "batches" : "periods"; if (A.period) A.batches = null; rerender(); });
    view.querySelectorAll("[data-ver]").forEach(x => x.addEventListener("click", () => { A.version = x.dataset.ver; try { localStorage.setItem(((window.PTR_CONFIG || {}).STORAGE_PREFIX || "") + "ptr.att.version", A.version); } catch (e) { /* ignore */ } renderBatch(view); }));
    view.querySelector("#atOnly").addEventListener("change", e => { A.filter.issuesOnly = e.target.checked; renderBatch(view); });
    view.querySelectorAll("[data-lnv]").forEach(x => x.addEventListener("click", () => { A.lineView = x.dataset.lnv; A.shiftFocus = ""; renderBatch(view); }));
    view.querySelectorAll("[data-gl]").forEach(x => x.addEventListener("click", () => {
      const l = R.lines.find(y => String(y.id) === x.dataset.gl); if (!l) return;
      if (C.edit && l.kind !== "registration") editLine(l, view); else lineInfo(l);
    }));
    const foc = view.querySelector(".atgrid tr.is-focus"); if (foc) foc.scrollIntoView({ block: "nearest" });
    const findLine = id => R.lines.find(l => String(l.id) === String(id));
    const tbl = view.querySelector(".atlines");
    if (tbl) tbl.addEventListener("click", ev => {
      const x = ev.target.closest("button"); if (!x || !tbl.contains(x)) return;
      const d = x.dataset;
      if (d.edit) editLine(findLine(d.edit), view);
      else if (d.hist) lineInfo(findLine(d.hist));
      else if (d.late) lateLine(findLine(d.late), view);
      else if (d.ok) { delete A.picks[d.ok]; refreshLine(view, R, findLine(d.ok)); }
      else if (d.no || d.reason) { const id = d.no || d.reason; pickReason(view, R, findLine(id)); }
    });
    const on = (id, f) => { const el = view.querySelector(id) || document.querySelector("#atbar " + id); if (el) el.addEventListener("click", f); };
    on("#atSend", () => sendStores({ month: b.month, half: b.half }, [b], () => { A.batch = null; renderBatch(view); }));
    on("#atSubmit", async ev => {
      U().busy(ev.currentTarget, true, "Đang gửi…"); const r = await U().api("att_submit", { id: b.id }); U().busy(ev.currentTarget, false); done(r, "Đã gửi HRBP.", view); });
    on("#atTake", async ev => {
      if (!confirm("Cửa hàng chưa xác nhận đúng hạn. Tiếp tục thay cửa hàng? Các dòng chưa xác nhận sẽ có đánh dấu “Cửa hàng chưa xác nhận”.")) return;
      U().busy(ev.currentTarget, true); const r = await U().api("att_take", { id: b.id }); U().busy(ev.currentTarget, false); done(r, "Đã chuyển sang bước TA kiểm tra.", view); });
    on("#atBackGo", () => { A.mode = "return"; A.picks = {}; renderBatch(view); });
    on("#atDecideGo", () => { A.mode = "decide"; A.picks = {}; renderBatch(view); });
    on("#atReopen", () => reasonSheet({ title: "Mở lại bảng công", sub: "Bảng công quay về bước TA kiểm tra. Mọi người sẽ thấy lý do này.",
      chips: ["Cửa hàng cập nhật lại", "Sai dữ liệu máy chấm công", "TA cần điều chỉnh thêm"], okLabel: "Mở lại", danger: true }, async (reason, btn) => {
      U().busy(btn, true); const r = await U().api("att_reopen", { id: b.id, reason }); U().busy(btn, false); if (r.ok) U().closeModal(); done(r, "Đã mở lại.", view); }));
    if (mode) modeBar(view, R); else if (C.verify) storeBar(view, R); else dropBar();
    if (mode === "decide") decidePanel(view, R);
  }
  // where the timesheet is in its flow: cửa hàng → TA → HRBP → đã chốt
  const STEPS = [["Cửa hàng"], ["TA kiểm tra"], ["HRBP xác nhận"], ["Đã chốt"]];
  const STEP_AT = { draft: 0, with_store: 0, store_done: 1, returned: 1, submitted: 2, confirmed: 3 };
  function flowCard(b, info) {
    const at = STEP_AT[b.status] == null ? 0 : STEP_AT[b.status];
    return `<div class="card atflow">
      <ol class="atsteps">${STEPS.map(([t], i) => `<li class="${i < at || b.status === "confirmed" ? "is-done" : i === at ? "is-now" : ""}${i === at && (b.status === "returned" || b.status === "with_store" && b.backAt) ? " is-back" : ""}"><span class="atsteps__dot">${i < at || b.status === "confirmed" ? "✓" : i + 1}</span><span class="atsteps__t">${esc(t)}</span></li>`).join("")}</ol>
      <div class="atflow__info">${info}${b.status === "with_store" && b.backAt ? `<div class="atflow__note"><b>TA trả lại</b>${b.backBy ? " (" + esc(b.backBy) + ")" : ""}${b.backReason ? ": " + esc(b.backReason) : ": xem các dòng có ghi chú TA"}</div>` : ""}${b.reopenReason ? `<div class="atflow__note">Đã mở lại: ${esc(b.reopenReason)}</div>` : ""}</div></div>`;
  }
  // bottom action bar while the store / HRBP goes through the lines
  function dropBar() { const x = document.getElementById("atbar"); if (x) x.remove(); }
  function modeBar(view, R) {
    dropBar();
    const n = R.lines.length, picked = Object.keys(A.picks).length, back = A.mode === "return";
    const el = document.createElement("div"); el.id = "atbar"; el.className = "sumbar atbar";
    el.innerHTML = `<div class="sumbar__in atbar__in"><div class="sumbar__txt">
        <b>${back ? `<span class="${picked ? "atbar__no" : ""}">${picked}</span> dòng cửa hàng cần xem lại` : `${n - picked} duyệt · <span class="${picked ? "atbar__no" : ""}">${picked} trả TA</span>`}</b>
        <span class="atbar__hint">${back ? "Bấm <strong>↩ Xem lại</strong> ở dòng cần hỏi và ghi lý do, hoặc trả cả bảng với một lý do chung." : "Dòng chưa đúng: bấm <strong>✕ Trả lại</strong>. Dòng đó về số liệu máy và quay lại TA."}</span></div>
      <div class="atbar__btns"><button class="btn btn--ghost" type="button" id="atCancelMode">Huỷ</button>
        ${back ? `<button class="btn btn--primary" type="button" id="rtGo">${picked ? `Trả lại ${picked} dòng` : "Trả lại cả bảng…"}</button>`
          : picked ? `<button class="btn btn--err" type="button" id="dcRej" disabled>Duyệt, trả TA ${picked} dòng</button>` : `<button class="btn btn--primary" type="button" id="dcAll" disabled>Duyệt tất cả</button>`}</div></div>`;
    document.body.appendChild(el);
    const b = R.batch;
    el.querySelector("#atCancelMode").addEventListener("click", () => { A.mode = null; A.picks = {}; dropBar(); renderBatch(view); });
    const rt = el.querySelector("#rtGo"); if (rt) rt.addEventListener("click", ev => {
      const lines = Object.keys(A.picks).map(k => ({ line: Number(k), note: A.picks[k] }));
      const send = async (reason, btn) => { U().busy(btn, true, "Đang gửi…"); const r = await U().api("att_return", { id: b.id, reason, lines }); U().busy(btn, false);
        if (r.ok) { U().closeModal(); A.mode = null; A.picks = {}; dropBar(); } done(r, "Đã trả lại cửa hàng.", view); };
      if (lines.length) { send("", ev.currentTarget); return; }
      reasonSheet({ title: "Trả lại cả bảng công", sub: "Cửa hàng nhận thông báo và có thêm thời gian để sửa.", okLabel: "Trả lại cửa hàng",
        chips: ["Còn dòng thiếu giờ vào / ra", "Lý do sửa giờ chưa rõ", "Kiểm tra lại toàn bộ giờ công"] }, send);
    });
    const go = async (payload, btn) => {
      U().busy(btn, true); const x = await U().api("att_decide", { id: b.id, payload }); U().busy(btn, false);
      if (x.ok) { A.mode = null; A.picks = {}; dropBar(); } done(x, x.ok && x.status === "returned" ? `Đã trả TA ${x.rejected} dòng.` : "Đã xác nhận bảng công.", view);
    };
    const all = el.querySelector("#dcAll"); if (all) all.addEventListener("click", ev => go({ acceptAll: true }, ev.currentTarget));
    const rej = el.querySelector("#dcRej"); if (rej) rej.addEventListener("click", ev => go({ rejects: Object.keys(A.picks).map(k => ({ line: Number(k), note: A.picks[k] })) }, ev.currentTarget));
    if (A.mode === "decide" && A.previewReady) el.querySelectorAll("#dcAll, #dcRej").forEach(x => { x.disabled = false; });
  }
  // the store's bar: what will be sent to TA
  function storeBar(view, R) {
    dropBar();
    const L = R.lines, fx = L.filter(l => l.adjRole === "store").length;
    const miss = L.filter(noTime);
    const el = document.createElement("div"); el.id = "atbar"; el.className = "sumbar atbar";
    el.innerHTML = `<div class="sumbar__in atbar__in"><div class="sumbar__txt"><b>${L.length} dòng · ${fx} đã sửa</b>
        <span class="atbar__hint">${miss.length ? `<span class="atbar__no">${miss.length} dòng còn thiếu giờ vào / ra</span>` : "Dòng không sửa được xem là đúng."}</span></div>
      <div class="atbar__btns"><button class="btn btn--primary" type="button" id="atVerify">Xác nhận & gửi TA</button></div></div>`;
    document.body.appendChild(el);
    el.querySelector("#atVerify").addEventListener("click", () => {
      const M = U().openModal(`<h2 class="modal__title">Xác nhận bảng công kỳ ${esc(R.batch.period)}?</h2>
        <p style="margin:0 0 10px"><b>${L.length - fx}</b> dòng đúng · <b>${fx}</b> dòng đã sửa</p>
        ${miss.length ? `<div class="notice atn notice--warn" style="display:block;margin-bottom:10px"><b>${miss.length} dòng thiếu giờ vào / ra sẽ được tính 0 giờ:</b><br>${miss.slice(0, 6).map(l => `${esc(dmy(l.date))} · ${esc(l.name)}`).join("<br>")}${miss.length > 6 ? `<br>… và ${miss.length - 6} dòng khác` : ""}</div>` : ""}
        <p class="hint" style="margin:0">Sau khi gửi, cửa hàng không sửa được nữa trừ khi TA trả lại.</p>
        <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Xem lại</button><button class="btn btn--primary" type="button" id="atVerifyOk">Xác nhận & gửi TA</button></div>`);
      M.querySelector("#atVerifyOk").addEventListener("click", async ev => {
        U().busy(ev.currentTarget, true, "Đang gửi…"); const r = await U().api("att_verify", { id: R.batch.id }); U().busy(ev.currentTarget, false);
        if (r.ok) { U().closeModal(); dropBar(); } done(r, "Đã xác nhận bảng công, TA sẽ kiểm tra.", view); });
    });
  }
  // redraw one line (keeps the table's scroll position) and the bar
  function refreshLine(view, R, l) {
    if (!l) return;
    const tr = view.querySelector(`.atlines tr[data-line="${l.id}"]`);
    if (tr) tr.outerHTML = lineRow(l, R.can, A.mode, R.pay);
    modeBar(view, R);
  }
  const QUICK = {
    "return": ["Lý do sửa giờ chưa rõ", "Giờ sửa không khớp dữ liệu máy", "Thiếu giờ vào / ra", "Xác nhận nhân viên có đi làm"],
    decide: ["Thiếu bằng chứng cho điều chỉnh", "Giờ điều chỉnh chưa hợp lý", "OT chưa được duyệt", "Cần cửa hàng xác nhận lại", "Trùng ca / trùng người"] };
  function pickReason(view, R, l) {
    if (!l) return;
    const back = A.mode === "return", had = A.picks[l.id] != null;
    reasonSheet({ title: back ? "Nhờ cửa hàng xem lại dòng" : "Trả lại dòng cho TA", line: l, chips: QUICK[A.mode] || [], value: A.picks[l.id] || "",
      sub: back ? "Cửa hàng thấy ghi chú này ở dòng công và sửa lại." : "Dòng này về số liệu máy (giờ chưa xác nhận = 0) và quay lại TA xem lại.",
      okLabel: back ? "Đánh dấu dòng này" : "Trả lại dòng này", danger: !back, clearLabel: had ? "Bỏ đánh dấu" : "" },
      (reason) => { A.picks[l.id] = reason; U().closeModal(); refreshLine(view, R, l); },
      () => { delete A.picks[l.id]; U().closeModal(); refreshLine(view, R, l); });
  }
  // one sheet for every "why?": what it is about, quick reasons, free text
  function reasonSheet(o, onOk, onClear) {
    const l = o.line, v = l ? ver(l) : null;
    const M = U().openModal(`<h2 class="modal__title">${esc(o.title)}</h2>
      ${l ? `<div class="atrs__line"><div><b>${esc(l.name)}</b> <span class="hint mono">${esc(l.msnv)}</span></div>
        <div class="hint">${esc(U().DOW[U().toDate(l.date).getDay()])} ${esc(dmyFull(l.date))} · Ca ${l.stdStart ? esc(hm(l.stdStart) + "–" + hm(l.stdEnd)) : "—"} · Vào ${esc(hm(l.adjIn || l.scanIn) || "—")} · Ra ${esc(hm(l.adjOut || l.scanOut) || "—")} · ${num(v.conv)} giờ</div>
        ${(l.flags || []).length ? `<div style="margin-top:6px">${flagTags(l.flags)}</div>` : ""}</div>` : ""}
      <p class="hint" style="margin:10px 0">${esc(o.sub || "")}</p>
      ${o.chips && o.chips.length ? `<div class="atrs__chips" role="group" aria-label="Lý do thường gặp">${o.chips.map(c => `<button class="chip" type="button" data-q="${esc(c)}">${esc(c)}</button>`).join("")}</div>` : ""}
      <label class="field" style="margin-top:12px"><span class="field__label">Lý do</span>
        <textarea class="textarea" id="rmT" rows="3" placeholder="Chọn lý do ở trên hoặc tự ghi…">${esc(o.value || "")}</textarea></label>
      <div class="modal__actions">${o.clearLabel ? `<button class="btn btn--ghost atrs__clear" type="button" id="rmClear">${esc(o.clearLabel)}</button>` : ""}
        <button class="btn btn--ghost" type="button" data-close>Huỷ</button>
        <button class="btn ${o.danger ? "btn--err" : "btn--primary"}" type="button" id="rmOk">${esc(o.okLabel)}</button></div>`);
    const ta = M.querySelector("#rmT");
    const sync = () => M.querySelectorAll("[data-q]").forEach(c => c.setAttribute("aria-pressed", ta.value.split(/\s*;\s*/).includes(c.dataset.q)));
    M.querySelectorAll("[data-q]").forEach(c => c.addEventListener("click", () => {
      const parts = ta.value.split(/\s*;\s*/).map(x => x.trim()).filter(Boolean), i = parts.indexOf(c.dataset.q);
      if (i >= 0) parts.splice(i, 1); else parts.push(c.dataset.q);
      ta.value = parts.join("; "); sync(); ta.focus();
    }));
    ta.addEventListener("input", sync); sync();
    setTimeout(() => { if (!matchMedia("(max-width: 720px)").matches) ta.focus(); }, 30);
    M.querySelector("#rmOk").addEventListener("click", ev => { const t = ta.value.trim(); if (!t) { U().toast("Vui lòng chọn hoặc ghi lý do.", true); ta.focus(); return; } onOk(t, ev.currentTarget); });
    const cl = M.querySelector("#rmClear"); if (cl && onClear) cl.addEventListener("click", onClear);
  }
  // shift × day grid for one store timesheet: each person is a chip coloured by state
  function lineState(l) {
    const hasIn = l.adjIn || l.scanIn, hasOut = l.adjOut || l.scanOut;
    if (!hasIn || !hasOut) return "err";
    if (l.b2b === "pending" || l.store.status === "disputed" || l.hrbp.status === "rejected" || (l.flags || []).some(f => ["wrong_location", "over_end"].includes(f))) return "warn";
    return "ok";
  }
  function shiftGrid(R) {
    const b = R.batch, m = b.month, last = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate();
    const days = []; for (let d = b.half === 1 ? 1 : 16; d <= (b.half === 1 ? 15 : last); d++) days.push(m + "-" + U().pad(d));
    const shiftOf = l => hm(l.stdStart) + "–" + hm(l.stdEnd);
    const sl = R.lines.filter(l => l.kind === "shift" && l.stdStart && (!A.filter.issuesOnly || isIssue(l)));
    const shifts = [...new Set(sl.map(shiftOf))].sort();
    const other = R.lines.filter(l => l.kind !== "shift" || !l.stdStart).length;
    const given = n => { const w = String(n || "").trim().split(/\s+/); return w.length > 1 ? w[w.length - 1] : w[0] || "?"; };
    const chip = l => { const st = lineState(l), v = ver(l);
      const tip = `${l.name} · ${l.msnv}\nVào ${hm(l.adjIn || l.scanIn) || "—"} · Ra ${hm(l.adjOut || l.scanOut) || "—"} · ${num(v.conv)} giờ quy đổi${(l.flags || []).length ? "\n" + l.flags.map(f => (FLAG[f] || [f])[0]).join(", ") : ""}`;
      return `<button type="button" class="atchip atchip--${st}" data-gl="${l.id}" title="${esc(tip)}">${esc(given(l.name))}${l.adjIn || l.adjOut ? " ✎" : ""}</button>`; };
    const rows = shifts.map(sh => {
      const ls = sl.filter(l => shiftOf(l) === sh);
      const open = ls.filter(l => lineState(l) === "err").length;
      const planned = ls.reduce((a, l) => a + (U().toDate(l.date) ? (new Date(l.stdEnd.replace(" ", "T")) - new Date(l.stdStart.replace(" ", "T"))) / 36e5 : 0), 0);
      const counted = ls.reduce((a, l) => a + Number(l.w.rd) + Number(l.w.rn) + Number(l.w.hd) + Number(l.w.hn), 0);
      return `<tr class="${A.shiftFocus === sh ? "is-focus" : ""}"><th class="l atgrid__shift"><span class="mono">${esc(sh)}</span>
          <div class="hint">${ls.length} ca · ${open ? `<b style="color:var(--err)">${open} thiếu</b>` : "đủ"}<br>${num(counted)}/${num(planned)} giờ</div></th>
        ${days.map(d => { const c = ls.filter(l => l.date === d); return `<td class="l${c.length ? "" : " is-empty"}">${c.map(chip).join("")}</td>`; }).join("")}</tr>`;
    }).join("");
    return `<p class="hint" style="margin:0 0 8px"><span class="atchip atchip--ok">đủ</span> có giờ vào + ra · <span class="atchip atchip--warn">cần xem</span> Liền ca chờ, khác địa điểm, ra sau giờ ca, bị phản hồi · <span class="atchip atchip--err">thiếu</span> chưa có giờ vào hoặc ra. Bấm tên để ${R.can.edit ? "điều chỉnh" : "xem chi tiết"}.${other ? ` ${other} dòng quẹt ngoài ca / ngày đăng ký xem ở “Theo dòng”.` : ""}</p>
      ${shifts.length ? `<div class="card tscroll tablecard"><table class="dtable atsticky atgrid"><thead><tr><th class="l">Ca</th>${days.map(d => `<th class="l">${esc(U().DOW[U().toDate(d).getDay()])}<br>${esc(dmy(d))}</th>`).join("")}</tr></thead>
        <tbody>${rows}</tbody></table></div>` : `<div class="card empty"><div>Không có ca nào.</div></div>`}`;
  }
  // every change of a line: machine figures → store → TA → HRBP
  function history(l) {
    const H = l.log || []; if (!H.length) return "";
    const who = { store: "Cửa hàng", ta: "TA", hrbp: "HRBP" }, t = x => x ? esc(dtLabel(x)) : "theo máy";
    return `<div class="athist"><b>Lịch sử chỉnh sửa</b><ol>${H.map(h => `<li><span class="tag">${who[h.role] || ""}</span> ${h.act === "set" ? `Vào <b>${t(h.in)}</b> · Ra <b>${t(h.out)}</b>${h.ot ? " · tính ngoài ca" : ""}` : h.act === "clear" ? "Bỏ điều chỉnh" : "Từ chối, về số liệu máy"}${h.why ? ` · ${esc(h.why)}` : ""}
      <div class="hint">${esc(h.by || "")} · ${esc(tsLocal(h.at))}</div></li>`).join("")}</ol></div>`;
  }
  function lineInfo(l) {
    if (!l) return;
    const v = ver(l);
    U().openModal(`<h2 class="modal__title">${esc(l.name)} · ${esc(dmyFull(l.date))}</h2>
      <p class="hint" style="margin-top:0">MSNV ${esc(l.msnv)} · Ca ${l.stdStart ? esc(hm(l.stdStart) + "–" + hm(l.stdEnd)) : "(không có ca)"}</p>
      <div class="notice atn notice--info" style="margin-bottom:10px">Vào: <b>${esc(dtLabel(l.adjIn || l.scanIn) || "—")}</b> · Ra: <b>${esc(dtLabel(l.adjOut || l.scanOut) || "—")}</b> · ${num(v.conv)} giờ quy đổi</div>
      <div>${flagTags(l.flags)}</div>${history(l) || (l.adjReason ? `<p class="hint">✎ ${esc(l.adjReason)}</p>` : "")}
      <div class="modal__actions"><button class="btn btn--primary" type="button" data-close>Đóng</button></div>`);
  }
  function lineRow(l, C, mode, showPay) {
    const v = ver(l), pk = A.picks[l.id] != null;
    const std = l.stdStart ? `${hm(l.stdStart)}–${hm(l.stdEnd)}` : `<span class="hint">không có ca</span>`;
    const notes = [flagTags(l.flags), l.outside.length ? `<span class="hint">ngoài ca: ${l.outside.map(hm).join(", ")}</span>` : "", l.extra.length ? `<span class="hint">thừa: ${l.extra.map(hm).join(", ")}</span>` : "",
      l.b2b ? `<span class="tag atag--${l.b2b === "pending" ? "warn" : "info"}">Liền ca: ${l.b2b === "pending" ? "chờ TA xác nhận" : l.b2b === "confirmed" ? "đã xác nhận" : "đã tách"}</span>` : "",
      l.override ? `<span class="tag atag--warn">Tính ngoài ca</span>` : "", l.adjReason ? `<span class="hint" title="${esc(l.adjBy || "")}">✎ ${l.adjRole === "store" ? "CH" : "TA"}: ${esc(l.adjReason)}</span>` : "",
      l.taNote ? `<span class="atask"><b>TA hỏi:</b> ${esc(l.taNote)}</span>` : "", (l.log || []).length > 1 ? `<button class="linkbtn" type="button" data-hist="${l.id}">Lịch sử (${l.log.length})</button>` : "",
      l.store.note ? `<span class="hint">CH: ${esc(l.store.note)}</span>` : "", l.hrbp.note ? `<span class="hint">HRBP: ${esc(l.hrbp.note)}</span>` : ""].filter(Boolean).join(" ");
    let act = "";
    if (C.verify) act = l.kind === "registration" ? "" : `<div class="atst"><button class="btn btn--ghost btn--sm" type="button" data-edit="${l.id}">${fixed(l) ? "✎ Sửa lại" : "✎ Sửa giờ"}</button></div>`;
    else if (C.edit && !mode && l.kind !== "registration") act = `<button class="linkbtn" type="button" data-edit="${l.id}">${l.b2b === "pending" ? "Liền ca…" : "Sửa"}</button>`;
    if (mode) {
      const v1 = mode === "return";
      act = `<div class="atdec" role="group" aria-label="${v1 ? "Cửa hàng xem lại" : "HRBP quyết định"}">
        <button class="atdec__b atdec__b--ok" type="button" data-ok="${l.id}" aria-pressed="${!pk}">✓ ${v1 ? "Được" : "Duyệt"}</button>
        <button class="atdec__b atdec__b--no" type="button" data-no="${l.id}" aria-pressed="${pk}">${v1 ? "↩ Xem lại" : "✕ Trả lại"}</button></div>` +
        (pk ? `<button class="atreason" type="button" data-reason="${l.id}" title="Sửa lý do"><span>${esc(A.picks[l.id])}</span> ✎</button>` : "");
    }
    else if (C.late && !l.store.lateUsed && l.hrbp.status !== "pending") act = `<button class="linkbtn" type="button" data-late="${l.id}">Cập nhật lại</button>`;
    return `<tr data-line="${l.id}" class="${isIssue(l) ? "is-issue" : ""}${pk ? " is-picked" : ""}">
      <td class="l c-date">${esc(U().DOW[U().toDate(l.date).getDay()])} ${esc(dmy(l.date))}</td>
      <td class="l c-name"><b>${esc(l.name)}</b><div class="hint mono">${esc(l.msnv)}</div></td>
      <td class="l" data-l="Ca">${std}${l.place && A.batch && l.place !== A.batch.batch.label ? `<div class="hint">${esc(l.place)}</div>` : ""}</td>
      <td class="l" data-l="Vào">${inOutCell(l, "in")}</td><td class="l" data-l="Ra">${inOutCell(l, "out")}</td>
      <td class="l" data-l="Giờ">${hoursCell(v)}</td><td data-l="Quy đổi"><b>${num(v.conv)}</b>${A.version === "w" && Number(l.a.conv) !== Number(l.w.conv) ? `<div class="hint">thực tế ${num(l.a.conv)}</div>` : ""}</td>
      ${showPay ? `<td data-l="Tạm tính">${l.pay ? vnd(A.version === "a" ? l.pay.a : l.pay.w) : ""}${l.pay && l.pay.rate ? `<div class="hint">${num(l.pay.rate / 1000, 0)}K/h${Number(A.version === "a" ? l.pay.aAllow : l.pay.wAllow) ? ` · +${num((A.version === "a" ? l.pay.aAllow : l.pay.wAllow) / 1000, 0)}K ca đêm` : ""}</div>` : ""}</td>` : ""}
      <td class="l atnotes c-full">${notes}</td><td class="l" data-l="Cửa hàng">${pill(STORE_ST, l.store.status)}${l.store.lateUsed ? ' <span class="hint">(cập nhật lại)</span>' : ""}${l.adjRole === "ta" && l.store.status === "ok" && l.adjAt > (l.store.at || "") ? '<div class="hint">TA sửa sau đó</div>' : ""}</td>
      <td class="l" data-l="HRBP">${pill(HRBP_ST, l.hrbp.status)}</td><td class="l c-full c-act">${act}</td></tr>`;
  }
  function done(r, msg, view) { if (r.ok) { U().toast(msg); A.batch = null; renderBatch(view); U().recount(); } else U().toast(r.error, true); }


  // Store or TA: adjust one line (times, reason, "count beyond shift"), confirm / split Liền ca
  function editLine(l, view) {
    if (!l) return;
    const base = l.date, store = !hrRole();
    const split = ts => ts ? [ts.slice(0, 10), ts.slice(11, 16)] : [base, ""];
    const [inD, inT] = split(l.adjIn || l.scanIn || l.stdStart), [outD, outT] = split(l.adjOut || l.scanOut || l.stdEnd);
    const scans = [["Vào (máy)", l.scanIn, l.inSrc], ["Ra (máy)", l.scanOut, l.outSrc]].filter(x => x[1]).map(x => `${x[0]}: <b>${esc(dtLabel(x[1]))}</b>${x[2] && x[2] !== "scan" ? " (" + (x[2] === "b2b" ? "giờ chuẩn Liền ca" : "ngày đăng ký vân tay") + ")" : ""}`)
      .concat(l.extra.map(t => "Quẹt thừa: " + esc(dtLabel(t)))).concat(l.outside.map(t => "Ngoài ca: " + esc(dtLabel(t))));
    const M = U().openModal(`
      <h2 class="modal__title">${esc(l.name)} · ${esc(dmyFull(l.date))}</h2>
      <p class="hint" style="margin-top:0">Ca ${l.stdStart ? esc(hm(l.stdStart) + "–" + hm(l.stdEnd)) : "(không có ca)"} · ${flagTags(l.flags)}</p>
      <div class="notice atn notice--info" style="margin-bottom:12px;display:block">${scans.length ? scans.join("<br>") : "Không có lần quẹt nào."}</div>
      ${l.b2b ? `<div class="notice atn notice--warn" style="display:block;margin-bottom:12px"><b>Liền ca</b> (ca sát ca trước/sau ≤ giới hạn): giờ giao ca lấy theo giờ chuẩn, không cần quẹt. ${store ? "TA sẽ xác nhận." : `TA xác nhận, hoặc tách thành 2 ca riêng (giờ giao ca phải quẹt).
        <div style="margin-top:8px;display:flex;gap:8px"><button class="btn btn--primary btn--sm" type="button" id="edB2bOk"${l.b2b === "confirmed" ? " disabled" : ""}>Xác nhận Liền ca</button><button class="btn btn--ghost btn--sm" type="button" id="edB2bSplit"${l.b2b === "split" ? " disabled" : ""}>Tách ca</button></div>`}</div>` : ""}
      ${l.taNote ? `<div class="notice atn notice--warn" style="display:block;margin-bottom:12px"><b>TA hỏi:</b> ${esc(l.taNote)}</div>` : ""}${!store && l.store.note ? `<div class="notice atn notice--warn" style="display:block;margin-bottom:12px"><b>Cửa hàng:</b> ${esc(l.store.note)}</div>` : ""}
      <div class="row2"><label class="field"><span class="field__label">Giờ vào</span><div style="display:flex;gap:6px"><input class="input" type="date" id="edInD" value="${esc(inD)}"><input class="input" type="time" id="edInT" value="${esc(inT)}"></div></label>
        <label class="field"><span class="field__label">Giờ ra</span><div style="display:flex;gap:6px"><input class="input" type="date" id="edOutD" value="${esc(outD)}"><input class="input" type="time" id="edOutT" value="${esc(outT)}"></div></label></div>
      <label class="check" style="margin-bottom:14px"><input type="checkbox" id="edOv"${l.override ? " checked" : ""}> Tính cả giờ ngoài ca (OT được cửa hàng yêu cầu) — cần HRBP xác nhận</label>
      <label class="field"><span class="field__label">Lý do điều chỉnh (bắt buộc)</span><textarea class="textarea" id="edR" rows="2" placeholder="VD: Quên quẹt ra, ${store ? "nhân viên" : "cửa hàng xác nhận"} về lúc 22:05">${esc(l.adjReason || "")}</textarea></label>
      ${history(l)}
      <div class="modal__actions">${l.adjIn || l.adjOut || l.override ? `<button class="btn btn--danger" type="button" id="edClear">Bỏ điều chỉnh</button>` : ""}
        <button class="btn btn--ghost" type="button" data-close>Đóng</button><button class="btn btn--primary" type="button" id="edSave">Lưu điều chỉnh</button></div>`, true);
    const save = async (payload, btn, msg) => {
      U().busy(btn, true); const r = await U().api("att_line", { payload: Object.assign({ line: l.id }, payload) }); U().busy(btn, false);
      if (r.ok) { U().closeModal(); U().toast(msg); A.batch = null; renderBatch(view); } else U().toast(r.error, true);
    };
    const q = id => M.querySelector(id);
    if (q("#edB2bOk")) q("#edB2bOk").addEventListener("click", ev => save({ b2b: "confirm" }, ev.currentTarget, "Đã xác nhận Liền ca."));
    if (q("#edB2bSplit")) q("#edB2bSplit").addEventListener("click", ev => save({ b2b: "split" }, ev.currentTarget, "Đã tách ca."));
    if (q("#edClear")) q("#edClear").addEventListener("click", ev => save({ clear: true }, ev.currentTarget, "Đã bỏ điều chỉnh."));
    q("#edSave").addEventListener("click", ev => {
      const ti = q("#edInT").value, to = q("#edOutT").value;
      // a time equal to the machine's is not a change
      const same = (v, scan) => v === scan ? "" : v, vi = same(ti ? q("#edInD").value + "T" + ti : "", l.scanIn), vo = same(to ? q("#edOutD").value + "T" + to : "", l.scanOut), ov = q("#edOv").checked;
      if (!vi && !vo && !ov) { if (fixed(l)) save({ clear: true }, ev.currentTarget, "Đã bỏ điều chỉnh."); else U().toast("Giờ chưa thay đổi so với máy chấm công.", true); return; }
      save({ in: vi, out: vo, reason: q("#edR").value.trim(), override: ov },
        ev.currentTarget, store ? "Đã lưu. Bấm “Xác nhận & gửi TA” khi kiểm tra xong." : "Đã lưu điều chỉnh (chờ HRBP xác nhận).");
    });
  }
  // Store: one late update per line after HRBP decided (before the deadline)
  function lateLine(l, view) {
    if (!l) return;
    reasonSheet({ title: "Cập nhật lại dòng", line: l, okLabel: "Gửi HRBP",
      sub: "Mỗi dòng chỉ được cập nhật lại 1 lần sau khi HRBP quyết định; dòng sẽ quay lại HRBP xem xét.",
      chips: ["Nhân viên có đi làm, quên chấm công", "Nhân viên không đi làm", "Sai giờ vào", "Sai giờ ra"] }, async (note, btn) => {
      const agree = document.querySelector('#modalBody [data-agree][aria-pressed="true"]').dataset.agree === "1";
      U().busy(btn, true); const r = await U().api("att_late", { line: l.id, agree, note }); U().busy(btn, false);
      if (r.ok) { U().closeModal(); U().toast("Đã gửi HRBP."); A.batch = null; renderBatch(view); } else U().toast(r.error, true);
    });
    const M = document.getElementById("modalBody"), anchor = M.querySelector(".atrs__line");
    anchor.insertAdjacentHTML("afterend", `<div class="atdec atdec--lg" role="group" aria-label="Kết quả" style="margin-top:12px">
      <button class="atdec__b atdec__b--ok" type="button" data-agree="1" aria-pressed="true">✓ Đồng ý với dòng này</button>
      <button class="atdec__b atdec__b--no" type="button" data-agree="0" aria-pressed="false">✕ Không đồng ý</button></div>`);
    M.querySelectorAll("[data-agree]").forEach(x => x.addEventListener("click", () => M.querySelectorAll("[data-agree]").forEach(y => y.setAttribute("aria-pressed", y === x))));
  }
  // HRBP: warning box + accept all / reject picked lines
  async function decidePanel(view, R) {
    const box = view.querySelector("#atPrev");
    A.previewReady = false;
    const r = await U().api("att_preview", { id: R.batch.id });
    if (!document.body.contains(box)) return;
    if (!r.ok) { box.className = "notice atn notice--err"; box.textContent = r.error; return; }
    const tile = (n, label, tone) => `<div class="atcheck__t${tone ? " is-" + tone : ""}"><b>${n}</b><span>${label}</span></div>`;
    const sign = x => (x > 0 ? "+" : "");
    box.innerHTML = `<div class="atcheck__h"><b>Kiểm tra trước khi duyệt</b><span class="hint">Phần trả thêm so với dữ liệu máy chấm công</span></div>
      <div class="atcheck__grid atwarn">
        ${tile(r.adjusted, "dòng đã điều chỉnh / giờ chuẩn", r.adjusted ? "warn" : "")}
        ${tile(sign(r.extraHours) + num(r.extraHours), "giờ quy đổi thêm", r.extraHours > 0 ? "warn" : "")}
        ${tile(sign(r.extraPay) + vnd(r.extraPay), "ước tính chi thêm", r.extraPay > 0 ? "warn" : "")}
        ${r.disputed ? tile(r.disputed, "dòng cửa hàng không đồng ý", "err") : ""}
        ${r.noAnswer ? tile(r.noAnswer, "dòng cửa hàng chưa xác nhận", "warn") : ""}
        ${r.overCap ? tile(r.overCap, "người vượt giờ tối đa / tháng", "err") : ""}
        ${r.overThreshold ? tile(r.overThreshold, "người vượt ngưỡng thu nhập", "err") : ""}</div>`;
    A.previewReady = true;
    document.querySelectorAll("#atbar #dcAll, #atbar #dcRej").forEach(x => { x.disabled = false; });
  }

  // ---------------------------------------------------------------- VIEW 1: per person, per month
  async function renderPeople(view) {
    const today = U().state.meta.today;
    if (!A.peopleMonth) A.peopleMonth = today.slice(0, 7);
    const months = []; for (let i = 0; i < 4; i++) { const d = U().toDate(today.slice(0, 7) + "-01"); d.setMonth(d.getMonth() - i); months.push(d.getFullYear() + "-" + U().pad(d.getMonth() + 1)); }
    const P = A.people && A.people.month === A.peopleMonth ? A.people : null;
    const list = P ? P.people.filter(p => !A.peopleWarn || p.level).slice().sort((a, b) => (Number(b[A.peopleSort]) || 0) - (Number(a[A.peopleSort]) || 0)) : [];
    const k = P ? P.people.reduce((a, p) => { a.n++; a.conv += Number(p.conv); a.proj += Number(p.projected); a.red += p.level === "red"; a.amber += p.level === "amber"; a.pay += Number(p.pay || 0); return a; }, { n: 0, conv: 0, proj: 0, red: 0, amber: 0, pay: 0 }) : null;
    const th = (key, label) => `<th><button type="button" data-sort="${key}" class="${A.peopleSort === key ? "is-sorted" : ""}">${label}</button></th>`;
    view.innerHTML = `
      <div class="listhead"><div><h1 class="page-title">Tổng hợp giờ</h1>
        <p class="page-sub" style="margin:0">Giờ chính thức (trong ca + điều chỉnh đã duyệt). <b>Dự kiến cuối tháng</b> = giờ đã chấm + giờ các ca đã xếp còn lại (quy đổi).
        ${P ? ` Giới hạn <b>${num(P.cap)}</b> giờ quy đổi${P.month >= "2027-01" ? " (Hạ Long thấp hơn)" : ""}${P.threshold > 0 ? ` · thu nhập tối đa <b>${vnd(P.threshold)}</b>` : ""}.` : ""}</p></div>
        <button class="btn btn--ghost btn--sm" type="button" id="pmRe">↻ Làm mới</button></div>
      <div class="toolbar"><select class="select" id="pmM" style="max-width:220px">${months.map(m => `<option value="${m}"${m === A.peopleMonth ? " selected" : ""}>Tháng ${Number(m.slice(5))}/${m.slice(0, 4)}</option>`).join("")}</select>
        ${P ? `<label class="check"><input type="checkbox" id="pmW"${A.peopleWarn ? " checked" : ""}> Chỉ người cảnh báo</label>` : ""}</div>
      ${!P ? `<div class="skeleton"></div>` : `
      ${P.forecast ? `<div class="notice atn notice--warn" style="margin-bottom:14px">Đã có dữ liệu kỳ 01–15: <b>màu cam</b> là dự báo (≥ 80% giới hạn đến cuối tháng); <b>màu đỏ</b> là vượt giới hạn.</div>` : ""}
      <div class="kpis"><div class="kpi kpi--main"><div class="kpi__label">Người</div><div class="kpi__value">${k.n}</div><div class="kpi__sub">${num(k.conv)} giờ quy đổi đã chấm</div></div>
        <div class="kpi"><div class="kpi__label">Dự kiến cả tháng</div><div class="kpi__value">${num(k.proj)}</div><div class="kpi__sub">giờ quy đổi</div></div>
        <div class="kpi"><div class="kpi__label">Cảnh báo (cam)</div><div class="kpi__value" style="color:var(--warn)">${k.amber}</div><div class="kpi__sub">≥ 80% giới hạn</div></div>
        <div class="kpi"><div class="kpi__label">Vượt (đỏ)</div><div class="kpi__value" style="color:var(--err)">${k.red}</div><div class="kpi__sub">${P.pay ? vnd(k.pay) + " tạm tính" : "vượt giới hạn"}</div></div></div>
      <p class="hint" style="margin:0 0 8px">N / Đ / LN / LĐ: giờ ngày, đêm (22–06), lễ ngày, lễ đêm — chưa quy đổi.</p>
      <div class="card tscroll tablecard"><table class="dtable atsticky"><thead><tr><th class="l">Nhân viên</th>${th("shifts", "Ca")}<th>N</th><th>Đ</th><th>LN</th><th>LĐ</th>${th("conv", "Quy đổi")}${th("projected", "Dự kiến cuối tháng")}
        ${P.pay ? th("pay", "Tạm tính") + th("projectedPay", "Dự kiến tiền") : ""}${th("issues", "Cần xem")}<th class="l">Mức</th></tr></thead>
        <tbody>${list.map(p => `<tr class="${p.level ? "lv-" + p.level : ""}"><td class="l"><b>${esc(p.name)}</b> <span class="hint mono">${esc(p.msnv)}</span></td><td>${p.shifts}</td>
          <td>${num(p.rd, 2)}</td><td>${num(p.rn, 2)}</td><td>${num(p.hd, 2)}</td><td>${num(p.hn, 2)}</td><td><b>${num(p.conv)}</b></td><td><b>${num(p.projected)}</b></td>
          ${P.pay ? `<td>${vnd(p.pay)}</td><td>${vnd(p.projectedPay)}</td>` : ""}<td>${p.issues || "–"}</td>
          <td class="l">${p.level === "red" ? '<span class="tag tag--err">' + (p.overHours && p.overIncome ? "Vượt giờ và thu nhập" : p.overIncome ? "Vượt thu nhập" : "Vượt giờ") + "</span>" : p.level === "amber" ? '<span class="tag tag--warn">Sắp chạm</span>' : ""}</td></tr>`).join("") || `<tr><td class="l hint" colspan="12">Không có dữ liệu.</td></tr>`}</tbody></table></div>`}`;
    view.querySelector("#pmM").addEventListener("change", e => { A.peopleMonth = e.target.value; A.people = null; renderPeople(view); });
    view.querySelector("#pmRe").addEventListener("click", () => { A.people = null; renderPeople(view); });
    const w = view.querySelector("#pmW"); if (w) w.addEventListener("change", e => { A.peopleWarn = e.target.checked; renderPeople(view); });
    view.querySelectorAll("[data-sort]").forEach(x => x.addEventListener("click", () => { A.peopleSort = x.dataset.sort; renderPeople(view); }));
    if (!P) { const r = await U().api("att_people", { month: A.peopleMonth }); if (r.ok) { A.people = r; if (document.body.contains(view)) renderPeople(view); } else if (!r.relogin) view.innerHTML = `<div class="notice atn notice--err">${esc(r.error)}</div>`; }
  }

  // ---------------------------------------------------------------- PAYROLL (C&B export)
  const KIND = { normal: "Hằng tháng", split: "Chia kỳ", early: "Trả sớm" };
  async function renderPayroll(view) {
    const C = A.cycles;
    view.innerHTML = `
      <div class="listhead"><div><h1 class="page-title">Bảng lương</h1>
        <p class="page-sub" style="margin:0">Tải file Excel cho C&B theo kỳ lương: chỉ gồm bảng công <b>đã chốt</b>. CCCD và thông tin ngân hàng lấy từ danh sách nhân viên trên Google, không lưu trên website.</p></div>
        <button class="btn btn--ghost btn--sm" type="button" id="prRe">↻ Làm mới</button></div>
      ${!C ? `<div class="skeleton"></div>` : `${!C.exportUrl ? `<div class="notice atn notice--warn" style="margin-bottom:14px">Chưa cấu hình Apps Script xuất Excel. Admin đặt ở <b>Cài đặt lương ▸ Cài đặt</b>.</div>` : ""}
      <div class="atperiods">${C.cycles.map(c => { const b = c.batches || {}, tot = Object.values(b).reduce((a, x) => a + x, 0);
        return `<div class="card atperiod"><div class="atperiod__head"><div><div class="atperiod__title">${esc(c.code)} <span class="tag">${esc(KIND[c.kind] || c.kind)}</span></div>
          <div class="hint">Tháng ${Number(c.month.slice(5))}/${c.month.slice(0, 4)}${c.half ? (c.half === 1 ? " · kỳ 01–15" : " · kỳ 16–cuối") : ""}${c.kind === "early" ? ` · ${c.people} người` : ""} · gửi C&B ${esc(dmyFull(c.cbDeadline))} · trả lương <b>${esc(dmyFull(c.payDate))}</b></div></div>
          <button class="btn btn--primary btn--sm" type="button" data-export="${c.id}">⬇ Tải bảng lương</button></div>
          <div class="atstat">${tot ? `${b.confirmed || 0}/${tot} bảng công đã chốt` + (tot - (b.confirmed || 0) ? ` · <span style="color:var(--warn)">${tot - (b.confirmed || 0)} chưa chốt (không có trong file)</span>` : "") : '<span class="hint">Chưa có bảng công.</span>'}
          ${c.last ? `<span class="hint"> · lần tải gần nhất: ${esc(c.last.by)} ${esc(tsLocal(c.last.at))}</span>` : ""}</div></div>`; }).join("")}</div>`}`;
    view.querySelector("#prRe").addEventListener("click", () => { A.cycles = null; renderPayroll(view); });
    view.querySelectorAll("[data-export]").forEach(x => x.addEventListener("click", () => exportCycle(Number(x.dataset.export))));
    if (!C) { const r = await U().api("pay_cycles"); if (r.ok) { A.cycles = r; if (document.body.contains(view)) renderPayroll(view); } else if (!r.relogin) view.innerHTML = `<div class="notice atn notice--err">${esc(r.error)}</div>`; }
  }
  async function exportCycle(id) {
    const M = U().openModal(`<h2 class="modal__title">Tải bảng lương</h2><div id="exB"><span class="spinner"></span></div>`);
    const r = await U().api("export_check", { id });
    const B = M.querySelector("#exB");
    if (!r.ok) { B.innerHTML = `<div class="notice atn notice--err">${esc(r.error)}</div>`; return; }
    const b = r.batches || {}, tot = Object.values(b).reduce((a, x) => a + x, 0), open = tot - (b.confirmed || 0);
    B.innerHTML = `<p class="hint">Kỳ <b>${esc(r.cycle.code)}</b> · trả lương ${esc(dmyFull(r.cycle.payDate))} · <b>${r.people}</b> người có giờ đã chốt.</p>
      ${open ? `<div class="notice atn notice--warn" style="margin-bottom:14px">${open} bảng công chưa chốt sẽ <b>không</b> có trong file.</div>` : ""}
      <label class="field"><span class="field__label">Phiên bản giờ</span><select class="select" id="exV"><option value="within">Trong ca (chính thức)</option><option value="actual">Thực tế</option></select></label>
      <p class="hint">File gồm 2 sheet: theo người (MSNV, họ tên, SĐT, email, CCCD, ngân hàng, giờ theo loại, quy đổi, tạm tính) và theo cửa hàng. Ô thiếu thông tin được tô màu.</p>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Đóng</button><button class="btn btn--primary" type="button" id="exGo">⬇ Tải Excel</button></div>`;
    B.querySelector("#exGo").addEventListener("click", async ev => {
      U().busy(ev.currentTarget, true, "Đang tạo file…");
      const x = await U().api("export_file", { url: A.cycles && A.cycles.exportUrl, id, version: B.querySelector("#exV").value });
      U().busy(ev.currentTarget, false);
      if (!x.ok) { U().toast(x.error, true); return; }
      if (x.missing) U().toast(`${x.missing} người thiếu CCCD / ngân hàng — đã tô màu trong file.`, true);
      const bin = atob(x.base64), arr = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([arr], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      a.download = x.fileName || "bang-luong.xlsx"; document.body.appendChild(a); a.click(); a.remove();
      U().closeModal(); A.cycles = null;
    });
  }

  // ---------------------------------------------------------------- ADMIN: lương & chấm công
  async function loadAdmin(view) {
    const r = await U().api("att_admin");
    if (!r.ok) { if (!r.relogin) view.innerHTML = `<div class="notice atn notice--err">${esc(r.error)}</div>`; return; }
    A.admin = r; if (document.body.contains(view)) renderAdmin(view);
  }
  function renderAdmin(view) {
    const D = A.admin;
    const SECS = [["settings", "Cài đặt"], ["rates", "Đơn giá"], ["mult", "Hệ số & ngày lễ"], ["cycles", "Lịch kỳ lương"], ["machines", "Máy chấm công"], ["malls", "Mall"]];
    view.innerHTML = `
      <div class="listhead"><div><h1 class="page-title">Cài đặt lương</h1><p class="page-sub" style="margin:0">Các mục bạn không có quyền sửa chỉ hiển thị để xem.</p></div>
        <button class="btn btn--ghost btn--sm" type="button" id="adRe">↻ Làm mới</button></div>
      <div class="setgrid" id="adGrid"><div class="seg setgrid__top">${SECS.map(([k, l]) => `<button class="chip" type="button" data-sec="${k}" aria-pressed="${A.adminSec === k}">${l}</button>`).join("")}</div>
        ${D && (A.adminSec === "settings" && (role() === "admin" || Object.keys(SETTING).some(k => (D.settings[k] || {}).edit)) || A.adminSec === "mult" && D.edit.multipliers) ? U().SAVEBAR : ""}
        <div class="setgrid__body" id="adBody">${D ? "" : '<div class="skeleton"></div>'}</div></div>`;
    view.querySelector("#adRe").addEventListener("click", () => { if (!U().leaveOK()) return; A.admin = null; renderAdmin(view); });
    view.querySelectorAll("[data-sec]").forEach(x => x.addEventListener("click", () => { if (!U().leaveOK()) return; A.adminSec = x.dataset.sec; renderAdmin(view); }));
    if (!D) { loadAdmin(view); return; }
    const el = view.querySelector("#adBody"), reload = () => { A.admin = null; renderAdmin(view); };
    ({ settings: adSettings, rates: adRates, mult: adMult, cycles: adCycles, machines: adMachines, malls: adMalls })[A.adminSec](el, D, reload);
  }
  function adSettings(el, D, reload) {
    el.innerHTML = `<div class="card tscroll tablecard"><table class="dtable atsticky admintable settable"><thead><tr><th class="l">Cài đặt</th><th>Giá trị</th></tr></thead><tbody>
      ${Object.keys(SETTING).map(k => { const s = D.settings[k] || {}; return `<tr><td class="l">${esc(SETTING[k][0])}</td>
        <td>${s.edit ? `<input class="input input--sm" type="number" min="0" step="any" data-set="${k}" value="${s.value == null ? "" : s.value}" aria-label="${esc(SETTING[k][0])}">` : `<b>${s.value == null ? "–" : num(s.value, 2)}</b>`} <span class="hint atunit">${esc(SETTING[k][1])}</span></td></tr>`; }).join("")}
      </tbody></table></div>
      ${role() === "admin" ? `<div class="card section" style="margin-top:12px"><div class="section__head"><h3 class="section__title">Apps Script xuất Excel bảng lương</h3></div>
        <input class="input" id="adUrl" aria-label="Địa chỉ web app" placeholder="https://script.google.com/macros/s/…/exec">
        <p class="hint" style="margin:10px 0 0">Bản web app của <span class="mono">PayrollExport.gs</span>, chạy bằng tài khoản có quyền thêm file vào thư mục “C&B Export”.</p></div>` : ""}`;
    const items = [...el.querySelectorAll("[data-set]")].map(x => ({ el: x, label: SETTING[x.dataset.set][0], check: v => v.trim() === "" || Number(v) < 0 ? "nhập một số từ 0 trở lên." : "",
      save: v => U().api("att_setting", { key: x.dataset.set, value: Number(v) }) }));
    const url = el.querySelector("#adUrl");
    if (url) items.push({ el: url, label: "Apps Script xuất Excel", save: async v => { const r = await U().api("export_url_save", { url: v.trim() }); if (r.ok) A.cycles = null; return r; } });
    if (items.length) U().bindSave(document.getElementById("adGrid"), el, { items, after: reload });
  }
  function adRates(el, D, reload) {
    if (!D.rates) { el.innerHTML = `<div class="notice atn notice--info">Đơn giá chỉ hiển thị cho HRBP, Manager, C&B Lead và Admin.</div>`; return; }
    el.innerHTML = `<p class="hint" style="margin:0 0 10px">Dòng chỉ định vị trí ưu tiên hơn dòng “mọi vị trí”; dòng chỉ định khu vực ưu tiên hơn “mọi khu vực”; sau đó là ngày hiệu lực mới nhất. Đơn giá theo <b>ngày làm việc</b> của từng giờ. Dòng đủ 4 đơn giá: tiền = giờ làm (làm tròn 0,5 giờ mỗi ca) × đơn giá từng loại giờ. Dòng chỉ có giá ngày thường: nhân hệ số như trước 2027. <b>Phụ cấp ca đêm</b> cho mỗi ca có hơn 2 giờ đêm (22:00–06:00).</p>
      ${D.edit.rates ? `<div class="toolbar"><button class="btn btn--primary btn--sm" type="button" id="rtAdd">+ Thêm đơn giá</button></div>` : ""}
      <div class="card tscroll tablecard"><table class="dtable atsticky admintable"><thead><tr><th class="l">Vị trí</th><th class="l">Khu vực</th><th>Ngày thường</th><th>Ca đêm</th><th>Lễ / Tết</th><th>Đêm lễ</th><th>Phụ cấp ca đêm</th><th class="l">Hiệu lực</th><th class="l">Ghi chú</th><th class="l"></th></tr></thead><tbody>
      ${D.rates.map(r => `<tr><td class="l">${r.positions.length ? r.positions.map(p => esc(POS_LABEL(p))).join(", ") : "<i>Mọi vị trí (mặc định)</i>"}</td>
        <td class="l">${r.areas.length ? esc(r.areas.join(", ")) : "<i>Mọi khu vực</i>"}</td><td data-l="Ngày thường"><b>${vnd(r.rate)}</b></td>${[["night", "Ca đêm"], ["hol", "Lễ / Tết"], ["holNight", "Đêm lễ"]].map(([k, l]) => `<td data-l="${l}">${r[k] ? vnd(r[k]) : '<span class="hint">hệ số</span>'}</td>`).join("")}<td data-l="Phụ cấp ca đêm">${r.allow ? vnd(r.allow) : "–"}</td>
        <td class="l">${r.from ? esc(dmyFull(r.from)) : "…"} → ${r.to ? esc(dmyFull(r.to)) : "…"}</td><td class="l">${esc(r.note || "")}</td>
        <td class="l">${r.locked ? '<span class="tag" title="Đã dùng cho bảng công đã chốt">🔒 đã dùng</span>' : D.edit.rates ? `<button class="linkbtn" type="button" data-rt="${r.id}">Sửa</button> · <button class="linkbtn" type="button" data-rtdel="${r.id}">Xoá</button>` : ""}</td></tr>`).join("")}
      </tbody></table></div>`;
    const add = el.querySelector("#rtAdd"); if (add) add.addEventListener("click", () => rateModal(null, D, reload));
    el.querySelectorAll("[data-rt]").forEach(b => b.addEventListener("click", () => rateModal(D.rates.find(r => String(r.id) === b.dataset.rt), D, reload)));
    el.querySelectorAll("[data-rtdel]").forEach(b => b.addEventListener("click", async ev => {
      if (!confirm("Xoá dòng đơn giá này?")) return;
      U().busy(ev.currentTarget, true); const r = await U().api("pay_rate_delete", { id: Number(b.dataset.rtdel) }); U().busy(ev.currentTarget, false);
      if (r.ok) { U().toast("Đã xoá."); reload(); } else U().toast(r.error, true);
    }));
  }
  function rateModal(r, D, reload) {
    r = r || { positions: [], areas: [], rate: "", night: "", hol: "", holNight: "", allow: "", from: "", to: "", note: "" };
    const M = U().openModal(`<h2 class="modal__title">${r.id ? "Sửa" : "Thêm"} đơn giá</h2>
      <div class="field"><span class="field__label">Vị trí (bỏ trống = mọi vị trí)</span><div class="atchecks">${D.positions.map(p => `<label class="check"><input type="checkbox" data-pos="${esc(p)}"${r.positions.includes(p) ? " checked" : ""}> ${esc(POS_LABEL(p))}</label>`).join("")}</div></div>
      <div class="field"><span class="field__label">Khu vực (bỏ trống = mọi khu vực)</span><div class="atchecks">${D.areas.map(a => `<label class="check"><input type="checkbox" data-area="${esc(a)}"${r.areas.includes(a) ? " checked" : ""}> ${esc(a)}</label>`).join("")}</div></div>
      <div class="field__label">Đơn giá / giờ (VND)</div>
      <div class="atmult" style="margin-bottom:12px">${[["rtR", "Ngày thường", r.rate], ["rtNi", "Ca đêm", r.night], ["rtH", "Lễ / Tết", r.hol], ["rtHn", "Đêm lễ", r.holNight], ["rtAl", "Phụ cấp ca đêm / ca", r.allow || ""]].map(([id, l, v]) =>
        `<label class="field" style="margin:0"><span class="field__label">${l}</span><input class="input" type="number" min="0" id="${id}" value="${esc(v == null ? "" : v)}"></label>`).join("")}</div>
      <label class="field"><span class="field__label">Ghi chú</span><input class="input" id="rtN" value="${esc(r.note)}"></label>
      <div class="row2"><label class="field"><span class="field__label">Từ ngày (trống = không giới hạn)</span><input class="input" type="date" id="rtF" value="${esc(r.from || "")}"></label>
        <label class="field"><span class="field__label">Đến ngày</span><input class="input" type="date" id="rtT" value="${esc(r.to || "")}"></label></div>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Huỷ</button><button class="btn btn--primary" type="button" id="rtS">Lưu</button></div>`, true);
    M.querySelector("#rtS").addEventListener("click", async ev => {
      const payload = { id: r.id || null, positions: [...M.querySelectorAll("[data-pos]:checked")].map(x => x.dataset.pos), areas: [...M.querySelectorAll("[data-area]:checked")].map(x => x.dataset.area),
        rate: M.querySelector("#rtR").value, night: M.querySelector("#rtNi").value, hol: M.querySelector("#rtH").value, holNight: M.querySelector("#rtHn").value, allow: M.querySelector("#rtAl").value, from: M.querySelector("#rtF").value, to: M.querySelector("#rtT").value, note: M.querySelector("#rtN").value };
      U().busy(ev.currentTarget, true); const x = await U().api("pay_rate", { payload }); U().busy(ev.currentTarget, false);
      if (x.ok) { U().closeModal(); U().toast("Đã lưu đơn giá. Bảng công chưa chốt được tính lại."); reload(); } else U().toast(x.error, true);
    });
  }
  function adMult(el, D, reload) {
    const ed = D.edit;
    // days in a row with the same name are one holiday period
    const spans = []; D.holidaysDated.forEach(h => { const z = spans[spans.length - 1]; if (z && z.name === h.name && U().addDaysIso(z.to, 1) === h.d) { z.to = h.d; z.n++; } else spans.push({ d: h.d, to: h.d, name: h.name, n: 1 }); });
    el.innerHTML = `<div class="card section"><div class="section__head" style="margin-bottom:4px"><h3 class="section__title">Hệ số quy đổi</h3></div><p class="hint" style="margin:0 0 12px">Dùng cho <b>giới hạn giờ quy đổi mỗi tháng</b>. Từ 01/01/2027 tiền tính theo 4 đơn giá ở mục Đơn giá, không nhân hệ số; ca trước 2027 vẫn nhân hệ số. Đêm lễ chưa đặt → tạm dùng hệ số ngày lễ.</p>
      <div class="atmult">${Object.keys(BUCKET).map(k => `<label class="field" style="margin:0"><span class="field__label">${esc(BUCKET[k])}</span>
        <input class="input" type="number" step="0.05" min="0" data-mult="${k}" value="${D.multipliers[k] == null ? "" : D.multipliers[k]}" placeholder="chưa đặt"${ed.multipliers ? "" : " disabled"}></label>`).join("")}</div></div>
      <div class="card section" style="margin-top:12px"><div class="section__head"><h3 class="section__title">Ngày lễ cố định hằng năm</h3></div>
        <table class="dtable atsticky admintable"><tbody>${D.holidaysFixed.map(h => `<tr class="${h.active ? "" : "is-off"}"><td class="l mono">${esc(h.md.slice(3) + "/" + h.md.slice(0, 2))}</td><td class="l">${esc(h.name)}</td>
          <td class="l">${ed.holidays ? `<button class="linkbtn" type="button" data-hfon="${h.md}" data-on="${h.active ? 0 : 1}" data-name="${esc(h.name)}">${h.active ? "Tắt" : "Bật"}</button> · <button class="linkbtn" type="button" data-hfdel="${h.md}">Xoá</button>` : ""}</td></tr>`).join("")}</tbody></table>
        ${ed.holidays ? `<div class="atform"><input class="input" id="hfD" placeholder="DD/MM" style="max-width:110px"><input class="input" id="hfN" placeholder="Tên ngày lễ"><button class="btn btn--ghost" type="button" id="hfAdd">+ Thêm</button></div>` : ""}</div>
      <div class="card section" style="margin-top:12px"><div class="section__head"><h3 class="section__title">Ngày lễ theo năm (Tết, Giỗ Tổ, ngày nghỉ bù…)</h3></div>
        <table class="dtable atsticky admintable holtable"><tbody>${spans.map(h => `<tr><td class="l">${esc(dmyFull(h.d))}${h.n > 1 ? " → " + esc(dmyFull(h.to)) : ""} <span class="hint">· ${h.n} ngày</span></td><td class="l">${esc(h.name)}</td><td class="l">${ed.holidays ? `<button class="linkbtn" type="button" data-hddel="${h.d}" data-to="${h.to}">Xoá</button>` : ""}</td></tr>`).join("") || `<tr><td class="l hint">Chưa có.</td></tr>`}</tbody></table>
        ${ed.holidays ? `<div class="atform athol"><label class="field"><span class="field__label">Từ ngày</span><input class="input" type="date" id="hdD"></label><label class="field"><span class="field__label">Đến ngày</span><input class="input" type="date" id="hdT"></label><label class="field athol__n"><span class="field__label">Tên ngày lễ</span><input class="input" id="hdN" placeholder="VD: Tết Nguyên Đán"></label><button class="btn btn--ghost" type="button" id="hdAdd">+ Thêm</button></div>` : ""}</div>`;
    const call = async (action, payload, btn, msg) => { if (!U().leaveOK()) return; U().busy(btn, true); const r = await U().api(action, payload); U().busy(btn, false); if (r.ok) { U().toast(msg); reload(); } else U().toast(r.error, true); };
    if (ed.multipliers) U().bindSave(document.getElementById("adGrid"), el, { done: "Đã lưu hệ số. Bảng công chưa chốt được tính lại.", after: reload,
      items: [...el.querySelectorAll("[data-mult]")].map(x => ({ el: x, label: BUCKET[x.dataset.mult], check: v => x.validity.badInput || Number(v) < 0 ? "nhập một số từ 0 trở lên." : "",
        save: v => U().api("pay_mult", { bucket: x.dataset.mult, factor: v === "" ? null : Number(v) }) })) });
    el.querySelectorAll("[data-hfon]").forEach(b => b.addEventListener("click", ev => call("pay_holiday", { payload: { kind: "fixed", md: b.dataset.hfon, name: b.dataset.name, active: b.dataset.on === "1" } }, ev.currentTarget, "Đã lưu.")));
    el.querySelectorAll("[data-hfdel]").forEach(b => b.addEventListener("click", ev => { if (confirm("Xoá ngày lễ này?")) call("pay_holiday", { payload: { kind: "fixed", md: b.dataset.hfdel, delete: true } }, ev.currentTarget, "Đã xoá."); }));
    el.querySelectorAll("[data-hddel]").forEach(b => b.addEventListener("click", ev => { if (confirm(b.dataset.to !== b.dataset.hddel ? "Xoá cả đợt nghỉ lễ này?" : "Xoá ngày lễ này?")) call("pay_holiday", { payload: { kind: "dated", d: b.dataset.hddel, to: b.dataset.to, delete: true } }, ev.currentTarget, "Đã xoá."); }));
    const hf = el.querySelector("#hfAdd"); if (hf) hf.addEventListener("click", ev => { const m = /^(\d{1,2})\/(\d{1,2})$/.exec(el.querySelector("#hfD").value.trim());
      if (!m) { U().toast("Nhập ngày dạng DD/MM.", true); return; } call("pay_holiday", { payload: { kind: "fixed", md: U().pad(m[2]) + "-" + U().pad(m[1]), name: el.querySelector("#hfN").value.trim(), active: true } }, ev.currentTarget, "Đã thêm."); });
    const hd = el.querySelector("#hdAdd"), hs = el.querySelector("#hdD"), ht = el.querySelector("#hdT");
    if (hs) hs.addEventListener("change", () => { ht.min = hs.value; if (!ht.value || ht.value < hs.value) ht.value = hs.value; });
    if (hd) hd.addEventListener("click", ev => call("pay_holiday", { payload: { kind: "dated", d: hs.value, to: ht.value, name: el.querySelector("#hdN").value.trim() } }, ev.currentTarget, "Đã thêm."));
  }
  function adCycles(el, D, reload) {
    el.innerHTML = `<p class="hint" style="margin:0 0 10px">Tháng thường tự tạo: cửa hàng xác nhận trước 14:00 ngày 7 tháng sau · HRBP gửi C&B ngày 8 · trả lương ngày 15 (lùi về thứ Sáu nếu rơi cuối tuần). Kỳ chia / trả sớm thêm tay.</p>
      ${D.edit.cycles ? `<div class="toolbar"><button class="btn btn--primary btn--sm" type="button" id="cyAdd">+ Thêm kỳ</button></div>` : ""}
      <div class="card tscroll tablecard"><table class="dtable atsticky admintable"><thead><tr><th class="l">Mã</th><th class="l">Loại</th><th class="l">Tháng / kỳ</th><th class="l">Cửa hàng xác nhận trước</th><th class="l">Gửi C&B</th><th class="l">Trả lương</th><th class="l">Ghi chú</th><th class="l"></th></tr></thead><tbody>
      ${D.cycles.map(c => `<tr><td class="l"><b>${esc(c.code)}</b></td><td class="l">${esc(KIND[c.kind] || c.kind)}${c.msnv ? ` · ${c.msnv.length} người` : ""}</td>
        <td class="l">${Number(c.month.slice(5))}/${c.month.slice(0, 4)}${c.half ? (c.half === 1 ? " · 01–15" : " · 16–cuối") : ""}</td><td class="l">${esc(dtLabel(c.storeDeadline))}</td>
        <td class="l">${esc(dmyFull(c.cbDeadline))}</td><td class="l"><b>${esc(dmyFull(c.payDate))}</b></td><td class="l">${esc(c.note || "")}</td>
        <td class="l">${D.edit.cycles ? `<button class="linkbtn" type="button" data-cy="${c.id}">Sửa</button> · <button class="linkbtn" type="button" data-cydel="${c.id}">Xoá</button>` : ""}</td></tr>`).join("")}</tbody></table></div>`;
    const add = el.querySelector("#cyAdd"); if (add) add.addEventListener("click", () => cycleModal(null, reload));
    el.querySelectorAll("[data-cy]").forEach(b => b.addEventListener("click", () => cycleModal(D.cycles.find(c => String(c.id) === b.dataset.cy), reload)));
    el.querySelectorAll("[data-cydel]").forEach(b => b.addEventListener("click", async ev => {
      if (!confirm("Xoá kỳ lương này?")) return;
      U().busy(ev.currentTarget, true); const r = await U().api("pay_cycle", { payload: { id: Number(b.dataset.cydel), delete: true } }); U().busy(ev.currentTarget, false);
      if (r.ok) { U().toast("Đã xoá."); reload(); } else U().toast(r.error, true);
    }));
  }
  function cycleModal(c, reload) {
    c = c || { code: "", kind: "early", month: U().state.meta.today.slice(0, 7), half: 1, msnv: [], storeDeadline: "", cbDeadline: "", payDate: "", note: "" };
    const M = U().openModal(`<h2 class="modal__title">${c.id ? "Sửa" : "Thêm"} kỳ lương</h2>
      <div class="row2"><label class="field"><span class="field__label">Mã kỳ</span><input class="input" id="cyC" value="${esc(c.code)}" placeholder="VD: 2027-03-E1"></label>
        <label class="field"><span class="field__label">Loại</span><select class="select" id="cyK">${Object.keys(KIND).map(k => `<option value="${k}"${c.kind === k ? " selected" : ""}>${KIND[k]}</option>`).join("")}</select></label></div>
      <div class="row2"><label class="field"><span class="field__label">Tháng</span><input class="input" type="month" id="cyM" value="${esc(c.month)}"></label>
        <label class="field"><span class="field__label">Kỳ (chia / trả sớm)</span><select class="select" id="cyH"><option value="1"${c.half === 1 ? " selected" : ""}>01–15</option><option value="2"${c.half === 2 ? " selected" : ""}>16–cuối</option></select></label></div>
      <label class="field"><span class="field__label">MSNV (trả sớm, mỗi dòng / dấu phẩy một mã)</span><textarea class="textarea" id="cyP" rows="2">${esc((c.msnv || []).join(", "))}</textarea></label>
      <div class="row2"><label class="field"><span class="field__label">Cửa hàng xác nhận trước</span><input class="input" type="datetime-local" id="cyS" value="${esc((c.storeDeadline || "").slice(0, 16))}"></label>
        <label class="field"><span class="field__label">HRBP gửi C&B</span><input class="input" type="date" id="cyB" value="${esc(c.cbDeadline || "")}"></label></div>
      <div class="row2"><label class="field"><span class="field__label">Ngày trả lương</span><input class="input" type="date" id="cyD" value="${esc(c.payDate || "")}"></label>
        <label class="field"><span class="field__label">Ghi chú</span><input class="input" id="cyN" value="${esc(c.note || "")}"></label></div>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Huỷ</button><button class="btn btn--primary" type="button" id="cySave">Lưu</button></div>`, true);
    M.querySelector("#cySave").addEventListener("click", async ev => {
      const q = id => M.querySelector(id).value;
      const payload = { id: c.id || null, code: q("#cyC").trim(), kind: q("#cyK"), month: q("#cyM"), half: Number(q("#cyH")), msnv: q("#cyP").split(/[\s,;]+/).filter(Boolean),
        storeDeadline: q("#cyS"), cbDeadline: q("#cyB"), payDate: q("#cyD"), note: q("#cyN") };
      U().busy(ev.currentTarget, true); const r = await U().api("pay_cycle", { payload }); U().busy(ev.currentTarget, false);
      if (r.ok) { U().closeModal(); U().toast("Đã lưu kỳ lương."); reload(); } else U().toast(r.error, true);
    });
  }
  function adMachines(el, D, reload) {
    if (!D.machines) { el.innerHTML = `<div class="notice atn notice--info">Danh sách máy chỉ hiển thị cho Admin, TA Lead và Manager.</div>`; return; }
    const un = D.machines.filter(m => !m.store && !m.mall && !m.event).length;
    el.innerHTML = `<div><p class="hint" style="margin:0 0 10px">Máy mới được nhận tự động theo tên “[Thành phố] [Nhãn] [Cửa hàng]”. ${un ? `<b style="color:var(--err)">${un} máy chưa rõ</b> — gán cửa hàng / mall / Sale Project rồi bấm “Tính lại” ở kỳ chấm công.` : "Tất cả máy đã được gán."}</p></div>
      <div class="card tscroll tablecard"><table class="dtable atsticky admintable"><thead><tr><th class="l">Tên máy</th><th class="l">Thuộc</th><th class="l">Cách gán</th><th class="l">Lần cuối</th><th class="l"></th></tr></thead><tbody>
      ${D.machines.map(m => `<tr><td class="l"><b>${esc(m.name)}</b></td><td class="l">${m.store ? "🏬 " + esc(m.store) : m.mall ? "🏢 Mall " + esc(m.mall) : m.event ? "🎪 " + esc(m.event) : '<span class="tag tag--err">Chưa rõ</span>'}</td>
        <td class="l">${m.auto ? '<span class="hint">tự động</span>' : "đặt tay"}</td><td class="l">${esc(tsLocal(m.lastSeen))}</td>
        <td class="l">${D.edit.machines ? `<button class="linkbtn" type="button" data-mc="${m.id}">Gán…</button>` : ""}</td></tr>`).join("")}</tbody></table></div>`;
    el.querySelectorAll("[data-mc]").forEach(b => b.addEventListener("click", () => {
      const m = D.machines.find(x => String(x.id) === b.dataset.mc);
      const stores = (U().state.meta.stores || []).map(s => s[2]);
      const M = U().openModal(`<h2 class="modal__title">Gán máy “${esc(m.name)}”</h2>
        <label class="field"><span class="field__label">Cửa hàng</span><input class="input" list="mcStores" id="mcS" value="${esc(m.store || "")}" placeholder="Gõ tên cửa hàng…"><datalist id="mcStores">${stores.map(s => `<option value="${esc(s)}">`).join("")}</datalist></label>
        <label class="field"><span class="field__label">… hoặc cả mall</span><select class="select" id="mcM"><option value="">—</option>${D.malls.map(x => `<option value="${esc(x.mall)}">${esc(x.mall)} (${x.stores.length})</option>`).join("")}</select></label>
        <label class="field"><span class="field__label">… hoặc Sale Project</span><select class="select" id="mcE"><option value="">—</option>${D.events.map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join("")}</select></label>
        <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Huỷ</button><button class="btn btn--primary" type="button" id="mcSave">Lưu</button></div>`);
      M.querySelector("#mcSave").addEventListener("click", async ev => {
        const s = M.querySelector("#mcS").value.trim(), ml = M.querySelector("#mcM").value, e = M.querySelector("#mcE").value;
        const payload = s ? { store: s } : e ? { event: e } : ml ? { mall: ml } : {};
        if (s && stores.indexOf(s) < 0) { U().toast("Không tìm thấy cửa hàng này.", true); return; }
        U().busy(ev.currentTarget, true); const r = await U().api("att_machine", { id: m.id, payload }); U().busy(ev.currentTarget, false);
        if (r.ok) { U().closeModal(); U().toast("Đã gán máy. Bấm “Tính lại” ở kỳ chấm công để áp dụng."); reload(); } else U().toast(r.error, true);
      });
    }));
  }
  function adMalls(el, D) {
    el.innerHTML = `<div class="notice atn notice--info" style="margin-bottom:14px">Mall lấy từ cột <b>LOCATION NAME</b> của Master ▸ Store Info (đồng bộ mỗi giờ). Sửa ở file nguồn; sửa ở đây sẽ bị ghi đè.</div>
      <div class="card tscroll tablecard"><table class="dtable atsticky admintable"><thead><tr><th class="l">Mall</th><th>Cửa hàng</th><th class="l"></th></tr></thead><tbody>
      ${D.malls.map(m => `<tr><td class="l"><b>${esc(m.mall || "(trống)")}</b></td><td>${m.stores.length}</td><td class="l hint" style="white-space:normal">${esc(m.stores.join(" · "))}</td></tr>`).join("")}</tbody></table></div>`;
  }

  // ---------------------------------------------------------------- DASHBOARD block (HR roles): timesheet status of the latest period, by role
  const DASH = { at: 0, data: null, loading: false };
  async function loadDash() {
    DASH.loading = true;
    const P = await U().api("att_periods");
    let out = { ok: P.ok, error: P.error };
    if (P.ok && P.periods.length) {
      const p = P.periods.find(x => Object.keys(x.batches || {}).length) || P.periods[0];
      const [B, H] = await Promise.all([U().api("att_batches", { month: p.month, half: p.half }),
        can("admin", "manager", "hrbp", "ta_lead") ? U().api("att_people", { month: p.month }) : Promise.resolve(null)]);
      const bs = B.ok ? B.batches : [];
      const n = st => bs.filter(b => st.includes(b.status)).length;
      out = { ok: true, p, total: bs.length, draft: n(["store_done", "returned"]), returned: n(["returned"]), unsent: n(["draft"]), withStore: n(["with_store"]), overdue: bs.filter(b => b.overdue).length,
        submitted: n(["submitted"]), confirmed: n(["confirmed"]),
        mineDraft: bs.filter(b => b.canEdit && ["store_done", "returned"].includes(b.status)).length,
        b2b: bs.reduce((a, b) => a + (b.b2bPending || 0), 0), issues: bs.reduce((a, b) => a + (b.issues || 0), 0), disputed: bs.reduce((a, b) => a + (b.disputed || 0), 0),
        red: H && H.ok ? H.people.filter(x => x.level === "red").length : null, amber: H && H.ok ? H.people.filter(x => x.level === "amber").length : null };
    } else if (P.ok) out = { ok: true, p: null };
    DASH.data = out; DASH.at = Date.now(); DASH.loading = false;
  }
  function dashCard(el, force) {
    if (!el) return;
    const fresh = DASH.data && Date.now() - DASH.at < 60000 && !force;
    if (!fresh && !DASH.loading) loadDash().then(() => { const n = document.getElementById(el.id); if (n) dashCard(n); });
    const D = DASH.data;
    const head = p => `<div class="section__head"><h2 class="section__title">Chấm công${p ? ` <span class="en">· kỳ ${esc(p.label)}</span>` : ""}</h2>
      <button class="linkbtn" type="button" data-attgo="">Mở chấm công →</button></div>`;
    if (!D) { el.innerHTML = `<div class="card section atdash">${head(null)}<div class="kpis">${"<div class='skeleton' style='height:84px'></div>".repeat(4)}</div></div>`; return; }
    if (!D.ok) { el.innerHTML = ""; return; }
    if (!D.p) { el.innerHTML = `<div class="card section atdash">${head(null)}<p class="hint" style="margin:0">Chưa có dữ liệu máy chấm công.</p></div>`; bindDash(el); return; }
    const c = D.p.cycle || {}, tiles = [];
    const tile = (label, val, sub, go, cls) => tiles.push(`<button type="button" class="kpi atkpi${cls ? " " + cls : ""}" data-attgo="${go}"><div class="kpi__label">${label}</div><div class="kpi__value">${val}</div><div class="kpi__sub">${sub}</div></button>`);
    const isTA = can("ta", "ta_lead"), isHRBP = can("hrbp"), all = can("admin", "manager");
    if (isTA || all) {
      tile("Chờ TA kiểm tra", isTA && role() === "ta" ? D.mineDraft : D.draft, `${D.returned ? `<b>${D.returned}</b> bị HRBP trả lại · ` : ""}${D.issues} dòng cần xem`, "ta", isTA && D.draft ? "kpi--main" : "");
      if (D.unsent) tile("Chưa gửi cửa hàng", D.unsent, "bấm để xem lại và gửi", "draft", isTA ? "atkpi--warn" : "");
      tile("Liền ca chờ xác nhận", D.b2b, D.b2b ? "phải xác nhận / tách trước khi gửi HRBP" : "không có", "ta", D.b2b ? "atkpi--warn" : "");
    }
    tile("Chờ cửa hàng", D.withStore, D.overdue ? `<b>${D.overdue}</b> quá hạn → TA tiếp tục được` : "đang kiểm tra, sửa giờ", D.overdue ? "overdue" : "with_store", D.overdue ? "atkpi--warn" : "");
    tile("Chờ HRBP xác nhận", D.submitted, `${D.draft} còn ở TA · ${D.withStore} ở cửa hàng`, "submitted", isHRBP && D.submitted ? "kpi--main" : "");
    if (isHRBP || all) tile("Đã chốt", `${D.confirmed}/${D.total}`, c.cbDeadline ? `gửi C&B trước <b>${esc(dmyFull(c.cbDeadline))}</b> · trả lương ${esc(dmyFull(c.payDate))}` : "bảng công", "confirmed");
    if (D.red != null) tile("Giờ quy đổi tháng", `<span style="color:var(--err)">${D.red}</span> / <span style="color:var(--warn)">${D.amber}</span>`, "người vượt / sắp chạm giới hạn", "people", D.red ? "atkpi--warn" : "");
    el.innerHTML = `<div class="card section atdash">${head(D.p)}
      ${c.storeDeadline ? `<p class="hint" style="margin:-6px 0 12px">Cửa hàng xác nhận trước <b>${esc(dtLabel(c.storeDeadline))}</b> · kỳ lương ${esc(c.code || "")}</p>` : ""}
      <div class="kpis atdash__kpis">${tiles.join("")}</div></div>`;
    bindDash(el);
  }
  function bindDash(el) {
    el.querySelectorAll("[data-attgo]").forEach(b => b.addEventListener("click", () => {
      const go = b.dataset.attgo, D = DASH.data;
      if (go === "people") { U().go("people"); return; }
      A.filter.status = ["draft", "ta", "confirmed", "with_store", "submitted", "overdue"].includes(go) ? go : ""; A.filter.issues = false; A.filter.q = "";
      if (D && D.p) { A.period = { month: D.p.month, half: D.p.half }; A.batches = null; A.route = "batches"; } else A.route = "periods";
      U().go("att");
    }));
  }

  window.PTR_ATT = { render, openBatch, openList, place, reset, dashCard, loadXlsx };
})();
