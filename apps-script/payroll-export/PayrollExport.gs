/**
 * PayrollExport.gs — Part-time Request 2.0 · Bảng lương (C&B Excel export)
 *
 * The website's Bảng lương tab POSTs {action:"export", token, cycle, version} here.
 * This script:
 *   1. checks the caller's login with Supabase Auth (the role check happens in pt_att_export_data),
 *   2. reads the CONFIRMED timesheet lines of the pay cycle from Supabase (secret key, Script properties only),
 *   3. joins them with PT DB ▸ Processed Data (phone, CCCD, email, bank) — these never go to Supabase or the website's data,
 *   4. builds the .xlsx (sheet "Theo người" + sheet "Theo cửa hàng" without CCCD/bank), saves a copy in the C&B Export folder,
 *   5. logs the export in Supabase and returns the file to the browser.
 *
 * SETUP (standalone Apps Script project, owned by communication.acfc@gmail.com):
 *   Project Settings ▸ Script properties:
 *     SUPABASE_URL      https://<ref>.supabase.co        (staging: the TEST project; at go-live: the live project)
 *     SUPABASE_SECRET   sb_secret_…  (or legacy service_role key) — NEVER put it in the website, chat or GitHub
 *     PTDB_ID           optional, default = PT DB 11QeZXkh…
 *     EXPORT_FOLDER_ID  optional, default = "C&B Export" 1ThiG0Wu…
 *   Run testSetup() once from the editor (grants permissions, checks everything, logs counts only).
 *   Deploy ▸ New deployment ▸ Web app · Execute as: Me · Who has access: Anyone.
 *   Paste the /exec URL into the website: Admin ▸ Lương & chấm công ▸ Cài đặt ▸ Apps Script xuất Excel.
 *   After changing this code: Deploy ▸ Manage deployments ▸ ✏ ▸ Version: New version (the URL stays the same).
 */

const PE = {
  PTDB_ID: "11QeZXkh_sgtonnondbaPNfD4mreEFBnzDG5RUPi4NX4",
  PTDB_TAB: "Processed Data",
  PTDB_FIRST_ROW: 5,                    // header on row 3, data from row 5
  FOLDER_ID: "1ThiG0WuYo2Tn8xDp9IAsclZ4nK8NCvwf",
  // 1-based columns in Processed Data: E MSNV, G Họ & Tên, H phone, I CCCD, N email, U bank, V account number, W account name
  COL: { msnv: 5, name: 7, phone: 8, cccd: 9, email: 14, bank: 21, account: 22, accountName: 23 },
  HEAD_BG: "#89182C", HEAD_FG: "#FFFFFF", FLAG_BG: "#FDE2E1", TOTAL_BG: "#F6EEEA"
};

// ============================================================ web app
function doPost(e) {
  let b = {};
  try { b = JSON.parse(e.postData.contents); } catch (x) { return peOut_({ ok: false, error: "Dữ liệu gửi lên không hợp lệ." }); }
  if (b.action !== "export") return peOut_({ ok: false, error: "Không rõ thao tác." });
  try {
    const P = PropertiesService.getScriptProperties();
    peCheckProps_(P);
    if (!b.token) return peOut_({ ok: false, error: "Phiên đăng nhập không hợp lệ, vui lòng đăng nhập lại." });
    const u = UrlFetchApp.fetch(P.getProperty("SUPABASE_URL") + "/auth/v1/user",
      { headers: { apikey: P.getProperty("SUPABASE_SECRET"), Authorization: "Bearer " + b.token }, muteHttpExceptions: true });
    if (u.getResponseCode() !== 200) return peOut_({ ok: false, error: "Phiên đăng nhập không hợp lệ, vui lòng đăng nhập lại." });
    const uid = JSON.parse(u.getContentText()).id;
    const cycle = Number(b.cycle);
    if (!uid || !cycle) return peOut_({ ok: false, error: "Thiếu kỳ lương." });
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(30000)) return peOut_({ ok: false, error: "Đang có một lần tải bảng lương khác, vui lòng thử lại sau ít phút." });
    try { return peOut_(peExport_(uid, cycle, b.version === "actual" ? "actual" : "within")); }
    finally { lock.releaseLock(); }
  } catch (x) {
    console.error(x);
    return peOut_({ ok: false, error: String((x && x.message) || x) });
  }
}

