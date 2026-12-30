/**
 * ACFC Part-time Request 2.0 — Google-side sync (standalone Apps Script project).
 *
 *  • syncHourly      → stores (Master ▸ Store Info + RRT ▸ Set up), part-timers (PT DB ▸ Processed Data)
 *                      and open full-time requests (RRT Tracking – ACFC 2026 ▸ NEW MASTER) → Supabase
 *  • mirrorNightly   → every slot, Vertical-style, into the Mirror spreadsheet (backup + Timesheet Calculator roster source)
 *  • RRT part-time   → RRT Vertical shifts dated ≥ RRT_FROM → Supabase, every hour until RRT_UNTIL:
 *                      rrtPreview (counts only, saves nothing) → rrtStart (first sync + hourly) → rrtStop
 *                      Requests already edited on the site are never overwritten.
 *  • doPost          → "Đồng bộ ngay" buttons in the site (Admin only, checked against Supabase)
 *
 * Script Properties (Project Settings ▸ Script properties):
 *   SUPABASE_URL     https://<ref>.supabase.co
 *   SUPABASE_SECRET  secret key (sb_secret_…) or legacy service_role key — NEVER put it in the website
 *   MIRROR_ID        created by ptrSetup() if empty
 * Full CCCD, bank info and addresses never leave Google: only MSNV, name, city, phone and CCCD last 4 are sent.
 * From the full-time file only store, position, level, type, dates, SLA and PIC are sent — never Remark, Candidate Name or Staff Code.
 * This project only READS the full-time file; its own scripts (Code.gs, ExportWatchlist.gs) stay untouched.
 */
const PTR = {
  RRT_ID: "1MT3C8WcRjdgzjW1DOQ_E2MyYpV1A_WoxL3CLAi2DS-A",
  MASTER_ID: "1T7Az-WJRSGvkSoRo5LOCMlK01-j-siY1avmBfYQRH18",
  PT_DB_ID: "11QeZXkh_sgtonnondbaPNfD4mreEFBnzDG5RUPi4NX4",
  // Full-time recruitment tracker ▸ NEW MASTER (header row 3, data from row 4). Columns are found by header NAME.
  FT: { id: "1KzdEyGr2R90ZoII_oLp0DfsEsQSHOGtg_91ZcLiCagQ", sheet: "NEW MASTER", headerRow: 3, firstRow: 4,
    statuses: ["Processing"],                                   // which Hiring's Status values count as "đang tuyển"
    required: { status: "Hiring's Status", store: "Store Name", position: "Position Title" },
    optional: { reqId: "Req ID", brand: "Brand", region: "Region", level: "Job Level", type: "Type of Hiring", reqDate: "Req Date",
      open: "Open Date", close: "Std Close Date", sla: "SLA Status", pic: "PIC", first: "First Assign to", reassign: "Reassign to", onboard: "Onboarding Date", cancelAt: "Cancel time", holdAt: "Onhold date" } },
  RRT_FROM: "2026-12-01",                                       // first shift date taken from the RRT
  RRT_UNTIL: "2027-01-01",                                      // last day of the hourly RRT sync; after it the site is the only source
  TZ: "Asia/Ho_Chi_Minh",
  // PT DB ▸ Processed Data (header row 3, data from row 5)
  PEOPLE: { sheet: "Processed Data", headerRow: 3, firstRow: 5,
    msnv: "ID_MSNV", name: "Họ & Tên", phone: "Số điện thoại", cccd: "Số Căn cước Công dân (CCCD)",
    verified: "Xác nhận thông tin", area: "Khu vực làm việc", province: "Tỉnh/ Thành phố", provinceOccurrence: 2,
    verifiedAt: "First verification time" },   // Phase 2: registration day = first scan within N days after this
  VERIFIED: v => v === true || /^(true|yes|x|✓|ok|đã|da |verified|confirmed|xác nhận|xac nhan)/i.test(String(v).trim()),
  DEPT_CODES: ["MKT", "SPJ", "IT", "HR", "OPS", "ECM", "VMD"],
  NORTH: /hà nội|ha noi|hải phòng|hai phong|quảng ninh|quang ninh|bắc ninh|bac ninh|hải dương|hai duong|nam định|nam dinh|thái nguyên|thai nguyen|vĩnh phúc|vinh phuc/i
};

