// Tests apps-script/PtrPersonnel.gs together with the real PtrSync.gs in a Node vm. A small in-memory Supabase stands in for the server.
// No database needed: node personnel.test.js [path to another PtrSync.gs]
const fs = require("fs"), vm = require("vm");
let pass = 0, fail = 0;
const ok = (c, n, x) => { if (c) pass++; else { fail++; console.log("  ✗", n, x !== undefined ? JSON.stringify(x).slice(0, 600) : ""); } };
const dir = __dirname + "/../apps-script/";
const SRC = fs.readFileSync(process.argv[2] || dir + "PtrSync.gs", "utf8") + "\n" + fs.readFileSync(dir + "PtrPersonnel.gs", "utf8");

function world(o) {
  const w = Object.assign({ users: [], runs: [], calls: [], nextId: 1, failProfile: "", props: { SUPABASE_URL: "https://x", SUPABASE_SECRET: "sb_secret_t", NEW_USER_PASSWORD: "Temp-Pass-1" }, triggers: [] }, o);
  const q = (path, k) => { const m = new RegExp("[?&]" + k + "=([^&]*)").exec(path); return m && decodeURIComponent(m[1]); };
  const fetch = (url, opt) => {
    const path = url.replace("https://x", ""), body = opt.payload ? JSON.parse(opt.payload) : null, m = opt.method; w.calls.push(m + " " + path.split("?")[0]);
    const res = (c, b) => ({ getResponseCode: () => c, getContentText: () => b === undefined ? "" : JSON.stringify(b) });
    if (path.startsWith("/auth/v1/admin/users")) {
      if (m === "delete") { w.users = w.users.filter(u => !path.endsWith(u.id)); return res(200, {}); }
      if (w.users.some(u => u.email === body.email)) return res(422, { msg: "already registered" });
      const u = { id: "u" + w.nextId++, email: body.email, password: body.password }; w.users.push(u); return res(200, u);
    }
    const t = /^\/rest\/v1\/(\w+)/.exec(path)[1];
    if (t === "sync_runs") { if (m === "post") { const r = Object.assign({ id: w.nextId++ }, body); w.runs.push(r); return res(201, [r]); } Object.assign(w.runs.find(r => "eq." + r.id === q(path, "id")), body); return res(204); }
    if (m === "get") { const off = +q(path, "offset"); return res(200, w[t].filter(r => t !== "profiles" || r.role !== "requester").slice(off, off + 1000)); }
    if (m === "patch") { Object.assign(w[t].find(r => "eq." + r.id === q(path, "id")), body); return res(204); }
    if (m === "delete") { const ids = q(path, "id").replace(/^in\.\(|\)$/g, "").split(","); w[t] = w[t].filter(r => !ids.includes(String(r.id))); return res(204); }
    if (t === "profiles") { if (body.username === w.failProfile) return res(400, { message: "boom" }); w.profiles.push(body); return res(201); }
    body.forEach(b => { if (!w[t].some(r => r.ta_id === b.ta_id && r.ticket_type === b.ticket_type && r.brand_code === b.brand_code && r.region === b.region)) w[t].push(Object.assign({ id: w.nextId++ }, b)); });
    return res(201);
  };
  const tab = rows => rows && ({ getDataRange: () => ({ getValues: () => rows }) });
  const ctx = vm.createContext({ console, JSON, Math, Date, Set, Number, String, Object, Array, RegExp, isNaN,
    UrlFetchApp: { fetch }, Logger: { log: s => { w.log = s; } }, LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => w.props[k] || null }) },
    ScriptApp: { getProjectTriggers: () => w.triggers.map(n => ({ n, getHandlerFunction: () => n })), deleteTrigger: t => { w.triggers = w.triggers.filter(n => n !== t.n); }, newTrigger: n => ({ timeBased: () => ({ everyHours: () => ({ create: () => w.triggers.push(n) }) }) }) },
    SpreadsheetApp: { openById: id => { w.opened = id; return { getSheetByName: n => tab(w.sheet[n]) }; } } });
  vm.runInContext(SRC, ctx); w.g = ctx; return w;
}
const L = { id: "L1", username: "lead.s@acfc.com.vn", display_name: "Lead S", role: "ta_lead", region: "South", lead_id: null, active: true };
const LN = { id: "L2", username: "lead.n@acfc.com.vn", display_name: "Lead N", role: "ta_lead", region: "North", lead_id: null, active: true };
const AD = { id: "A1", username: "admin@acfc.com.vn", display_name: "Admin", role: "admin", region: null, lead_id: null, active: true };
const PH = ["Name", "Role", "Region", "Email"], BH = ["Brand code", "TA South", "TA North", "Brand personnel"];
const base = () => ({ profiles: [L, LN, AD].map(x => Object.assign({}, x)), responsibilities: [], sheet: {
  "Personnel Info": [PH, ["Admin", "Admin", "All", "admin@acfc.com.vn"], ["Lead S", "TA Lead", "South", "lead.s@acfc.com.vn"], ["Lead N", "TA Lead", "North", "lead.n@acfc.com.vn"],
    ["An", "TA", "South", "An@acfc.com.vn "], ["Binh", "TA", "North", "binh@acfc.com.vn"], ["Chi", "TA", "South", ""], ["", "", "", ""]],
  "Brand": [BH, ["LEV", "an@acfc.com.vn", "binh@acfc.com.vn", ""], ["HAZ", "", "binh@acfc.com.vn", ""], ["NIK", "Chi", "", ""], ["GAP", "an@acfc.com.vn, Chi", "", ""], ["", "", "", ""]] } });
