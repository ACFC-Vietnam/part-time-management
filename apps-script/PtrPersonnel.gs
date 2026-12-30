/**
 * ACFC Part-time Request 2.0 — people and brand assignments from the Google Sheet "ACFC Part-time Role Assignment".
 *
 * Add this as a NEW file in the same Apps Script project as PtrSync.gs (it uses sb_, sbAll_, runLog_, norm_, colIndex_ from there).
 * The sheet itself needs no script: this project opens it by ID, as the account that owns this project.
 *
 *   personnelPreview   → logs what would change, writes nothing. Run this first.
 *   personnelSetup     → installs the hourly trigger and runs the first sync.
 *   syncPersonnel      → the hourly job. Its result is listed in Admin ▸ Đồng bộ (loại "personnel").
 *   personnelAllowBig  → run by hand once when the sync stopped because many assignments would disappear and that is intended.
 *
 * Script property to add: NEW_USER_PASSWORD (temporary password of new accounts, at least 8 characters).
 * NEVER write the password in this file: the repository is public.
 *
 * Automatic: TA accounts, their name / region / TA Lead, and the brands of each TA. A TA Lead covers the whole region.
 * Never automatic: creating or changing TA Lead, HRBP, Manager, Admin, C&B … (listed as "chờ Admin"), locking or unlocking accounts.
 * Two rows of the Brand tab are not brands: OFFICE = Audit + Marketing + Sale Project (Project Team), STORE = Sale Project (Cashier and other positions).
 * Brand personnel are only counted until the Brand login exists.
 */
const PER = {
  SHEET_ID: "16P-x4jfwkxlpafYnKhYcd_nhjDJ3Q_qj7rkvmJH2bqg",
  PEOPLE: { tab: "Personnel Info", name: "Name", role: "Role", region: "Region", email: "Email" },
  BRAND: { tab: "Brand", code: "Brand code", south: "TA South", north: "TA North" },
  EMAIL: /^[a-z0-9._%+-]+@acfc\.com\.vn$/,
  ROLE: { "ta": "ta", "ta lead": "ta_lead", "hrbp": "hrbp", "manager": "manager", "admin": "admin", "c&b": "cb", "c&b lead": "cb_lead",
    "brand": "brand", "audit": "requester", "project team": "requester" },
  LEAD_TYPES: ["store", "audit", "marketing", "sale_project"],
  VIRTUAL: { OFFICE: ["audit", "marketing", "sale_project"], STORE: ["sale_project"] },   // rows of the Brand tab that stand for request types (needs migration 0027)
  MAX_REMOVE_MIN: 8, MAX_REMOVE_SHARE: 0.3     // stop when more than this would disappear in one run
};