// ============================================================ setup
function ptrSetup() {
  const P = PropertiesService.getScriptProperties();
  ["SUPABASE_URL", "SUPABASE_SECRET"].forEach(k => { if (!P.getProperty(k)) throw new Error("Thiếu Script property " + k); });
  if (!P.getProperty("MIRROR_ID")) {
    const ss = SpreadsheetApp.create("ACFC Part-time Request 2.0 – Mirror (backup)");
    P.setProperty("MIRROR_ID", ss.getId());
    Logger.log("Mirror created: " + ss.getUrl());
  }
  ScriptApp.getProjectTriggers().forEach(t => { if (["syncHourly", "mirrorNightly"].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("syncHourly").timeBased().everyHours(1).create();
  ScriptApp.newTrigger("mirrorNightly").timeBased().atHour(1).everyDays(1).inTimezone(PTR.TZ).create();
  Logger.log("Triggers installed. Mirror: https://docs.google.com/spreadsheets/d/" + P.getProperty("MIRROR_ID"));
}

// ============================================================ Supabase REST
function sb_(method, path, body, headers) {
  const P = PropertiesService.getScriptProperties(), secret = P.getProperty("SUPABASE_SECRET");
  const h = Object.assign({ apikey: secret, "Content-Type": "application/json" }, headers || {});
  if (!/^sb_/.test(secret) && !h.Authorization) h.Authorization = "Bearer " + secret;   // legacy JWT service_role key
  const res = UrlFetchApp.fetch(P.getProperty("SUPABASE_URL") + path, { method, headers: h, payload: body === undefined ? undefined : JSON.stringify(body), muteHttpExceptions: true });
  const code = res.getResponseCode(), txt = res.getContentText();
  if (code >= 300) throw new Error(method + " " + path.split("?")[0] + " → " + code + ": " + txt.slice(0, 400));
  return txt ? JSON.parse(txt) : null;
}
function sbAll_(path, page) {
  page = page || 1000; const out = [];
  for (let off = 0; ; off += page) {
    const rows = sb_("get", path + (path.indexOf("?") >= 0 ? "&" : "?") + "limit=" + page + "&offset=" + off);
    out.push.apply(out, rows); if (rows.length < page) return out;
  }
}
function upsert_(table, rows, conflict) {
  for (let i = 0; i < rows.length; i += 500)
    sb_("post", "/rest/v1/" + table + "?on_conflict=" + conflict, rows.slice(i, i + 500), { Prefer: "resolution=merge-duplicates,return=minimal" });
}
function runLog_(kind, by, fn) {
  const run = sb_("post", "/rest/v1/sync_runs", { kind, requested_by: by || null }, { Prefer: "return=representation" })[0];
  try {
    const msg = fn();
    sb_("patch", "/rest/v1/sync_runs?id=eq." + run.id, { finished_at: new Date().toISOString(), ok: true, message: String(msg).slice(0, 500) }, { Prefer: "return=minimal" });
    return { ok: true, message: msg };
  } catch (e) {
    sb_("patch", "/rest/v1/sync_runs?id=eq." + run.id, { finished_at: new Date().toISOString(), ok: false, message: String(e.message || e).slice(0, 500) }, { Prefer: "return=minimal" });
    return { ok: false, error: String(e.message || e) };
  }
}

// ============================================================ helpers
const norm_ = s => String(s == null ? "" : s).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d").toLowerCase().trim();
const digits_ = v => String(v == null ? "" : v).replace(/\D/g, "");
function normMsnv_(v) { let d = digits_(v); if (d.length === 7 && d[0] === "0") d = d.slice(1); return /^\d{6}$/.test(d) ? d : ""; }
function normPhoneCccd_(phone, cccd) {
  let p = digits_(phone), c = digits_(cccd);
  if (p.length >= 11 && c.length <= 10) { const t = p; p = c; c = t; }            // swapped columns
  if (p.indexOf("84") === 0 && p.length === 11) p = "0" + p.slice(2);
  if (p.length === 9) p = "0" + p;
  if (c.length === 11) c = "0" + c; else if (c.length === 10) c = "00" + c;          // lost leading zeros
  return { phone: p.length === 10 ? p : (p || null), last4: c.length >= 4 ? c.slice(-4) : null };
}
function colIndex_(header, name, occurrence) {
  let seen = 0;
  for (let i = 0; i < header.length; i++) if (norm_(header[i]) === norm_(name) && ++seen === (occurrence || 1)) return i;
  return -1;
}
function regionMap_() {
  const rows = SpreadsheetApp.openById(PTR.MASTER_ID).getSheetByName("Store Info").getRange("B3:I").getValues();
  const prov = {}; rows.forEach(r => { if (r[3] && r[4]) prov[norm_(r[3])] = r[4]; });
  return prov;
}
const regionOf_ = (city, map) => map[norm_(city)] || (PTR.NORTH.test(String(city)) ? "North" : "South");

// ============================================================ stores
function syncStores() {
  const info = SpreadsheetApp.openById(PTR.MASTER_ID).getSheetByName("Store Info").getRange("B3:I").getValues();
  const setup = SpreadsheetApp.openById(PTR.RRT_ID).getSheetByName("Set up").getRange("A2:O").getValues();
  const mall = {}, brandName = {}, setupRows = {};
  setup.forEach(r => {
    // Set up: D = LOCATION NAME (reliable); F/G = Mall Name / Code are shifted against the rows (19/12/2026) → code only when F = D
    if (r[1]) { const loc = String(r[3] || "").trim(), mn = String(r[5] || "").trim();
      mall[norm_(r[1])] = { code: norm_(mn) && norm_(mn) === norm_(loc) ? String(r[6] || "").trim() : "", name: loc }; setupRows[norm_(r[1])] = r; }
    if (r[13] && r[14]) brandName[String(r[14]).trim()] = String(r[13]).trim();
  });
  const out = {}, rmap = regionMap_();
  info.forEach(r => {
    const name = String(r[0] || "").trim().toUpperCase(); if (!name) return;
    const m = mall[norm_(name)] || {};
    out[name] = { name, brand_code: String(r[2] || "").trim(), brand_name: String(r[1] || brandName[String(r[2]).trim()] || "").trim() || null,
      city: String(r[3] || "").trim(), region: r[4] === "North" ? "North" : "South", mall_code: m.code || null, mall_name: String(r[6] || "").trim() || m.name || null,   // Store Info H = LOCATION NAME
      status: String(r[7] || "Open").trim() || "Open", synced_at: new Date().toISOString() };
  });
  Object.keys(setupRows).forEach(k => {                      // stores only in RRT Set up
    const r = setupRows[k], name = String(r[1]).trim().toUpperCase(); if (out[name] || !r[0]) return;
    out[name] = { name, brand_code: String(r[0]).trim(), brand_name: brandName[String(r[0]).trim()] || null, city: String(r[2] || "").trim(),
      region: regionOf_(r[2], rmap), mall_code: (mall[k] || {}).code || null, mall_name: String(r[3] || "").trim() || null, status: "Open", synced_at: new Date().toISOString() };
  });
  const rows = Object.keys(out).map(k => out[k]).filter(s => s.brand_code && s.city);
  upsert_("stores", rows, "name");
  return rows.length + " cửa hàng (" + rows.filter(s => /^closed/i.test(s.status)).length + " đã đóng)";
}

// ============================================================ people (part-timers)
function syncPeople() {
  const C = PTR.PEOPLE, sh = SpreadsheetApp.openById(PTR.PT_DB_ID).getSheetByName(C.sheet);
  const header = sh.getRange(C.headerRow, 1, 1, sh.getLastColumn()).getValues()[0];
  const ix = { msnv: colIndex_(header, C.msnv), name: colIndex_(header, C.name), phone: colIndex_(header, C.phone), cccd: colIndex_(header, C.cccd),
    verified: colIndex_(header, C.verified), area: colIndex_(header, C.area), province: colIndex_(header, C.province, C.provinceOccurrence),
    verifiedAt: colIndex_(header, C.verifiedAt) };
  Object.keys(ix).forEach(k => { if (ix[k] < 0 && k !== "area" && k !== "verifiedAt") throw new Error("PT DB: không thấy cột " + C[k]); });
  const n = sh.getLastRow() - C.firstRow + 1; if (n <= 0) return "0 người";
  const data = sh.getRange(C.firstRow, 1, n, header.length).getValues(), rmap = regionMap_(), byMsnv = {};
  data.forEach(r => {
    const msnv = normMsnv_(r[ix.msnv]); if (!msnv) return;
    const pc = normPhoneCccd_(r[ix.phone], r[ix.cccd]);
    const city = String((ix.area >= 0 && r[ix.area]) || r[ix.province] || "").trim();
    byMsnv[msnv] = { msnv, full_name: String(r[ix.name] || msnv).trim().toUpperCase(), city: city || null, region: city ? regionOf_(city, rmap) : null,
      phone: pc.phone, cccd_last4: pc.last4, verified: PTR.VERIFIED(r[ix.verified]), active: true, synced_at: new Date().toISOString() };
    const va = ix.verifiedAt >= 0 ? r[ix.verifiedAt] : null;
    if (va instanceof Date && !isNaN(va)) byMsnv[msnv].verified_at = va.toISOString();
  });
  const rows = Object.keys(byMsnv).map(k => byMsnv[k]);
  upsert_("people", rows, "msnv");
  // people no longer in the PT DB → inactive (kept for history; imported RRT people without a DB row stay as they are)
  const live = sbAll_("/rest/v1/people?select=msnv&active=eq.true&verified=eq.true"), keep = new Set(rows.map(r => r.msnv));
  const gone = live.map(r => r.msnv).filter(m => !keep.has(m));
  for (let i = 0; i < gone.length; i += 200) sb_("patch", "/rest/v1/people?msnv=in.(" + gone.slice(i, i + 200).join(",") + ")", { active: false }, { Prefer: "return=minimal" });
  return rows.length + " người (" + rows.filter(r => r.verified).length + " đã xác nhận) · " + gone.length + " ngừng";
}

function syncHourly() {
  runLog_("stores", "tự động", syncStores);
  runLog_("people", "tự động", syncPeople);
  runLog_("fulltime", "tự động", syncFullTime);
  if (rrtOn_()) runLog_("rrt", "tự động", syncRRT);
}

// ============================================================ open full-time requests (RRT Tracking – ACFC 2026 ▸ NEW MASTER)
// Replaces the whole ft_open_requests table each run. 1 sheet row = 1 headcount (Req ID is not unique, so rows are counted).
function syncFullTime() {
  const C = PTR.FT, sh = SpreadsheetApp.openById(C.id).getSheetByName(C.sheet);
  if (!sh) throw new Error("File tuyển dụng FT: không thấy tab " + C.sheet);
  const lastCol = sh.getLastColumn(), header = sh.getRange(C.headerRow, 1, 1, lastCol).getValues()[0];
  const ix = {}, missing = [];
  Object.keys(C.required).forEach(k => { ix[k] = colIndex_(header, C.required[k]); if (ix[k] < 0) missing.push(C.required[k]); });
  if (missing.length) throw new Error("NEW MASTER: không thấy cột " + missing.join(", ") + " ở dòng " + C.headerRow + " (đổi tên tiêu đề?)");
  Object.keys(C.optional).forEach(k => { ix[k] = colIndex_(header, C.optional[k]); });
  const n = sh.getLastRow() - C.firstRow + 1;
  const data = n > 0 ? sh.getRange(C.firstRow, 1, n, lastCol).getValues() : [];
  const want = new Set(C.statuses.map(norm_)), txt = (r, k) => ix[k] >= 0 ? String(r[ix[k]] == null ? "" : r[ix[k]]).trim() : "";
  const rows = [];
  data.forEach((r, i) => {
    if (!want.has(norm_(r[ix.status]))) return;
    const store = txt(r, "store").replace(/\s+/g, " ").toUpperCase(); if (!store) return;
    rows.push({ store, src_row: C.firstRow + i, req_id: txt(r, "reqId") || null, brand: txt(r, "brand") || null, region: txt(r, "region") || null,
      position: txt(r, "position") || "(không rõ vị trí)", job_level: txt(r, "level") || null, hiring_type: txt(r, "type") || null,
      req_date: ftDate_(ix.reqDate >= 0 ? r[ix.reqDate] : ""), open_date: ftDate_(ix.open >= 0 ? r[ix.open] : ""),
      std_close_date: ftDate_(ix.close >= 0 ? r[ix.close] : ""), sla: txt(r, "sla") || null,
      pic: txt(r, "pic") || txt(r, "reassign") || txt(r, "first") || null });
  });
  const res = sb_("post", "/rest/v1/rpc/pt_ft_replace", { rows });
  // new hires for the headcount page: counts per store, position and date only, never a name
  const KIND = { "onboarded": "done", "transfer": "done", "accept offer": "accept" }, day = n => Utilities.formatDate(new Date(Date.now() + n * 864e5), PTR.TZ, "yyyy-MM-dd"), hired = [];
  data.forEach(r => {
    const kind = KIND[norm_(r[ix.status])], store = txt(r, "store"); if (!kind || !store || ix.onboard < 0) return;
    const on = ftDate_(r[ix.onboard]);
    if (kind === "done" ? !on || on < day(-120) : on && on < day(-45)) return;      // no date or too old: can't be placed after the C&B file
    hired.push({ store, position: txt(r, "position"), kind, on_date: on });
  });
  sb_("post", "/rest/v1/rpc/pt_hc_hired_replace", { rows: hired });
  // Cancel and On hold: the database works out since when (store, position, request ID and dates only)
  const OFF = { "cancel": "cancel", "cancelled": "cancel", "on hold": "hold", "onhold": "hold" }, off = [];
  data.forEach(r => {
    const kind = OFF[norm_(r[ix.status])], store = txt(r, "store"), id = txt(r, "reqId"); if (!kind || !store || !id) return;
    const at = kind === "cancel" ? ix.cancelAt : ix.holdAt;
    off.push({ req_id: id, kind, store, position: txt(r, "position"), req_date: ftDate_(ix.reqDate >= 0 ? r[ix.reqDate] : ""), on_date: at >= 0 ? ftDate_(r[at]) : null });
  });
  if (off.length) sb_("post", "/rest/v1/rpc/pt_ft_status_replace", { rows: off });
  const miss = res.unmatched || [];
  return res.rows + " FT đang tuyển · " + res.matched + " khớp cửa hàng" + (miss.length ? " · không khớp: " + miss.slice(0, 8).join(", ") + (miss.length > 8 ? "…" : "") : "");
}
// Date cell → "yyyy-MM-dd" (accepts real dates, "dd/MM/yyyy" and "dd / Mon / yyyy"); anything else → null
function ftDate_(v) {
  if (v instanceof Date && !isNaN(v)) return Utilities.formatDate(v, PTR.TZ, "yyyy-MM-dd");
  const s = String(v == null ? "" : v).trim(); if (!s) return null;
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  if (m) return m[3] + "-" + m[2].padStart(2, "0") + "-" + m[1].padStart(2, "0");
  const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  m = /^(\d{1,2})\s*\/\s*([a-z]{3})[a-z]*\s*\/\s*(\d{4})$/i.exec(s);
  if (m && MON[m[2].toLowerCase()]) return m[3] + "-" + String(MON[m[2].toLowerCase()]).padStart(2, "0") + "-" + m[1].padStart(2, "0");
  return null;
}

// ============================================================ nightly mirror (backup + roster source)
const MIRROR_HEAD = ["#", "Request Date", "Request ID", "Brand", "City", "Store", "Start", "End", "Date", "Note", "Status", "Request Code", "Last Update", "Ca làm",
  "Candidate Name", "SDT", "CCCD", "MSNV", "Assigned Time", "TA Incharge", "Sent?", "Region",
  "Ticket", "Loại", "Trạng thái ticket", "Lý do", "Gấp", "Lý do gấp", "Vị trí", "Sự kiện", "Pool cửa hàng", "Người yêu cầu", "Nhập bù (email)", "Lý do hủy",
  "FT đang tuyển (lúc gửi)"];
function mirrorNightly() { return runLog_("mirror", "tự động", mirrorAll_); }
function mirrorAll_() {
  const P = PropertiesService.getScriptProperties(), ss = SpreadsheetApp.openById(P.getProperty("MIRROR_ID"));
  const rows = sbAll_("/rest/v1/mirror_slots?select=*&order=work_date,ticket_id,seq");
  // full CCCD is joined here, on the Google side, from the PT DB
  const cccd = {}; try {
    const C = PTR.PEOPLE, sh = SpreadsheetApp.openById(PTR.PT_DB_ID).getSheetByName(C.sheet), header = sh.getRange(C.headerRow, 1, 1, sh.getLastColumn()).getValues()[0];
    const im = colIndex_(header, C.msnv), ic = colIndex_(header, C.cccd), ip = colIndex_(header, C.phone), n = sh.getLastRow() - C.firstRow + 1;
    if (n > 0) sh.getRange(C.firstRow, 1, n, header.length).getValues().forEach(r => { const m = normMsnv_(r[im]); if (m) { const d = digits_(r[ic]); cccd[m] = d.length === 11 ? "0" + d : d.length === 10 ? "00" + d : d; } });
  } catch (e) { /* mirror still works without CCCD */ }
  const STATUS = { filled: "Filled", open: "Open", cancelled: "Cancelled" };
  const out = rows.map((r, i) => {
    const d = r.work_date.split("-"), date = d[2] + "/" + d[1] + "/" + d[0];
    return [i + 1, r.request_date, r.request_id, r.brand, r.city, r.store, r.std_start, r.std_end, date, (r.reason ? "[" + r.reason + "] " : "") + (r.note || ""),
      STATUS[r.slot_status] || r.slot_status, r.request_code, r.last_update, r.std_start.replace(":", "") + "_" + r.std_end.replace(":", ""),
      r.full_name || "", r.phone || "", r.msnv ? (cccd[r.msnv] || "") : "", r.msnv || "", r.assigned_time || "", r.ta_incharge || "", "", r.region,
      r.ticket_code, r.ticket_type, r.ticket_status, r.reason || "", r.urgent ? "GẤP" : "", r.urgent_reason || "", r.position || "", r.event_name || "",
      r.pool_stores || "", r.requester_label || "", r.backdate ? (r.backdate_ref || "x") : "", r.cancel_reason || "",
      r.ft_at_submit === null || r.ft_at_submit === undefined ? "" : r.ft_at_submit];
  });
  writeTab_(ss, "[Master] Request Part-time - Vertical", MIRROR_HEAD, out, 4);
  // raw backups of the small tables
  [["tickets", "*", "id"], ["ticket_days", "*", "ticket_id,work_date"], ["responsibilities", "*", "id"], ["events", "*", "id"], ["reasons", "*", "id"], ["settings", "*", "key"],
   ["profiles", "id,username,display_name,role,requester_kind,store_id,dept_code,region,lead_id,active,last_login_at", "username"], ["stores", "*", "name"]].forEach(([t, sel, ord]) => {
    const data = sbAll_("/rest/v1/" + t + "?select=" + sel + "&order=" + ord);
    const head = data.length ? Object.keys(data[0]) : ["(trống)"];
    writeTab_(ss, "_bk_" + t, head, data.map(o => head.map(k => o[k] === null || o[k] === undefined ? "" : typeof o[k] === "object" ? JSON.stringify(o[k]) : o[k])), 1);
  });
  const info = ss.getSheetByName("README") || ss.insertSheet("README", 0);
  info.getRange("A1:B4").setValues([["ACFC Part-time Request 2.0 – Mirror", ""], ["Cập nhật", Utilities.formatDate(new Date(), PTR.TZ, "dd/MM/yyyy HH:mm")],
    ["Nguồn", "Supabase (chỉ đọc). Không sửa dữ liệu ở đây — sửa trên website."], ["Bảo mật", "Có SĐT + CCCD đầy đủ: chỉ chia sẻ cho HR / C&B."]]);
  return out.length + " slot · sao lưu " + Utilities.formatDate(new Date(), PTR.TZ, "dd/MM HH:mm");
}
function writeTab_(ss, name, head, rows, headerRow) {
  const sh = ss.getSheetByName(name) || ss.insertSheet(name);
  sh.clearContents();
  if (headerRow > 1) sh.getRange(1, 1).setValue("Mirror · " + Utilities.formatDate(new Date(), PTR.TZ, "dd/MM/yyyy HH:mm") + " · dữ liệu từ Part-time Request 2.0");
  sh.getRange(headerRow, 1, 1, head.length).setValues([head]).setFontWeight("bold");
  if (rows.length) {
    if (sh.getMaxRows() < headerRow + rows.length) sh.insertRowsAfter(sh.getMaxRows(), headerRow + rows.length - sh.getMaxRows());
    sh.getRange(headerRow + 1, 1, rows.length, head.length).setNumberFormat("@").setValues(rows);
  }
  sh.setFrozenRows(headerRow);
}

// ============================================================ part-time requests and shifts from the RRT Vertical
function rrtOn_() {
  return PropertiesService.getScriptProperties().getProperty("RRT_SYNC") === "on" && Utilities.formatDate(new Date(), PTR.TZ, "yyyy-MM-dd") <= PTR.RRT_UNTIL;
}
function rrtPreview() { const r = readRRT_(); Logger.log(JSON.stringify(r.summary, null, 1)); return r.summary; }
function rrtStart() {
  const r = runLog_("rrt", "Admin (Apps Script)", syncRRT); Logger.log(JSON.stringify(r));
  if (r.ok) { PropertiesService.getScriptProperties().setProperty("RRT_SYNC", "on"); Logger.log("Hourly RRT sync is on until " + PTR.RRT_UNTIL); }
  return r;
}
function rrtStop() { PropertiesService.getScriptProperties().setProperty("RRT_SYNC", "off"); Logger.log("Hourly RRT sync is off."); }
function syncRRT() {
  const tickets = readRRT_().tickets, res = { created: 0, updated: 0, same: 0, kept: 0, removed: 0, errors: [] };
  if (!tickets.length) throw new Error("RRT: không đọc được ca nào từ " + PTR.RRT_FROM);
  for (let i = 0; i < tickets.length; i += 40) {
    const payload = { tickets: tickets.slice(i, i + 40) };
    if (i + 40 >= tickets.length) { payload.all_keys = tickets.map(t => t.legacy_code + "|" + t.store + "|" + t.month); payload.from = PTR.RRT_FROM; }
    const r = sb_("post", "/rest/v1/rpc/pt_rrt_sync", { payload });
    ["created", "updated", "same", "kept", "removed"].forEach(k => { res[k] += r[k] || 0; }); res.errors = res.errors.concat(r.errors || []);
  }
  return res.created + " yêu cầu mới · " + res.updated + " cập nhật · " + res.same + " không đổi" + (res.kept ? " · " + res.kept + " giữ nguyên (đã sửa trên web)" : "") +
    (res.removed ? " · " + res.removed + " đã xóa trên RRT" : "") +
    (res.errors.length ? " · " + res.errors.length + " lỗi: " + res.errors.slice(0, 4).map(e => (e.code ? e.code + ": " : "") + e.error).join("; ") : "");
}
function readRRT_() {
  const sh = SpreadsheetApp.openById(PTR.RRT_ID).getSheetByName("[Master] Request Part-time - Vertical");
  if (!sh) throw new Error("RRT: không thấy tab [Master] Request Part-time - Vertical");
  const n = sh.getLastRow() - 4, rows = n > 0 ? sh.getRange(5, 1, n, 22).getDisplayValues() : [];
  const groups = {}; let skipped = 0;
  rows.forEach(r => {
    const dm = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(r[8]).trim()); if (!dm) return;
    const iso = dm[3] + "-" + dm[2] + "-" + dm[1]; if (iso < PTR.RRT_FROM) { skipped++; return; }
    const code = String(r[11]).trim(), store = String(r[5]).trim().toUpperCase(); if (!code || !store) return;
    const brand = String(r[3]).trim(), key = code + "|" + store + "|" + iso.slice(0, 7);
    const note = String(r[9] || ""), m = note.match(/^\[([^\]]+)\]\s*([\s\S]*)$/);
    const g = groups[key] || (groups[key] = { legacy_code: code, month: iso.slice(0, 4) + iso.slice(5, 7), store, brand,
      type: brand === "AUD" ? "audit" : PTR.DEPT_CODES.indexOf(brand) >= 0 ? "marketing" : "store",
      position: brand === "AUD" ? "Audit Staff" : PTR.DEPT_CODES.indexOf(brand) >= 0 ? "Event Staff" : "Part-time Sales Staff",
      start: String(r[6]).trim(), end: String(r[7]).trim(), reason: m ? m[1] : "", note: m ? m[2] : note, by: brand, created_at: toIso_(r[1]), days: {} });
    const seqM = /_(\d{1,3})$/.exec(String(r[2]).trim());
    const st = /fill/i.test(r[10]) ? "filled" : /cancel/i.test(r[10]) ? "cancelled" : "open";
    (g.days[iso] = g.days[iso] || []).push({ seq: seqM ? Number(seqM[1]) : g.days[iso] ? g.days[iso].length + 1 : 1, status: st, legacy_id: String(r[2]).trim(),
      msnv: normMsnv_(r[17]), name: String(r[14] || "").trim().toUpperCase(), ta: String(r[19] || "").trim(), assigned_at: toIso_(r[18]) });
  });
  const tickets = Object.keys(groups).map(k => {
    const g = groups[k];
    if (g.start === g.end) { g.start = "08:00"; g.end = "22:00"; g.note = (g.note ? g.note + " · " : "") + "Không cố định giờ (RRT 0000_0000)"; }
    g.days = Object.keys(g.days).sort().map(d => {
      const used = {}; const slots = g.days[d].map(s => { while (used[s.seq]) s.seq++; used[s.seq] = 1; return s; });
      return { date: d, slots };
    });
    return g;
  });
  const all = [].concat.apply([], tickets.map(t => [].concat.apply([], t.days.map(d => d.slots.map(x => x.status === "filled" && !x.msnv ? "filledWithoutMSNV" : x.status)))));
  const count = k => all.filter(x => x === k).length;
  return { tickets, summary: { from: PTR.RRT_FROM, requests: tickets.length, shifts: all.length, filled: count("filled"), open: count("open"), cancelled: count("cancelled"),
    filledWithoutMSNV: count("filledWithoutMSNV"), stores: Object.keys(tickets.reduce((a, t) => { a[t.store] = 1; return a; }, {})).length, olderRowsSkipped: skipped } };
}
function toIso_(v) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(String(v || "").trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}T${(m[4] || "00").padStart(2, "0")}:${m[5] || "00"}:00+07:00` : null;
}

// ============================================================ "Đồng bộ ngay" from the website (Admin only)
function doPost(e) {
  let b = {}; try { b = JSON.parse(e.postData.contents); } catch (x) { return out_({ ok: false, error: "Dữ liệu không hợp lệ." }); }
  try {
    const P = PropertiesService.getScriptProperties();
    const u = UrlFetchApp.fetch(P.getProperty("SUPABASE_URL") + "/auth/v1/user", { headers: { apikey: P.getProperty("SUPABASE_SECRET"), Authorization: "Bearer " + b.token }, muteHttpExceptions: true });
    if (u.getResponseCode() !== 200) return out_({ ok: false, error: "Phiên đăng nhập không hợp lệ, vui lòng đăng nhập lại." });
    const who = sb_("post", "/rest/v1/rpc/pt_sync_whoami", { uid: JSON.parse(u.getContentText()).id });
    if (!who || who.role !== "admin" || !who.active) return out_({ ok: false, error: "Chỉ Admin mới chạy đồng bộ." });
    const fn = { people: syncPeople, stores: syncStores, fulltime: syncFullTime, mirror: mirrorAll_, rrt: syncRRT }[b.kind];
    if (!fn) return out_({ ok: false, error: "Không rõ loại đồng bộ." });
    const lock = LockService.getScriptLock(); if (!lock.tryLock(20000)) return out_({ ok: false, error: "Đang có một lần đồng bộ khác chạy, thử lại sau 1 phút." });
    try { const r = runLog_(b.kind, who.name, fn); return out_(r.ok ? { ok: true, message: r.message } : r); } finally { lock.releaseLock(); }
  } catch (x) { return out_({ ok: false, error: String(x.message || x) }); }
}
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