const cov = (w, email) => { const p = w.profiles.find(x => x.username === email); return w.responsibilities.filter(r => p && r.ta_id === p.id).map(r => r.ticket_type + ":" + r.brand_code + ":" + r.region).sort().join(" "); };
const LEADS = r => ["audit", "marketing", "sale_project", "store"].map(t => t + ":*:" + r).join(" ");

{ // preview writes nothing
  const w = world(base()), before = JSON.stringify([w.profiles, w.responsibilities]);
  const m = w.g.personnelPreview();
  ok(JSON.stringify([w.profiles, w.responsibilities]) === before && !w.users.length && !w.runs.length && w.calls.every(c => c.startsWith("get ")), "preview writes nothing", w.calls);
  ok(/TA mới 2/.test(m), "preview counts new TAs", m);
}
{ // first run, second run, then edits
  const w = world(base()); let r = w.g.syncPersonnel();
  ok(r.ok && w.users.length === 2 && w.users.every(u => u.password === "Temp-Pass-1"), "2 accounts with the temporary password", r);
  const an = w.profiles.find(p => p.username === "an@acfc.com.vn");
  ok(an && an.role === "ta" && an.must_change_pw === true && an.region === "South" && an.lead_id === "L1", "TA profile: region, lead, must change password", an);
  ok(cov(w, "an@acfc.com.vn") === "store:GAP:South store:LEV:South" && cov(w, "binh@acfc.com.vn") === "store:HAZ:North store:LEV:North", "TA brands", w.responsibilities);
  ok(cov(w, L.username) === LEADS("South") && cov(w, LN.username) === LEADS("North"), "TA Leads cover their region");
  ok(/thiếu email: Chi(?!.*Chi)/.test(r.message), "missing email listed once", r.message);
  ok(!r.message.includes("Temp-Pass-1") && !JSON.stringify(w.runs).includes("Temp-Pass-1"), "password never logged");
  const snap = JSON.stringify([w.profiles, w.responsibilities]), n = w.calls.length; r = w.g.syncPersonnel();
  ok(JSON.stringify([w.profiles, w.responsibilities]) === snap && w.users.length === 2 && w.calls.slice(n).filter(c => !c.includes("sync_runs")).every(c => c.startsWith("get ")), "second run changes nothing", r);
  // manual Audit cover stays; brand moved; renamed; email for Chi arrives
  w.responsibilities.push({ id: 900, ta_id: an.id, ticket_type: "audit", brand_code: "*", region: "South" });
  w.sheet["Personnel Info"][4][0] = "An Nguyen"; w.sheet["Personnel Info"][6][3] = "chi@acfc.com.vn";
  w.sheet.Brand[1][1] = "chi@acfc.com.vn"; w.sheet.Brand[3][1] = "chi@acfc.com.vn"; w.sheet.Brand[4][1] = "an@acfc.com.vn, chi@acfc.com.vn";
  r = w.g.syncPersonnel();
  ok(cov(w, "an@acfc.com.vn") === "audit:*:South store:GAP:South" && cov(w, "chi@acfc.com.vn") === "store:GAP:South store:LEV:South store:NIK:South", "brand moved, two people on one brand, manual audit row kept", r);
  ok(w.profiles.find(p => p.id === an.id).display_name === "An Nguyen", "renamed");
  // person deleted from the sheet
  w.sheet["Personnel Info"].splice(5, 1); w.sheet.Brand[1][2] = ""; w.sheet.Brand[2][2] = ""; r = w.g.syncPersonnel();
  const b = w.profiles.find(p => p.username === "binh@acfc.com.vn");
  ok(cov(w, "binh@acfc.com.vn") === "" && b.active === true && /không còn trong sheet: Binh/.test(r.message), "deleted person loses brands, account not locked, reported", r);
}
{ // senior roles are never created or changed
  const o = base(); o.sheet["Personnel Info"].push(["Eve", "Admin", "All", "eve@acfc.com.vn"], ["Lan", "HRBP", "All", "lan@acfc.com.vn"], ["Kim", "C&B", "All", "kim@acfc.com.vn"], ["Bao", "Brand", "All", "bao@acfc.com.vn"]);
  o.profiles.push({ id: "T9", username: "tam@acfc.com.vn", display_name: "Tam", role: "ta", region: "South", lead_id: "L1", active: true });
  o.responsibilities.push({ id: 5, ta_id: "T9", ticket_type: "store", brand_code: "CK", region: "South" });
  o.sheet["Personnel Info"].push(["Tam", "Admin", "All", "tam@acfc.com.vn"]); o.sheet["Personnel Info"][1][1] = "TA"; o.sheet["Personnel Info"][1][2] = "South";
  const w = world(o), r = w.g.syncPersonnel();
  ok(!w.users.some(u => /eve|lan|kim|bao/.test(u.email)), "no senior or Brand account created", w.users);
  ok(w.profiles.find(p => p.id === "T9").role === "ta" && cov(w, "tam@acfc.com.vn") === "store:CK:South", "TA → Admin in the sheet changes nothing");
  ok(w.profiles.find(p => p.id === "A1").role === "admin", "Admin is not downgraded");
  ok(["Eve", "Lan", "Kim", "Tam", "Admin →"].every(s => r.message.includes(s)) && /1 nhân sự Brand/.test(r.message), "all listed as waiting", r.message);
}
{ // TA Lead moved to another region waits for Admin; locked account untouched
  const o = base(); o.sheet["Personnel Info"][2][2] = "North"; o.profiles.push({ id: "T8", username: "an@acfc.com.vn", display_name: "An", role: "ta", region: "South", lead_id: null, active: false });
  const w = world(o), r = w.g.syncPersonnel();
  ok(cov(w, L.username) === "" && /Lead S → miền North/.test(r.message), "lead region change waits", r.message);
  ok(!w.users.some(u => u.email === "an@acfc.com.vn") && cov(w, "an@acfc.com.vn") === "" && /đang khóa: an@/.test(r.message), "locked account untouched", r.message);
}
{ // bad input
  const o = base(); o.sheet["Personnel Info"].push(["X", "TA", "South", "x@gmail.com"], ["An2", "TA", "South", "an@acfc.com.vn"], ["Y", "TA", "All", "y@acfc.com.vn"]); o.sheet.Brand.push(["CK", "binh@acfc.com.vn", "z@acfc.com.vn", ""]);
  const w = world(o), r = w.g.syncPersonnel();
  ok(!w.users.some(u => /x@gmail|y@acfc/.test(u.email)) && w.users.length === 2, "outside email and TA without a region skipped", w.users);
  ok(/email không hợp lệ: X/.test(r.message) && /trùng: an@/.test(r.message) && /cần miền South hoặc North: Y/.test(r.message), "problems listed", r.message);
  ok(!cov(w, "binh@acfc.com.vn").includes("CK"), "TA in the wrong region column skipped");
}
for (const [n, f] of [["tab renamed", s => { s.Brand2 = s.Brand; delete s.Brand; }], ["column renamed", s => { s.Brand[0] = ["Brand code", "Miền Nam", "TA North", "Brand personnel"]; }], ["people emptied", s => { s["Personnel Info"] = [PH]; }]]) {
  const w = world(base()); w.g.syncPersonnel(); const snap = JSON.stringify([w.profiles, w.responsibilities]); f(w.sheet); const r = w.g.syncPersonnel();
  ok(!r.ok && JSON.stringify([w.profiles, w.responsibilities]) === snap && w.runs[w.runs.length - 1].ok === false, n + ": stops, nothing changed, logged as failed", r);
}
{ // big removal stops, then can be allowed
  const o = base(); o.sheet.Brand = [BH].concat(Array.from({ length: 12 }, (_, i) => ["B" + i, "an@acfc.com.vn", "", ""]));
  const w = world(o); w.g.syncPersonnel(); w.sheet.Brand = [BH, ["B0", "an@acfc.com.vn", "", ""]]; let r = w.g.syncPersonnel();
  ok(!r.ok && /DỪNG/.test(r.error) && w.responsibilities.filter(x => x.brand_code[0] === "B").length === 12, "big removal stops", r);
  r = w.g.personnelAllowBig(); ok(r.ok && cov(w, "an@acfc.com.vn") === "store:B0:South", "allowed by hand", r);
}
{ // password missing; profile failure rolls the login back
  let w = world(base()); delete w.props.NEW_USER_PASSWORD; let r = w.g.syncPersonnel();
  ok(!w.users.length && cov(w, L.username) === LEADS("South") && /NEW_USER_PASSWORD/.test(r.message), "no password: no accounts, leads still covered", r);
  let threw = false; try { w.g.personnelSetup(); } catch (e) { threw = true; } ok(threw && !w.triggers.length, "setup refuses without a password");
  w = world(Object.assign(base(), { failProfile: "an@acfc.com.vn" })); r = w.g.syncPersonnel();
  ok(!w.users.some(u => u.email === "an@acfc.com.vn") && w.users.length === 1 && /LỖI: an@/.test(r.message), "failed profile: login removed, others go on", r);
  w = world(Object.assign(base(), { triggers: ["syncHourly", "syncPersonnel"] })); w.g.personnelSetup();
  ok(w.triggers.join() === "syncHourly,syncPersonnel" && w.opened === "16P-x4jfwkxlpafYnKhYcd_nhjDJ3Q_qj7rkvmJH2bqg", "setup: one trigger, other triggers kept");
}
{ // OFFICE and STORE rows stand for request types, not for a store brand
  const o = base(); o.sheet.Brand.push(["OFFICE", "an@acfc.com.vn", "", ""], ["STORE", "", "binh@acfc.com.vn", ""]);
  const w = world(o); let r = w.g.syncPersonnel();
  ok(cov(w, "an@acfc.com.vn") === "audit:OFFICE:South marketing:OFFICE:South sale_project:OFFICE:South store:GAP:South store:LEV:South", "OFFICE = Audit + Marketing + Sale Project", cov(w, "an@acfc.com.vn"));
  ok(cov(w, "binh@acfc.com.vn") === "sale_project:STORE:North store:HAZ:North store:LEV:North", "STORE = Sale Project only", cov(w, "binh@acfc.com.vn"));
  const n = w.responsibilities.length; r = w.g.syncPersonnel(); ok(w.responsibilities.length === n && /\+0 −0/.test(r.message), "second run changes nothing", r);
  const an = w.profiles.find(p => p.username === "an@acfc.com.vn"); w.responsibilities.push({ id: 900, ta_id: an.id, ticket_type: "audit", brand_code: "*", region: "South" });
  w.sheet.Brand.find(b => b[0] === "OFFICE")[1] = ""; r = w.g.syncPersonnel();
  ok(cov(w, "an@acfc.com.vn") === "audit:*:South store:GAP:South store:LEV:South", "OFFICE removed from the sheet; a row set in Admin stays", cov(w, "an@acfc.com.vn"));
}
console.log(`personnel: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