// ============================================================ entry points
function syncPersonnel() { return runLog_("personnel", "tự động", () => perRun_(false, false)); }
function personnelPreview() { const m = perRun_(true, true); Logger.log("XEM TRƯỚC (chưa ghi gì)\n" + m); return m; }
function personnelAllowBig() { const r = runLog_("personnel", "Admin (Apps Script)", () => perRun_(false, true)); Logger.log(JSON.stringify(r)); return r; }
function personnelSetup() {
  if (String(PropertiesService.getScriptProperties().getProperty("NEW_USER_PASSWORD") || "").length < 8)
    throw new Error("Thêm Script property NEW_USER_PASSWORD (ít nhất 8 ký tự) trước.");
  ScriptApp.getProjectTriggers().forEach(t => { if (t.getHandlerFunction() === "syncPersonnel") ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("syncPersonnel").timeBased().everyHours(1).create();
  Logger.log(JSON.stringify(syncPersonnel()));
}

// ============================================================ read the sheet
function perTable_(ss, conf) {
  const sh = ss.getSheetByName(conf.tab); if (!sh) throw new Error("Không thấy tab “" + conf.tab + "”. Chưa thay đổi gì.");
  const v = sh.getDataRange().getValues(), ix = {};
  Object.keys(conf).forEach(k => { if (k === "tab") return; ix[k] = colIndex_(v[0], conf[k]);
    if (ix[k] < 0) throw new Error("Tab " + conf.tab + ": không thấy cột “" + conf[k] + "”. Chưa thay đổi gì."); });
  return v.slice(1).map(r => { const o = {}; Object.keys(ix).forEach(k => { o[k] = String(r[ix[k]] == null ? "" : r[ix[k]]).trim(); }); return o; });
}
/** Pure: two tables → { people: {email: {...}}, brands: {email: Set(code)}, notes: [] } */
function perParse_(peopleRows, brandRows) {
  const people = {}, brands = {}, notes = [], noEmail = [], noAt = {};
  peopleRows.forEach(p => {
    if (!p.name && !p.email) return;
    const email = p.email.toLowerCase(), role = PER.ROLE[p.role.toLowerCase()];
    if (!email) { noEmail.push(p.name); return; }
    if (!PER.EMAIL.test(email)) { notes.push("email không hợp lệ: " + (p.name || email)); return; }
    if (!role) { notes.push("chưa chọn vai trò: " + (p.name || email)); return; }
    if (people[email]) { notes.push("email bị trùng: " + email); return; }
    const region = p.region === "South" || p.region === "North" ? p.region : null;
    if ((role === "ta" || role === "ta_lead") && !region) { notes.push("TA cần miền South hoặc North: " + (p.name || email)); return; }
    people[email] = { email, name: p.name || email, role, region, label: p.role };
  });
  brandRows.forEach(b => {
    const code = b.code.toUpperCase(); if (!code) return;
    [["south", "South"], ["north", "North"]].forEach(c => b[c[0]].split(/[,;\n]/).map(s => s.trim()).filter(Boolean).forEach(cell => {
      if (cell.indexOf("@") < 0) { noAt[cell] = 1; return; }                       // still a name: the email is missing
      const e = cell.toLowerCase(), p = people[e];
      if (!p || p.role !== "ta") { notes.push(code + ": " + e + " không phải TA trong Personnel Info"); return; }
      if (p.region !== c[1]) { notes.push(code + ": " + e + " thuộc miền " + p.region + ", đang ở cột TA " + c[1]); return; }
      (brands[e] = brands[e] || {})[code] = 1;
    }));
  });
  const missing = noEmail.concat(Object.keys(noAt).filter(n => noEmail.indexOf(n) < 0));
  if (missing.length) notes.unshift("thiếu email: " + missing.join(", "));
  return { people, brands, notes };
}

// ============================================================ compare with the system
/** Pure: what to create / update / add / remove. profiles = email accounts, resp = all rows of responsibilities. */
function perPlan_(sheet, profiles, resp) {
  const byEmail = {}, plan = { create: [], update: [], add: [], remove: [], pending: [], brandPeople: 0, notes: sheet.notes.slice() };
  profiles.forEach(p => { byEmail[p.username] = p; });
  const leadOf = {}, cover = {};
  Object.keys(sheet.people).forEach(e => { const s = sheet.people[e], p = byEmail[e];
    if (s.role === "ta_lead" && p && p.active && p.role === "ta_lead" && !leadOf[s.region]) leadOf[s.region] = p.id; });
  resp.forEach(r => { (cover[r.ta_id] = cover[r.ta_id] || []).push(r); });
  const want = (email, id, type, brand, region) => {
    if (id && (cover[id] || []).some(r => r.ticket_type === type && r.brand_code === brand && r.region === region)) return;
    plan.add.push({ email, ticket_type: type, brand_code: brand, region });
  };
  Object.keys(sheet.people).forEach(e => {
    const s = sheet.people[e], p = byEmail[e];
    if (s.role === "brand") { plan.brandPeople++; return; }
    if (p && !p.active) { plan.notes.push("tài khoản đang khóa: " + e); return; }
    if (p && p.role !== s.role) { plan.pending.push(s.name + " → " + s.label); return; }      // never changes a role by itself
    if (s.role === "ta") {
      if (!p) plan.create.push({ email: e, name: s.name, region: s.region, lead_id: leadOf[s.region] || null });
      else {
        const ch = {};
        if (p.display_name !== s.name) ch.display_name = s.name;
        if (p.region !== s.region) ch.region = s.region;
        if (leadOf[s.region] && p.lead_id !== leadOf[s.region]) ch.lead_id = leadOf[s.region];
        if (Object.keys(ch).length) plan.update.push({ id: p.id, email: e, set: ch });
      }
      Object.keys(sheet.brands[e] || {}).forEach(b => (PER.VIRTUAL[b] || ["store"]).forEach(t => want(e, p && p.id, t, b, s.region)));
      return;
    }
    if (!p) { plan.pending.push(s.name + " (" + s.label + ", tài khoản mới)"); return; }
    if (s.role === "ta_lead") {
      if (p.region && p.region !== s.region) { plan.pending.push(s.name + " → miền " + s.region); return; }
      PER.LEAD_TYPES.forEach(t => want(e, p.id, t, "*", s.region));                            // only adds, never removes
    }
  });
  // Brands, OFFICE and STORE of a TA that are no longer in the sheet (rows set in Admin for "*" of Audit / Marketing / Sale Project stay)
  profiles.filter(p => p.role === "ta" && p.active).forEach(p => {
    const s = sheet.people[p.username], ok = s && s.role === "ta" ? sheet.brands[p.username] || {} : {};
    if (s && s.role !== "ta") return;                                                          // role change waits for Admin
    const gone = (cover[p.id] || []).filter(r => (r.ticket_type === "store" || PER.VIRTUAL[r.brand_code]) && !(ok[r.brand_code] && r.region === s.region));
    gone.forEach(r => plan.remove.push(r));
    if (!s) plan.notes.push("không còn trong sheet: " + p.display_name + " (khóa tài khoản trong Admin nếu đã nghỉ)");
  });
  plan.managed = resp.filter(r => r.brand_code !== "*" && (r.ticket_type === "store" || PER.VIRTUAL[r.brand_code])).length;
  return plan;
}
function perSummary_(plan, dry) {
  const out = ["TA mới " + plan.create.length, "cập nhật " + plan.update.length, "phụ trách +" + plan.add.length + " −" + plan.remove.length];
  if (plan.failed && plan.failed.length) out.push("LỖI: " + plan.failed.join("; "));
  if (plan.pending.length) out.push("chờ Admin: " + plan.pending.join(", "));
  if (plan.brandPeople) out.push(plan.brandPeople + " nhân sự Brand (chưa có loại tài khoản này)");
  if (plan.notes.length) out.push(plan.notes.join(" · "));
  let m = out.join(" · ");
  if (dry) m += "\n\nTạo: " + plan.create.map(c => c.name + " <" + c.email + "> " + c.region).join("; ") +
    "\nThêm: " + plan.add.map(a => a.email + " " + a.ticket_type + ":" + a.brand_code + " " + a.region).join("; ") + "\nBỏ: " + plan.remove.map(r => r.ta_id + " " + r.brand_code + " " + r.region).join("; ");
  return m;
}

// ============================================================ apply
function perRun_(dry, allowBig) {
  const lock = LockService.getScriptLock(); if (!lock.tryLock(30000)) throw new Error("Đang có một lần đồng bộ khác chạy.");
  try {
    const ss = SpreadsheetApp.openById(PER.SHEET_ID), peopleRows = perTable_(ss, PER.PEOPLE), brandRows = perTable_(ss, PER.BRAND);
    const sheet = perParse_(peopleRows, brandRows);
    if (!Object.keys(sheet.people).length) throw new Error("Personnel Info không có ai có email hợp lệ. Chưa thay đổi gì.");
    const profiles = sbAll_("/rest/v1/profiles?select=id,username,display_name,role,region,lead_id,active&role=neq.requester&order=id");
    const resp = sbAll_("/rest/v1/responsibilities?select=id,ta_id,ticket_type,brand_code,region&order=id");
    const plan = perPlan_(sheet, profiles, resp);
    if (dry) return perSummary_(plan, true);
    const limit = Math.max(PER.MAX_REMOVE_MIN, Math.ceil(plan.managed * PER.MAX_REMOVE_SHARE));
    if (!allowBig && plan.remove.length > limit)
      throw new Error("DỪNG: sheet sẽ bỏ " + plan.remove.length + "/" + plan.managed + " phân công. Chưa thay đổi gì. Kiểm tra sheet; nếu đúng ý, chạy personnelAllowBig.");
    const pass = String(PropertiesService.getScriptProperties().getProperty("NEW_USER_PASSWORD") || "");
    const id = {}; profiles.forEach(p => { id[p.username] = p.id; });
    plan.failed = [];
    if (plan.create.length && pass.length < 8) { plan.failed.push("chưa đặt NEW_USER_PASSWORD nên chưa tạo tài khoản"); plan.create = []; }
    plan.create = plan.create.filter(c => {
      let uid = null;
      try {
        uid = sb_("post", "/auth/v1/admin/users", { email: c.email, password: pass, email_confirm: true, user_metadata: { username: c.email } }).id;
        sb_("post", "/rest/v1/profiles", { id: uid, username: c.email, display_name: c.name, role: "ta", region: c.region, lead_id: c.lead_id, active: true, must_change_pw: true }, { Prefer: "return=minimal" });
        id[c.email] = uid; return true;
      } catch (e) {
        if (uid) try { sb_("delete", "/auth/v1/admin/users/" + uid); } catch (x) { /* reported below */ }
        plan.failed.push(c.email + " (" + String(e.message || e).slice(0, 80) + ")"); return false;
      }
    });
    plan.update.forEach(u => sb_("patch", "/rest/v1/profiles?id=eq." + u.id, u.set, { Prefer: "return=minimal" }));
    plan.add = plan.add.filter(a => id[a.email]);
    // add before removing, so nobody is left without cover in between
    if (plan.add.length) upsert_("responsibilities", plan.add.map(a => ({ ta_id: id[a.email], ticket_type: a.ticket_type, brand_code: a.brand_code, region: a.region })), "ta_id,ticket_type,brand_code,region");
    if (plan.remove.length) sb_("delete", "/rest/v1/responsibilities?id=in.(" + plan.remove.map(r => r.id).join(",") + ")", undefined, { Prefer: "return=minimal" });
    return perSummary_(plan, false);
  } finally { lock.releaseLock(); }
}