function doGet() {   // health check: open the /exec URL in a browser
  const P = PropertiesService.getScriptProperties();
  return peOut_({ ok: true, service: "PTR payroll export", configured: !!(P.getProperty("SUPABASE_URL") && P.getProperty("SUPABASE_SECRET")) });
}

function peExport_(uid, cycle, version) {
  const data = peSb_("post", "/rest/v1/rpc/pt_att_export_data", { uid: uid, cycle: cycle, version: version });
  if (!data || !data.ok) throw new Error((data && data.error) || "Không lấy được dữ liệu bảng lương.");
  if (!data.people || !data.people.length) return { ok: false, error: "Kỳ lương này chưa có bảng công nào đã chốt (HRBP xác nhận) nên chưa có gì để xuất." };

  const emp = peReadEmployees_();
  const built = peBuild_(data, emp.map, peNow_());
  const P = PropertiesService.getScriptProperties();
  const ss = SpreadsheetApp.create(built.fileBase + " (tạm)");
  try {
    peWrite_(ss, built);
    SpreadsheetApp.flush();
    const blob = peXlsx_(ss.getId(), built.fileName);
    const copy = DriveApp.getFolderById(P.getProperty("EXPORT_FOLDER_ID") || PE.FOLDER_ID).createFile(blob);
    try { peSb_("post", "/rest/v1/rpc/pt_att_export_file", { export: data.exportId, file_id: copy.getId(), people: built.people, missing: built.missing }); }
    catch (x) { console.warn("export log: " + x); }     // the file is already made; a failed log line must not block the download
    return { ok: true, base64: Utilities.base64Encode(blob.getBytes()), fileName: built.fileName, people: built.people, missing: built.missing };
  } finally {
    try { DriveApp.getFileById(ss.getId()).setTrashed(true); } catch (x) { console.warn("temp sheet: " + x); }
  }
}

// ============================================================ Google side
function peReadEmployees_() {
  const P = PropertiesService.getScriptProperties();
  const sh = SpreadsheetApp.openById(P.getProperty("PTDB_ID") || PE.PTDB_ID).getSheetByName(PE.PTDB_TAB);
  if (!sh) throw new Error("Không tìm thấy tab \"" + PE.PTDB_TAB + "\" trong PT DB.");
  const n = sh.getLastRow() - PE.PTDB_FIRST_ROW + 1;
  const rows = n > 0 ? sh.getRange(PE.PTDB_FIRST_ROW, 1, n, PE.COL.accountName).getValues() : [];
  return peEmployees_(rows);
}

function peWrite_(ss, built) {
  const first = ss.getSheets()[0];
  built.sheets.forEach(function (spec, i) {
    const sh = i === 0 ? first.setName(spec.name) : ss.insertSheet(spec.name);
    const nc = spec.header.length, nr = spec.rows.length;
    sh.getRange(1, 1).setValue(spec.title).setFontWeight("bold").setFontSize(12);
    sh.getRange(2, 1, 1, nc).setValues([spec.header]).setFontWeight("bold").setBackground(PE.HEAD_BG).setFontColor(PE.HEAD_FG).setWrap(true).setVerticalAlignment("middle");
    if (nr) {
      spec.textCols.forEach(function (c) { sh.getRange(3, c + 1, nr, 1).setNumberFormat("@"); });   // keep leading zeros
      const body = sh.getRange(3, 1, nr, nc);
      body.setValues(spec.rows);
      spec.hourCols.forEach(function (c) { sh.getRange(3, c + 1, nr, 1).setNumberFormat("0.##"); });
      spec.moneyCols.forEach(function (c) { sh.getRange(3, c + 1, nr, 1).setNumberFormat("#,##0"); });
      body.setBackgrounds(spec.bg);
      spec.boldRows.forEach(function (r) { sh.getRange(3 + r, 1, 1, nc).setFontWeight("bold"); });
    }
    sh.setFrozenRows(2);
    sh.setFrozenColumns(spec.freezeCols);
    sh.setRowHeight(2, 36);
    sh.autoResizeColumns(1, nc);
  });
}

