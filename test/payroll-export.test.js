// Tests apps-script/payroll-export/PayrollExport.gs outside Apps Script: the real .gs file runs in a Node vm with
// stand-ins for UrlFetchApp, SpreadsheetApp, DriveApp, … and real pt_att_export_data output from the local database.
// Needs the local kit (up.sh) with at least one confirmed batch (run e2e-att.js first). Employee rows are made-up test values.
const fs = require("fs"), vm = require("vm"), { Client } = require("pg");
let pass = 0, fail = 0;
const ok = (c, n, x) => { if (c) pass++; else { fail++; console.log("  ✗", n, x !== undefined ? JSON.stringify(x).slice(0, 400) : ""); } };
const SRC = fs.readFileSync(__dirname + "/../apps-script/payroll-export/PayrollExport.gs", "utf8");

function load(stubs) { const ctx = vm.createContext(Object.assign({ console, JSON, Math, Number, String, Object, Array, Date, isFinite }, stubs)); vm.runInContext(SRC, ctx); return ctx; }

(async () => {
  // ---------------------------------------------------------------- pure helpers
  const g = load({});
  ok(g.pePhone_(84901234567).v === "0901234567", "phone 84… number → 0…");
  ok(g.pePhone_("901234567").v === "0901234567", "phone 9 digits → 0…");
  ok(g.pePhone_("12345").bad, "short phone flagged");
  ok(g.peCccd_(79201012345).v === "079201012345" && g.peCccd_(79201012345).bad, "11-digit CCCD padded and flagged");
  ok(g.peCccd_("079201012345").v === "079201012345" && !g.peCccd_("079201012345").bad, "12-digit CCCD as text kept");
  ok(g.peCccd_("").bad, "missing CCCD flagged");
  ok(g.peAccount_("#0123456789").v === "0123456789" && !g.peAccount_("#0123456789").bad, "# stripped, leading 0 kept");
  ok(g.peAccount_("# 0123 456 789").v === "0123456789", "spaces stripped");
  ok(g.peAccount_("STK: 0123456789").v === "0123456789", "STK: label stripped");
  ok(g.peAccount_("Số TK 0123456789").v === "0123456789", "Số TK label stripped");
  ok(g.peAccount_("#0123\u200B456").v === "0123456", "invisible character stripped");
  ok(g.peAccount_("[0123456789]").bad && g.peAccount_("0123*456").bad, "brackets / * left and flagged");
  ok(g.peMsnv_("0800443") === "800443" && g.peMsnv_(800101) === "800101", "MSNV normalised");
  ok(g.peText_(123456789012) === "123456789012", "big whole numbers as text without exponent");

  // ---------------------------------------------------------------- real export data from the local DB
  const db = new Client({ host: "/tmp", port: 5499, user: "postgres", database: "ptr" }); await db.connect();
  const admin = (await db.query("select id from profiles where role = 'admin' and active limit 1")).rows[0].id;
  const cyc = (await db.query("select id from pay_cycles where month = '2026-12-01' and kind = 'normal' limit 1")).rows[0].id;
  await db.query("begin");
  const data = (await db.query("select pt_att_export_data($1, $2, 'within') r", [admin, cyc])).rows[0].r;
  await db.query("rollback");
  const cb = (await db.query("select id from profiles where role in ('ta','ta_lead','requester') and active limit 1")).rows[0];
  let denied = "";
  try { await db.query("begin"); await db.query("select pt_att_export_data($1, $2, 'within')", [cb ? cb.id : admin, cyc]); } catch (e) { denied = e.message; } finally { await db.query("rollback"); }
  await db.end();
  ok(data.ok && data.people.length >= 3 && data.stores.length >= 3, "pt_att_export_data returns people + stores", { people: data.people.length, stores: data.stores.length });

  // Processed Data rows (columns A..W, 1-based E/G/H/I/N/U/V/W), made-up values
  const row = (m, phone, cccd, bank, acct, nm) => { const r = Array(23).fill(""); r[4] = m; r[6] = "TEST " + m; r[7] = phone; r[8] = cccd; r[13] = m + "@test.local"; r[20] = bank; r[21] = acct; r[22] = nm; return r; };
  const ptdb = [row(800101, 84901234567, "079201012345", "VCB", "#0123456789", "TEST A"),
                row("0800102", 84907654321, 79201012346, "TCB", "STK: 1903 4567 8901", "TEST B"),
                row(800104, 84911111111, "079201012347", "ACB", "[12345]", "TEST D"),
                row(800104, 84911111112, "079201012348", "ACB", "#999", "DUPLICATE")];
  const emp = g.peEmployees_(ptdb);
  ok(emp.count === 3 && emp.dupes === 1, "employees: 3 unique, 1 duplicate skipped", emp);

  const built = g.peBuild_(data, emp.map, "2026-12-21 16:45");
  const s1 = built.sheets[0], s2 = built.sheets[1];
  ok(/^Bang-luong-PT_2026-12_trong-ca_20261221-1645\.xlsx$/.test(built.fileName), "file name", built.fileName);
  ok(s1.rows.length === data.people.length + 1 && s1.rows.every(r => r.length === s1.header.length), "sheet 1: one row per person + total, all rows full width");
  ok(s1.bg.length === s1.rows.length && s1.bg.every(r => r.length === s1.header.length), "sheet 1 background grid matches");
  const r101 = s1.rows.find(r => r[0] === "800101"), r103 = s1.rows.find(r => r[0] === "800103"), r104 = s1.rows.find(r => r[0] === "800104");
  ok(r101 && r101[2] === "0901234567" && r101[4] === "079201012345" && r101[6] === "0123456789" && r101[17] === "", "clean person: phone 0…, CCCD text, # stripped, no note", r101);
  ok(r103 && /Không có trong PT DB/.test(r103[17]), "person missing from PT DB is noted", r103 && r103[17]);
  ok(r104 && /ký tự lạ/.test(r104[17]), "bad account number is noted", r104 && r104[17]);
  const i101 = s1.rows.indexOf(r101), i103 = s1.rows.indexOf(r103);
  ok(s1.bg[i101].every(c => c === null) && s1.bg[i103][4] === "#FDE2E1", "highlights only on problem cells");
  ok(built.missing >= 2, "missing count", built.missing);
  const total = s1.rows[s1.rows.length - 1], sumPay = data.people.reduce((a, p) => a + Math.round(Number(p.pay)), 0);
  ok(total[15] === sumPay && /Tổng/.test(total[1]), "total row adds up pay", { total: total[15], sumPay });
  ok(!s2.header.includes("CCCD") && !s2.header.some(h => /Số TK|Ngân hàng|SĐT/.test(h)), "sheet 2 has no CCCD / bank / phone");
  ok(s2.rows.some(r => /^Cộng /.test(r[0])) && s2.rows[s2.rows.length - 1][0] === "Tổng cộng" && s2.rows[s2.rows.length - 1][10] === sumPay, "sheet 2 subtotals per store and grand total match");

  // ---------------------------------------------------------------- whole doPost flow with Google stand-ins
  const calls = { log: null, trashed: [], folderFiles: [], sheets: {} };
  const P = { SUPABASE_URL: "https://test.supabase.co", SUPABASE_SECRET: "sb_secret_TEST" };
  const blob = n => ({ name: n, setName(x) { this.name = x; return this; }, getBytes: () => [80, 75, 3, 4] });
  function fakeSheet(name) {
    const s = { name, values: null, bgs: null, frozen: 0,
      setName(n) { s.name = n; calls.sheets[n] = s; return s; },
      getRange(r, c, nr = 1, nc = 1) { const rg = { setValue() { return rg; }, setValues(v) { if (r === 3) { if (v.length !== nr || v.some(x => x.length !== nc)) throw new Error("setValues size mismatch"); s.values = v; } return rg; },
        setBackgrounds(b) { if (b.length !== nr || b.some(x => x.length !== nc)) throw new Error("setBackgrounds size mismatch"); s.bgs = b; return rg; },
        setNumberFormat() { return rg; }, setFontWeight() { return rg; }, setFontSize() { return rg; }, setBackground() { return rg; }, setFontColor() { return rg; }, setWrap() { return rg; }, setVerticalAlignment() { return rg; } }; return rg; },
      setFrozenRows(n) { s.frozen = n; }, setFrozenColumns() {}, setRowHeight() {}, autoResizeColumns() {} };
    calls.sheets[name] = s; return s;
  }
  const mkSS = () => { const sheets = [fakeSheet("Sheet1")]; return { getId: () => "TMPSHEET", getSheets: () => sheets, insertSheet: n => { const s = fakeSheet(n); sheets.push(s); return s; } }; };
  const resp = (code, obj) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(obj), getBlob: () => blob("x") });
  const stubs = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => P[k] || null }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    UrlFetchApp: { fetch(url, o) {
      if (/\/auth\/v1\/user$/.test(url)) return o.headers.Authorization === "Bearer GOODTOKEN" ? resp(200, { id: admin }) : resp(401, { msg: "bad" });
      if (/rpc\/pt_att_export_data$/.test(url)) { const b = JSON.parse(o.payload); if (o.headers.apikey !== P.SUPABASE_SECRET || o.headers.Authorization) throw new Error("wrong Supabase headers"); return b.cycle === 999 ? resp(400, { message: "Không tìm thấy kỳ lương." }) : resp(200, data); }
      if (/rpc\/pt_att_export_file$/.test(url)) { calls.log = JSON.parse(o.payload); return resp(200, { ok: true }); }
      if (/docs\.google\.com\/spreadsheets\/d\/TMPSHEET\/export\?format=xlsx/.test(url)) return resp(200, {});
      throw new Error("unexpected fetch " + url); } },
    SpreadsheetApp: { create: () => mkSS(), flush() {},
      openById: id => ({ getSheetByName: n => n !== "Processed Data" ? null : ({ getLastRow: () => 4 + ptdb.length,
        getRange: (r, c, nr, nc) => ({ getValues: () => { if (r !== 5 || nc !== 23 || nr !== ptdb.length) throw new Error("wrong Processed Data range"); return ptdb; } }) }) }) },
    DriveApp: { getFolderById: () => ({ createFile: b => { calls.folderFiles.push(b.name); return { getId: () => "COPYID" }; } }), getFileById: id => ({ setTrashed: () => calls.trashed.push(id) }) },
    ScriptApp: { getOAuthToken: () => "OAUTH" },
    Utilities: { base64Encode: b => Buffer.from(b).toString("base64"), formatDate: () => "2026-12-21 16:45" },
    ContentService: { createTextOutput: t => ({ text: t, setMimeType() { return this; } }), MimeType: { JSON: "json" } }
  };
  const app = load(stubs);
  const post = b => JSON.parse(app.doPost({ postData: { contents: JSON.stringify(b) } }).text);
  let r = post({ action: "export", token: "GOODTOKEN", cycle: cyc, version: "within" });
  ok(r.ok && r.base64 === "UEsDBA==" && /\.xlsx$/.test(r.fileName) && r.people === data.people.length, "doPost returns the xlsx", r);
  ok(calls.folderFiles.length === 1 && calls.trashed.includes("TMPSHEET"), "copy saved to the C&B folder, temp sheet trashed", calls);
  ok(calls.log && calls.log.export === data.exportId && calls.log.file_id === "COPYID" && calls.log.people === data.people.length, "export logged in Supabase", calls.log);
  ok(calls.sheets["Theo người"] && calls.sheets["Theo người"].values.length === data.people.length + 1 && calls.sheets["Theo cửa hàng"], "both sheets written");
  r = post({ action: "export", token: "BADTOKEN", cycle: cyc });
  ok(!r.ok && /đăng nhập/.test(r.error), "bad token refused", r);
  r = post({ action: "export", token: "GOODTOKEN", cycle: 999 });
  ok(!r.ok && r.error === "Không tìm thấy kỳ lương.", "database error passed through", r);
  r = post({ action: "nope" });
  ok(!r.ok, "unknown action refused");
  P.SUPABASE_SECRET = null;
  r = post({ action: "export", token: "GOODTOKEN", cycle: cyc });
  ok(!r.ok && /SUPABASE_SECRET/.test(r.error), "missing Script property explained", r);
  ok(cb && /Không có quyền/.test(denied), "a role without export rights (TA / store) is refused by the database", denied);

  console.log(`\npayroll-export: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