function peXlsx_(id, fileName) {
  const r = UrlFetchApp.fetch("https://docs.google.com/spreadsheets/d/" + id + "/export?format=xlsx",
    { headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error("Không tạo được file Excel (mã " + r.getResponseCode() + ").");
  return r.getBlob().setName(fileName);
}

function peSb_(method, path, body) {
  const P = PropertiesService.getScriptProperties(), secret = P.getProperty("SUPABASE_SECRET");
  const h = { apikey: secret, "Content-Type": "application/json" };
  if (!/^sb_/.test(secret)) h.Authorization = "Bearer " + secret;      // legacy JWT service_role key
  const res = UrlFetchApp.fetch(P.getProperty("SUPABASE_URL") + path,
    { method: method, headers: h, payload: body === undefined ? undefined : JSON.stringify(body), muteHttpExceptions: true });
  const code = res.getResponseCode(), text = res.getContentText();
  let j = null; try { j = text ? JSON.parse(text) : null; } catch (x) { /* not JSON */ }
  if (code >= 300) throw new Error((j && (j.message || j.error)) || ("Supabase lỗi " + code));
  return j;
}

function peCheckProps_(P) {
  ["SUPABASE_URL", "SUPABASE_SECRET"].forEach(function (k) { if (!P.getProperty(k)) throw new Error("Apps Script chưa có Script property " + k + "."); });
}

function peOut_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function peNow_() { return Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd HH:mm"); }

/** Run once from the editor: grants permissions and checks the setup. Logs counts only, never personal data. */
function testSetup() {
  const P = PropertiesService.getScriptProperties();
  peCheckProps_(P);
  Logger.log("Supabase: " + P.getProperty("SUPABASE_URL"));
  peSb_("get", "/rest/v1/att_exports?select=id&limit=1");
  Logger.log("✓ Secret key works (đọc được att_exports).");
  const emp = peReadEmployees_();
  Logger.log("✓ PT DB ▸ " + PE.PTDB_TAB + ": " + emp.count + " người có MSNV" + (emp.dupes ? " (" + emp.dupes + " MSNV trùng, lấy dòng đầu)" : "") + ".");
  const folder = DriveApp.getFolderById(P.getProperty("EXPORT_FOLDER_ID") || PE.FOLDER_ID);
  Logger.log("✓ Thư mục lưu bản sao: \"" + folder.getName() + "\".");
  const tmp = SpreadsheetApp.create("PTR export test (xoá được)");
  peXlsx_(tmp.getId(), "test.xlsx");
  DriveApp.getFileById(tmp.getId()).setTrashed(true);
  Logger.log("✓ Tạo và xuất Excel được. Sẵn sàng Deploy ▸ Web app.");
}

// ============================================================ pure helpers (no Google services — unit-tested outside Apps Script)
function peDigits_(v) { return String(v == null ? "" : v).replace(/\D/g, ""); }

function peText_(v) {    // a cell value as text; whole numbers without ".0" or exponent
  if (v == null) return "";
  if (typeof v === "number") return Number.isInteger(v) ? v.toFixed(0) : String(v);
  return String(v).trim();
}

function peMsnv_(v) { const d = peDigits_(peText_(v)); return d ? d.replace(/^0+(?=\d{6})/, "").padStart(6, "0") : ""; }

function pePhone_(v) {
  let d = peDigits_(peText_(v));
  if (!d) return { v: "", bad: false, note: "" };
  if (d.length === 11 && d.indexOf("84") === 0) d = "0" + d.slice(2);
  else if (d.length === 9) d = "0" + d;
  return { v: d, bad: !/^0\d{9}$/.test(d), note: /^0\d{9}$/.test(d) ? "" : "SĐT không đúng 10 số" };
}

function peCccd_(v) {
  let d = peDigits_(peText_(v));
  if (!d) return { v: "", bad: true, note: "Thiếu CCCD" };
  if (d.length === 11) return { v: "0" + d, bad: true, note: "CCCD 11 số, đã thêm 0 ở đầu" };
  return { v: d, bad: d.length !== 12, note: d.length === 12 ? "" : "CCCD không đủ 12 số" };
}

function peAccount_(v) {
  const raw = peText_(v);
  if (!raw) return { v: "", bad: true, note: "Thiếu số tài khoản" };
  const s = raw.replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, "")       // invisible characters
               .replace(/#/g, "")
               .replace(/(^|\s)(s[ốo]\s*)?(stk|tk)\s*[:.]?/ig, " ")    // "STK:", "Số TK", "TK."
               .replace(/\s+/g, "");
  return { v: s, bad: !/^\d+$/.test(s), note: /^\d+$/.test(s) ? "" : "Số TK có ký tự lạ, kiểm tra lại" };
}

function peEmployees_(rows) {    // Processed Data rows → { map: msnv → record, count, dupes }
  const C = PE.COL, map = {};
  let dupes = 0;
  rows.forEach(function (r) {
    const m = peMsnv_(r[C.msnv - 1]);
    if (!m) return;
    if (map[m]) { dupes++; return; }
    map[m] = { name: peText_(r[C.name - 1]), phone: r[C.phone - 1], cccd: r[C.cccd - 1], email: peText_(r[C.email - 1]),
               bank: peText_(r[C.bank - 1]), account: r[C.account - 1], accountName: peText_(r[C.accountName - 1]) };
  });
  return { map: map, count: Object.keys(map).length, dupes: dupes };
}

function peNum_(v) { const n = Number(v); return isFinite(n) ? Math.round(n * 100) / 100 : 0; }

function peDmy_(iso) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || "")); return m ? m[3] + "/" + m[2] + "/" + m[1] : ""; }

/** data = pt_att_export_data result; emp = peEmployees_().map; now = "yyyy-MM-dd HH:mm". Returns everything peWrite_ needs. */
function peBuild_(data, emp, now) {
  const c = data.cycle || {}, within = data.version !== "actual";
  const verLabel = within ? "Trong ca (chính thức)" : "Thực tế";
  const stamp = String(now).replace(/[-: ]/g, "").slice(0, 12);
  const fileBase = "Bang-luong-PT_" + String(c.code || "ky").replace(/[^\w.-]+/g, "-") + "_" + (within ? "trong-ca" : "thuc-te") + "_" + stamp.slice(0, 8) + "-" + stamp.slice(8);
  const title = "Bảng lương part-time · kỳ " + (c.code || "") + (c.payDate ? " · trả lương " + peDmy_(c.payDate) : "") + " · giờ " + verLabel + " · xuất lúc " + now;
  const HOURS = ["Giờ ngày thường", "Giờ đêm thường", "Giờ ngày lễ", "Giờ đêm lễ", "Tổng giờ", "Giờ quy đổi"];

  // ---- sheet 1: one line per person
  const h1 = ["MSNV", "Họ tên", "SĐT", "Email", "CCCD", "Ngân hàng", "Số TK", "Tên TK"].concat(HOURS, ["Phụ cấp ca đêm (VND)", "Tạm tính (VND)", "Đã trả kỳ 1 (VND)", "Ghi chú"]);
  const rows1 = [], bg1 = [], tot = { rd: 0, rn: 0, hd: 0, hn: 0, total: 0, conv: 0, allow: 0, pay: 0, early: 0 };
  let missing = 0;
  data.people.forEach(function (p) {
    const e = emp[peMsnv_(p.msnv)], flag = {}, notes = [];
    let phone = "", email = "", cccd = "", bank = "", acct = "", acctName = "";
    if (!e) {
      notes.push("Không có trong PT DB ▸ Processed Data");
      [2, 3, 4, 5, 6, 7].forEach(function (i) { flag[i] = true; });
    } else {
      const ph = pePhone_(e.phone), cc = peCccd_(e.cccd), ac = peAccount_(e.account);
      phone = ph.v; email = e.email; cccd = cc.v; bank = e.bank; acct = ac.v; acctName = e.accountName;
      if (ph.bad || !ph.v) { flag[2] = true; notes.push(ph.v ? ph.note : "Thiếu SĐT"); }
      if (cc.bad) { flag[4] = true; notes.push(cc.note); }
      if (!bank) { flag[5] = true; notes.push("Thiếu ngân hàng"); }
      if (ac.bad) { flag[6] = true; notes.push(ac.note); }
      if (!acctName) { flag[7] = true; notes.push("Thiếu tên tài khoản"); }
    }
    if (Object.keys(flag).length) missing++;
    const v = { rd: peNum_(p.rd), rn: peNum_(p.rn), hd: peNum_(p.hd), hn: peNum_(p.hn), total: peNum_(p.total), conv: peNum_(p.conv), allow: Math.round(Number(p.allow) || 0), pay: Math.round(Number(p.pay) || 0), early: Math.round(Number(p.paidEarly) || 0) };
    Object.keys(tot).forEach(function (k) { tot[k] += v[k]; });
    const row = [peMsnv_(p.msnv), p.name || (e && e.name) || "", phone, email, cccd, bank, acct, acctName,
                 v.rd, v.rn, v.hd, v.hn, v.total, v.conv, v.allow, v.pay, v.early, notes.join("; ")];
    rows1.push(row);
    bg1.push(row.map(function (_, i) { return flag[i] ? PE.FLAG_BG : null; }));
  });
  rows1.push(["", "Tổng (" + data.people.length + " người)", "", "", "", "", "", "",
              peNum_(tot.rd), peNum_(tot.rn), peNum_(tot.hd), peNum_(tot.hn), peNum_(tot.total), peNum_(tot.conv), tot.allow, tot.pay, tot.early, ""]);
  bg1.push(h1.map(function () { return PE.TOTAL_BG; }));

  // ---- sheet 2: per store / unit (no CCCD, no bank details), with a subtotal per store
  const h2 = ["Cửa hàng / đơn vị", "MSNV", "Họ tên"].concat(HOURS, ["Phụ cấp ca đêm (VND)", "Tạm tính (VND)"]);
  const rows2 = [], bg2 = [], bold2 = [], groups = {}, order = [];
  (data.stores || []).forEach(function (s) { if (!groups[s.place]) { groups[s.place] = []; order.push(s.place); } groups[s.place].push(s); });
  const grand = { rd: 0, rn: 0, hd: 0, hn: 0, total: 0, conv: 0, allow: 0, pay: 0 };
  order.forEach(function (place) {
    const sub = { rd: 0, rn: 0, hd: 0, hn: 0, total: 0, conv: 0, allow: 0, pay: 0 };
    groups[place].forEach(function (s) {
      const v = { rd: peNum_(s.rd), rn: peNum_(s.rn), hd: peNum_(s.hd), hn: peNum_(s.hn), total: peNum_(s.total), conv: peNum_(s.conv), allow: Math.round(Number(s.allow) || 0), pay: Math.round(Number(s.pay) || 0) };
      Object.keys(sub).forEach(function (k) { sub[k] += v[k]; });
      const e = emp[peMsnv_(s.msnv)];
      rows2.push([place, peMsnv_(s.msnv), s.name || (e && e.name) || "", v.rd, v.rn, v.hd, v.hn, v.total, v.conv, v.allow, v.pay]);
      bg2.push(h2.map(function () { return null; }));
    });
    Object.keys(grand).forEach(function (k) { grand[k] += sub[k]; });
    bold2.push(rows2.length);
    rows2.push(["Cộng " + place, "", groups[place].length + " người", peNum_(sub.rd), peNum_(sub.rn), peNum_(sub.hd), peNum_(sub.hn), peNum_(sub.total), peNum_(sub.conv), sub.allow, sub.pay]);
    bg2.push(h2.map(function () { return PE.TOTAL_BG; }));
  });
  bold2.push(rows2.length);
  rows2.push(["Tổng cộng", "", "", peNum_(grand.rd), peNum_(grand.rn), peNum_(grand.hd), peNum_(grand.hn), peNum_(grand.total), peNum_(grand.conv), grand.allow, grand.pay]);
  bg2.push(h2.map(function () { return PE.TOTAL_BG; }));

  return {
    fileBase: fileBase, fileName: fileBase + ".xlsx", people: data.people.length, missing: missing,
    sheets: [
      { name: "Theo người", title: title + (missing ? " · " + missing + " người cần kiểm tra thông tin (ô tô màu)" : ""), header: h1, rows: rows1, bg: bg1,
        textCols: [0, 1, 2, 3, 4, 5, 6, 7, 17], hourCols: [8, 9, 10, 11, 12, 13], moneyCols: [14, 15, 16], boldRows: [rows1.length - 1], freezeCols: 2 },
      { name: "Theo cửa hàng", title: title, header: h2, rows: rows2, bg: bg2,
        textCols: [0, 1, 2], hourCols: [3, 4, 5, 6, 7, 8], moneyCols: [9, 10], boldRows: bold2, freezeCols: 1 }
    ]
  };
}
