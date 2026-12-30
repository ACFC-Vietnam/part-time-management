// Phase 2 scenario tests: scans → timesheet → TA / Store / HRBP → export. Run: node att.test.js (local Postgres /tmp:5499, db "ptr")
// Uses December 2026, period 1 (01–15/12). Rules: decisions § O (19/12/2026).
const { Client } = require("pg");
const db = new Client({ host: "/tmp", port: 5499, user: "postgres", database: "ptr" });
let pass = 0, fail = 0;
const ok = (cond, name, extra) => { if (cond) pass++; else { fail++; console.log("  ✗", name, extra !== undefined ? JSON.stringify(extra).slice(0, 600) : ""); } };
const U = {};
const num = x => Number(x);

async function as(user, fn, args = []) {
  await db.query("begin");
  try {
    await db.query("set local role authenticated"); await db.query("select set_config('request.jwt.claim.sub', $1, true)", [U[user]]);
    const ph = args.map((_, i) => "$" + (i + 1)).join(",");
    const r = await db.query(`select public.${fn}(${ph}) as r`, args);
    await db.query("commit");
    return r.rows[0].r;
  } catch (e) { await db.query("rollback"); return { ok: false, error: e.message }; }
}
const q = async (sql, a) => (await db.query(sql, a)).rows;

const fs = require("fs");
async function seed() {
  await db.query(`truncate public.stores, public.people, public.profiles, public.responsibilities, public.events, public.tickets, public.ticket_log, public.inbox,
    public.machines, public.scan_uploads, public.att_batches, public.att_exports restart identity cascade; delete from auth.users;
    delete from public.holidays_dated; update public.settings set value = '90' where key = 'max_hours_month';
    update public.settings set value = '30' where key = 'att_reach_before_min'; update public.settings set value = '240' where key = 'att_reach_after_min';
    update public.settings set value = '30' where key = 'att_b2b_gap_min'; update public.settings set value = '14' where key = 'att_reg_guard_days';`);
  await db.query(fs.readFileSync(__dirname + "/../supabase/migrations/0019_pay_rules.sql", "utf8")); await db.query(fs.readFileSync(__dirname + "/../supabase/migrations/0036_policy_2027.sql", "utf8"));   // truncating profiles cascades to the pay tables
  await db.query(`insert into public.stores (name, brand_code, brand_name, city, region, mall_code, mall_name, login) values
    ('OWNDAYS SAIGON CENTER HCM','ODS','OWNDAYS','Hồ Chí Minh','South','SGCMAL','SAIGON CENTRE','store-ods-sgc'),
    ('NIKE SAIGON CENTER HCM','NIK','NIKE','Hồ Chí Minh','South',null,'SAIGON CENTRE','store-nik-sgc'),
    ('OWNDAYS PARC MALL HCM','ODS','OWNDAYS','Hồ Chí Minh','South','PRCMAL','PARC MALL','store-ods-prc'),
    ('SWAROVSKI VINCOM HA LONG QNI','SWA','SWAROVSKI','Quảng Ninh','North','VCCHLG','VINCOM HA LONG','store-swa-hl')`);
  await db.query(`insert into public.people (msnv, full_name, city, region, phone, cccd_last4, verified_at) values
    ('800101','NGUYEN VAN A','Hồ Chí Minh','South','0901000001','1234', '2026-10-07 10:00+07'),
    ('800102','TRAN THI B','Hồ Chí Minh','South','0901000002','2345', '2026-10-07 10:00+07'),
    ('800103','LE VAN C','Hồ Chí Minh','South','0901000003','3456', '2026-10-07 10:00+07'),
    ('800104','PHAM THI D','Hồ Chí Minh','South','0901000004','4567', '2026-12-05 10:00+07'),
    ('800105','VO VAN E','Quảng Ninh','North','0901000005','5678', '2026-10-07 10:00+07')`);
  const users = [["admin","admin"],["mgr","manager"],["hrbp","hrbp"],["lead","ta_lead"],["ta1","ta","lead"],["ta3","ta"],["cbl","cb_lead"],["cb","cb"],
    ["st_ods","requester","store","OWNDAYS SAIGON CENTER HCM"],["st_nik","requester","store","NIKE SAIGON CENTER HCM"]];
  for (const [u, role, x, y] of users) {
    const r = await db.query("insert into auth.users (email) values ($1) returning id", [u + "@pt.acfc.internal"]); U[u] = r.rows[0].id;
    const kind = role === "requester" ? x : null, store = role === "requester" ? y : null, lead = role === "ta" ? x : null;
    await db.query(`insert into public.profiles (id, username, display_name, role, requester_kind, store_id, lead_id, must_change_pw)
      values ($1,$2,$3,$4,$5,(select id from public.stores where name=$6),$7,false)`, [U[u], u.replace("_","-"), "User " + u, role, kind, store, lead ? U[lead] : null]);
  }
  await db.query(`insert into public.responsibilities (ta_id, ticket_type, brand_code, region) values ($1,'store','ODS','South'), ($2,'store','NIK','South')`, [U.ta1, U.ta3]);
}

// an approved store ticket with one filled slot per (date, msnv)
async function shift(store, start, end, date, msnv) {
  const t = (await q(`insert into public.tickets (code, type, region, city, store_id, brand_code, position, shift_start, shift_end, reason, status, requester_id)
     select 'T' || floor(random()*1e6)::int, 'store', s.region, s.city, s.id, s.brand_code, 'Part-time Sales Staff', $2, $3, 'Test', 'approved',
            (select id from public.profiles where store_id = s.id limit 1)
       from public.stores s where s.name = $1 returning id`, [store, start, end]))[0].id;
  const sl = (await q(`insert into public.slots (ticket_id, work_date, seq, status) values ($1, $2, 1, 'filled') returning id`, [t, date]))[0].id;
  const a = (await q(`insert into public.assignments (slot_id, msnv, assigned_by_name) values ($1, $2, 'test') returning id`, [sl, msnv]))[0].id;
  return a;
}
const line = async aid => (await q(`select * from public.att_lines where assignment_id = $1`, [aid]))[0];
const hhmm = x => x ? new Date(x).toTimeString().slice(0, 5) : null;

async function upload(user, rows, month = "2026-12", half = 1) {
  let r = await as(user, "pt_att_upload_begin", [{ month, half, file: "test.xlsx" }]);
  if (!r.ok) return r;
  const id = r.upload;
  r = await as(user, "pt_att_upload_rows", [id, JSON.stringify(rows)]);
  if (!r.ok) return r;
  return as(user, "pt_att_upload_finish", [id]);
}

(async () => {
  await db.connect();
  await seed();
  const ODS = "OWNDAYS SAIGON CENTER HCM", NIK = "NIKE SAIGON CENTER HCM", PRC = "OWNDAYS PARC MALL HCM";
  const M_ODS = "HCM ODS SAIGON CENTER", M_NIK = "HCM NIK SAIGON CENTER", M_PRC = "HCM ODS PARC MALL";

  console.log("• shifts + scans");
  const A = {};
  A.normal  = await shift(ODS, "17:00", "23:00", "2026-12-01", "800101");
  A.double  = await shift(ODS, "17:00", "23:00", "2026-12-01", "800102");
  A.splitA  = await shift(ODS, "08:00", "12:00", "2026-12-02", "800101");
  A.splitB  = await shift(ODS, "17:00", "22:00", "2026-12-02", "800101");
  A.strayA  = await shift(ODS, "08:00", "12:00", "2026-12-03", "800101");
  A.strayB  = await shift(ODS, "17:00", "22:00", "2026-12-03", "800101");
  A.b2bA    = await shift(ODS, "08:00", "12:00", "2026-12-04", "800101");
  A.b2bB    = await shift(NIK, "12:20", "17:00", "2026-12-04", "800101");
  A.outside = await shift(ODS, "17:00", "22:00", "2026-12-05", "800101");
  A.reg     = await shift(ODS, "09:00", "14:00", "2026-12-07", "800104");
  A.wrong   = await shift(ODS, "09:00", "14:00", "2026-12-08", "800102");
  A.mall    = await shift(ODS, "09:00", "14:00", "2026-12-09", "800102");
  A.night   = await shift(ODS, "22:00", "06:00", "2026-12-10", "800103");
  A.holiday = await shift(ODS, "09:00", "14:00", "2026-12-13", "800103");
  A.noscan  = await shift(ODS, "09:00", "14:00", "2026-12-12", "800103");
  await q(`insert into public.holidays_dated (d, name) values ('2026-12-13', 'Test holiday')`);
  ok(num((await q(`select planned_conv from public.slots s join public.assignments a on a.slot_id = s.id where a.id = $1`, [A.night]))[0].planned_conv) === 12,
     "slot planned converted hours: 22–06 = 8 night h × 1.5 = 12");

  const S = (msnv, d, t, m = M_ODS) => [msnv, d, t, m];
  const rows = [
    S("800101","2026-12-01","16:50"), S("800101","2026-12-01","23:10"),
    S("800102","2026-12-01","16:50"), S("800102","2026-12-01","17:10"), S("800102","2026-12-01","22:45"), S("800102","2026-12-01","23:10"),
    S("800101","2026-12-02","07:55"), S("800101","2026-12-02","22:10"),
    S("800101","2026-12-03","07:55"), S("800101","2026-12-03","12:05"), S("800101","2026-12-03","13:30"), S("800101","2026-12-03","16:50"), S("800101","2026-12-03","22:10"),
    S("800101","2026-12-04","07:58"), S("800101","2026-12-04","17:05", M_NIK),
    S("800101","2026-12-05","15:00"), S("800101","2026-12-05","17:02"), S("800101","2026-12-05","17:03"), S("800101","2026-12-05","22:01"),
    S("800101","2026-12-06","09:00"), S("800101","2026-12-06","15:00"),
    S("800104","2026-12-07","10:20"), S("800104","2026-12-07","14:03"),
    S("800102","2026-12-08","08:58", M_PRC), S("800102","2026-12-08","14:02", M_PRC),
    S("800102","2026-12-09","08:58", M_NIK), S("800102","2026-12-09","14:02", M_NIK),
    S("800103","2026-12-10","21:55"), S("800103","2026-12-11","06:05"),
    S("800103","2026-12-13","08:59"), S("800103","2026-12-13","14:01"),
    ["999999","2026-12-12","09:00","HCM ODS SAIGON CENTER"], ["999999","2026-12-12","14:00","HCM ODS SAIGON CENTER"],
    ["abc","2026-12-12","09:00","x"], ["800101","2027-03-01","09:00","x"]];

  console.log("• upload rights + build");
  let r = await upload("ta1", rows); ok(!r.ok && /Admin hoặc TA Lead/.test(r.error), "a TA cannot upload scans", r);
  r = await upload("lead", rows);
  ok(r.ok && r.rows === rows.length - 2 && r.bad === 2, "TA Lead uploads; bad code / out-of-period rows skipped", r);
  ok(r.ok && JSON.stringify(r.unknownCodes) === '["999999"]', "unknown MSNV reported", r.unknownCodes);
  const mac = await q(`select name, store_id, mall_key from public.machines order by name`);
  ok(mac.find(m => m.name === M_ODS).store_id && mac.find(m => m.name === M_NIK).store_id && mac.find(m => m.name === M_PRC).store_id, "machines matched to stores by name", mac);

  console.log("• pairing rules");
  let l = await line(A.normal);
  ok(hhmm(l.scan_in) === "16:50" && hhmm(l.scan_out) === "23:10" && num(l.w_conv) === 6.5 && num(l.a_conv) === 7 && l.w_pay === 169000 && l.rate === 26000,
     "17–23, scans 16:50/23:10 → official 6.5 (5 day + 1 night × 1.5), actual 7.0, pay 6.5 × 26,000", [l.w_conv, l.a_conv, l.w_pay, l.rate]);
  l = await line(A.double);
  ok(hhmm(l.scan_in) === "16:50" && hhmm(l.scan_out) === "23:10" && l.extra_scans.length === 2 && l.flags.includes("extra_scans") && num(l.w_conv) === 6.5,
     "double taps 16:50 · 17:10 · 22:45 · 23:10 → first In, last Out, 2 extra", l);
  let a1 = await line(A.splitA), a2 = await line(A.splitB);
  ok(hhmm(a1.scan_in) === "07:55" && !a1.scan_out && a1.flags.includes("missing_out") && !a2.scan_in && hhmm(a2.scan_out) === "22:10" && a2.flags.includes("missing_in")
     && num(a1.w_conv) === 0 && num(a2.w_conv) === 0, "split day 08–12 + 17–22, scans 07:55 / 22:10 → shift 1 In only, shift 2 Out only, never 14 h", [a1.flags, a2.flags]);
  a1 = await line(A.strayA); a2 = await line(A.strayB);
  ok(hhmm(a1.scan_out) === "13:30" && a1.flags.includes("over_end") && num(a1.w_conv) === 4 && hhmm(a2.scan_in) === "16:50" && num(a2.w_conv) === 5,
     "stray 13:30 (1.5 h after shift 1, within 4 h) = shift 1's actual Out; official stays 4.0", [a1.scan_out, a1.flags, a1.w_conv, a2.w_conv]);
  a1 = await line(A.b2bA); a2 = await line(A.b2bB);
  ok(hhmm(a1.scan_out) === "12:00" && a1.out_src === "b2b" && hhmm(a2.scan_in) === "12:20" && a2.in_src === "b2b" && a1.b2b_state === "pending"
     && num(a1.w_conv) === 4 && num(a2.w_conv) === 4.5 && a1.flags.includes("b2b"), "back-to-back across 2 stores, no handover scan → standard times, Liền ca pending", [a1, a2].map(x => [x.scan_in, x.scan_out, x.w_conv]));
  l = await line(A.outside);
  ok(l.outside_scans.length === 1 && hhmm(l.outside_scans[0]) === "15:00" && hhmm(l.scan_in) === "17:02" && l.flags.includes("outside_scans"),
     "scan 2 h before the start (> 30 min) → note on the shift, not its In; 17:02/17:03 merged", l);
  const ex = (await q(`select * from public.att_lines where kind = 'extra' and msnv = '800101'`))[0];
  ok(ex && num(ex.w_conv) === 0 && num(ex.a_conv) === 6 && ex.flags.includes("no_shift"), "scans with no shift → extra line, official 0 h, actual 6 h", ex && [ex.w_conv, ex.a_conv]);
  l = await line(A.reg);
  ok(hhmm(l.scan_in) === "09:00" && l.in_src === "reg" && hhmm(l.scan_out) === "14:03" && num(l.w_conv) === 5 && l.flags.includes("registration"),
     "registration day (first scan within 14 days of verification) → In = standard start", [l.scan_in, l.in_src, l.w_conv]);
  ok((await line(A.wrong)).flags.includes("wrong_location"), "scans at another mall's machine → wrong location ⚠");
  ok(!(await line(A.mall)).flags.includes("wrong_location"), "scans at another store's machine in the same mall → fine");
  l = await line(A.night);
  ok(num(l.w_reg_night) === 8 && num(l.w_conv) === 12 && hhmm(l.scan_out) === "06:05", "overnight 22–06 → 8 night h → 12 converted", [l.w_reg_night, l.w_conv]);
  l = await line(A.holiday);
  ok(num(l.w_hol_day) === 5 && num(l.w_conv) === 15, "holiday 09–14 → 5 holiday h × 3 = 15", [l.w_hol_day, l.w_conv]);
  ok((await line(A.noscan)).flags.includes("no_scan"), "assigned, no scan → no_scan");

  console.log("• upload hands the timesheets to the stores");
  const b1 = (await line(A.normal)).batch_id, bt = async id => (await q(`select * from public.att_batches where id = $1`, [id]))[0];
  let B = await bt(b1), c;
  ok(B.status === "draft" && r.build.waiting >= 2, "an upload does not send anything to the stores", [B.status, r.build]);
  c = await as("st_ods", "pt_counts"); ok(c.attTodo.length === 0 && c.unread === 0 && !(await as("st_ods", "pt_att_batch", [b1])).ok, "…no notification, no To-do, not visible", c);
  c = await as("ta1", "pt_counts"); ok(c.attDraft === 1, "TA: unsent counter covers only their stores", c);
  ok(!(await as("st_ods", "pt_att_send", ["2026-12", 1, null])).ok && !(await as("hrbp", "pt_att_send", ["2026-12", 1, null])).ok, "store and HRBP cannot send");
  r = await as("ta3", "pt_att_send", ["2026-12", 1, b1]); ok(!r.ok, "TA of another brand cannot send it", r);
  r = await as("ta1", "pt_att_send", ["2026-12", 1, null]); ok(r.ok && r.sent === 1, "TA sends their own stores only", r);
  r = await as("ta3", "pt_att_send", ["2026-12", 1, (await line(A.b2bB)).batch_id]); ok(r.ok && r.sent === 1, "one timesheet can be sent on its own", r);
  r = await as("ta1", "pt_att_send", ["2026-12", 1, null]); ok(!r.ok, "nothing left to send", r);
  B = await bt(b1);
  ok(B.status === "with_store" && Math.abs(new Date(B.due_at) - Date.now() - 2 * 864e5) < 6e4, "ODS timesheet starts with the store, 2 days", [B.status, B.due_at]);
  const swa = (await q(`select b.* from public.att_batches b join public.stores s on s.id = b.store_id where s.name = $1`, [PRC]))[0];
  ok(!swa || swa.status === "store_done", "a store without an account starts at TA", swa && swa.status);
  c = await as("st_ods", "pt_counts"); ok(c.attTodo.length === 1 && c.attTodo[0].id == b1 && c.unread === 1, "store: a To-do and one notification", c);
  await as("st_ods", "pt_inbox_read", [null]); c = await as("st_ods", "pt_counts"); ok(c.attTodo.length === 1, "reading the notification does not clear the To-do", c);
  let v = await as("st_ods", "pt_att_batch", [b1]);
  ok(v.ok && v.can.verify && v.can.edit && !v.can.submit && !v.can.take && v.pay === false && v.lines.length >= 15, "store sees its timesheet (no pay), can edit and verify", v.can);
  ok(!(await as("st_nik", "pt_att_batch", [b1])).ok, "another store cannot see it");
  ok(!(await as("cb", "pt_att_batch", [b1])).ok, "C&B cannot see an unconfirmed timesheet");

  console.log("• the store corrects its lines");
  const sA = await line(A.splitA), save = (u, p) => as(u, "pt_att_line_save", [p]);
  r = await save("ta1", { line: sA.id, out: "2026-12-02T12:00", reason: "x" }); ok(!r.ok, "TA cannot edit while the store has it", r);
  r = await save("st_nik", { line: sA.id, out: "2026-12-02T12:00", reason: "x" }); ok(!r.ok, "another store cannot edit the line", r);
  r = await save("st_ods", { line: sA.id, out: "2026-12-02T12:00" }); ok(!r.ok && /lý do/.test(r.error), "a store change needs a reason", r);
  r = await save("st_ods", { line: sA.id, out: "2026-12-02T12:00", reason: "Quên chấm ra" });
  ok(r.ok && num(r.line.w.conv) === 4 && r.line.adjRole === "store" && r.line.log.length === 1 && r.line.pay === null, "store sets the missing Out → 4.0 h, logged, no pay shown", r.line);
  r = await save("st_ods", { line: a1.id, b2b: "confirm" }); ok(!r.ok, "Liền ca stays with TA", r);
  const askLine = (await line(A.noscan)).id;
  r = await upload("lead", rows);
  ok(r.ok && hhmm((await line(A.splitA)).adj_out) === "12:00" && num((await line(A.splitA)).w_conv) === 4, "uploading again keeps the store's changes", r);
  ok((await bt(b1)).status === "with_store", "…and does not notify the store twice", r.build);
  ok((await q(`select count(*) n from public.scan_uploads where month = '2026-12-01' and half = 1`))[0].n == 1, "the older upload of the period is replaced");
  r = await as("ta1", "pt_att_submit", [b1]); ok(!r.ok, "TA cannot send to HRBP before the store answers", r);
  r = await as("ta1", "pt_att_take", [b1]); ok(!r.ok, "TA cannot take over before the store is late", r);
  r = await as("st_ods", "pt_att_verify", [b1]); ok(r.ok && r.adjusted === 1 && (await line(A.noscan)).store_status === "ok", "store sends it to TA; lines it left alone count as agreed", r);
  c = await as("st_ods", "pt_counts"); ok(c.attTodo.length === 0, "the store's To-do is gone once it is sent", c);
  r = await save("st_ods", { line: sA.id, out: "2026-12-02T12:30", reason: "x" }); ok(!r.ok, "the store can no longer edit", r);
  ok(!(await as("st_ods", "pt_att_verify", [b1])).ok, "…nor send it twice");

  console.log("• TA checks, returns to the store, sends to HRBP");
  c = await as("ta1", "pt_counts"); ok(c.attTa >= 1 && c.attHr === 0, "TA: To-do counter", c);
  r = await save("ta3", { line: a1.id, b2b: "confirm" }); ok(!r.ok, "TA of another brand cannot edit", r);
  r = await as("ta1", "pt_att_submit", [b1]); ok(!r.ok && /Liền ca/.test(r.error), "sending is blocked while Liền ca is unconfirmed", r);
  r = await as("ta3", "pt_att_return", [b1, "x", "[]"]); ok(!r.ok, "TA of another brand cannot return it", r);
  r = await as("ta1", "pt_att_return", [b1, "", "[]"]); ok(!r.ok && /lý do/.test(r.error), "returning needs a reason or a line", r);
  r = await as("ta1", "pt_att_return", [b1, "", JSON.stringify([{ line: sA.id, note: "Ra lúc 12:00 hay 12:30?" }])]); ok(r.ok && r.lines === 1, "TA returns one line to the store", r);
  l = await line(A.splitA); ok(l.ta_note && l.store_status === "pending" && hhmm(l.adj_out) === "12:00" && (await line(A.normal)).store_status === "ok", "…with a note; the store's figure stays, other lines stay agreed", l.ta_note);
  c = await as("st_ods", "pt_counts"); ok(c.attTodo.length === 1 && c.attTodo[0].back === true, "back in the store's To-do", c.attTodo);
  r = await save("st_ods", { line: askLine, in: "2026-12-12T09:00", out: "2026-12-12T14:00", reason: "Đã hỏi lại nhân viên" }); ok(r.ok && num(r.line.w.conv) === 5, "store fixes another line", r.line && r.line.w);
  r = await save("st_ods", { line: askLine, clear: true }); ok(r.ok && r.line.adjRole === null && r.line.log.length === 2, "a change can be undone and is logged", r.line);
  r = await as("st_ods", "pt_att_verify", [b1]); ok(r.ok, "store sends it again", r);
  r = await save("ta1", { line: a1.id, b2b: "confirm" }); ok(r.ok && r.line.b2b === "confirmed", "TA confirms Liền ca");
  r = await save("ta1", { line: sA.id, out: "2026-12-02T11:30", reason: "Camera" }); ok(r.ok && r.line.adjRole === "ta" && r.line.log.length === 2 && r.line.log[0].role === "store", "TA corrects the store's figure; both stay in the log", r.line && r.line.log);
  const disputeLine = askLine;

  console.log("• a late store");
  const nikBatch = (await line(A.b2bB)).batch_id;
  ok((await bt(nikBatch)).status === "with_store", "NIKE is still with its store");
  await q(`update public.att_batches set due_at = now() - interval '1 hour' where id = $1`, [nikBatch]);
  c = await as("ta3", "pt_counts"); ok(c.attLate === 1, "TA: late counter", c);
  v = await as("ta3", "pt_att_batch", [nikBatch]); ok(v.can.take && !v.can.edit && v.batch.overdue, "TA may take over", v.can);
  ok((await as("st_nik", "pt_att_batch", [nikBatch])).can.verify, "the late store can still answer until TA takes over");
  r = await as("ta3", "pt_att_take", [nikBatch]); ok(r.ok && (await line(A.b2bB)).store_status === "no_answer", "taken over: lines marked “Cửa hàng chưa xác nhận”", r);
  ok(!(await as("st_nik", "pt_att_batch", [nikBatch])).can.verify, "the store is locked then");
  r = await save("ta3", { line: a2.id, b2b: "split" });
  ok(r.ok && r.line.scanIn === null && r.line.flags.includes("b2b"), "TA splits its half of the pair → standard In removed", r.line && r.line.scanIn);
  await q(`update public.pay_cycles set store_deadline = (now() - interval '1 hour') at time zone 'Asia/Ho_Chi_Minh' where code = '2026-12'`);
  r = await as("ta3", "pt_att_return", [nikBatch, "x", "[]"]); ok(!r.ok && /quá hạn/.test(r.error), "no return to the store after the cycle deadline", r);
  await q(`update public.pay_cycles set store_deadline = '2027-01-07 14:00' where code = '2026-12'`);
  r = await as("ta1", "pt_att_submit", [b1]); ok(r.ok, "TA sends to HRBP", r);
  c = await as("hrbp", "pt_counts"); ok(c.attHr === 1, "HRBP: To-do counter", c);
  r = await as("hrbp", "pt_att_preview", [b1]);
  ok(r.ok && num(r.adjusted) >= 2 && num(r.extraHours) > 0 && num(r.disputed) === 0, "HRBP warning box: adjusted lines, extra hours/pay", r);
  r = await as("hrbp", "pt_att_decide", [b1, JSON.stringify({ rejects: [{ line: sA.id, note: "Không có bằng chứng" }] })]);
  ok(r.ok && r.status === "returned" && r.rejected === 1, "HRBP rejects one line → back to TA", r);
  l = await line(A.splitA);
  ok(l.hrbp_status === "rejected" && !l.adj_out && num(l.w_conv) === 0, "rejected line goes back to the machine figure (0 h)", [l.adj_out, l.w_conv]);
  ok(l.adj_log.length === 3 && l.adj_log[2].act === "reject", "the rejection is in the line's history", l.adj_log);
  ok((await as("ta1", "pt_att_batch", [b1])).can.sendBack, "TA may also pass it on to the store");
  r = await as("ta1", "pt_att_submit", [b1]); ok(r.ok, "TA resubmits", r);
  r = await as("hrbp", "pt_att_decide", [b1, JSON.stringify({ acceptAll: true })]); ok(r.ok && r.status === "confirmed", "HRBP confirms all", r);
  v = await as("cb", "pt_att_batch", [b1]); ok(v.ok && v.pay === true, "C&B sees the confirmed timesheet with pay");
  r = await as("ta1", "pt_att_line_save", [{ line: sA.id, b2b: "confirm" }]); ok(!r.ok, "confirmed timesheet is locked for TA", r);
  r = await as("st_ods", "pt_att_late", [disputeLine, true, "Đã kiểm tra lại, đúng là vắng"]); ok(r.ok, "store updates one line once after HRBP decided", r);
  ok((await q(`select status from public.att_batches where id = $1`, [b1]))[0].status === "submitted", "…which sends it back to HRBP");
  r = await as("st_ods", "pt_att_late", [disputeLine, false, "lần 2"]); ok(!r.ok, "…only once per line", r);
  r = await as("hrbp", "pt_att_decide", [b1, JSON.stringify({ acceptAll: true })]); ok(r.ok && r.status === "confirmed", "HRBP confirms again");
  r = await upload("lead", rows);
  ok(r.ok && r.build.locked >= 14 && hhmm((await line(A.splitA)).scan_in) === "07:55", "re-upload leaves a confirmed timesheet untouched", r.build);
  r = await as("ta1", "pt_att_reopen", [b1, "x"]); ok(!r.ok, "a TA cannot reopen");
  r = await as("hrbp", "pt_att_reopen", [b1, ""]); ok(!r.ok, "reopen needs a reason");
  r = await as("hrbp", "pt_att_reopen", [b1, "Sai số"]); ok(r.ok && (await bt(b1)).status === "store_done", "reopened → back to TA");
  r = await as("ta1", "pt_att_submit", [b1]); r = await as("hrbp", "pt_att_decide", [b1, JSON.stringify({ acceptAll: true })]); ok(r.ok && r.status === "confirmed", "…and confirmed again", r);

  console.log("• View 1, cap, admin");
  r = await as("lead", "pt_att_people", ["2026-12"]);
  let p1 = r.people && r.people.find(p => p.msnv === "800103");
  ok(r.ok && p1 && num(p1.conv) === 27 && p1.pay === null && r.forecast === true, "View 1 for TA Lead: hours only, forecast after the 1–15 import", p1);
  r = await as("hrbp", "pt_att_people", ["2026-12"]); p1 = r.people.find(p => p.msnv === "800103");
  ok(p1 && num(p1.pay) > 0, "View 1 for HRBP shows pay", p1);
  ok(!(await as("ta1", "pt_att_people", ["2026-12"])).ok, "a TA has no View 1");
  ok(num((await q(`select private.hours_used('800103', '2026-12-01') h`))[0].h) === 12 + 15 + 5,
     "monthly cap counts converted hours (12 night + 15 holiday + 5 planned for the no-scan shift)");
  r = await as("lead", "pt_att_setting_save", ["att_reach_before_min", 45]); ok(r.ok, "TA Lead sets scan reach", r);
  r = await as("lead", "pt_att_setting_save", ["pay_threshold", 5000000]); ok(!r.ok, "TA Lead cannot set the pay threshold", r);
  r = await as("cbl", "pt_att_setting_save", ["pay_threshold", 5000000]); ok(r.ok, "C&B Lead sets the pay threshold", r);
  r = await as("cbl", "pt_att_setting_save", ["max_hours_month", 90]); ok(r.ok, "C&B Lead sets the monthly cap", r);
  r = await as("hrbp", "pt_pay_rate_save", [{ positions: ["store"], areas: [], rate: 27000 }]); ok(!r.ok, "HRBP cannot edit rates", r);
  const usedRate = (await line(A.normal)).rate_id;
  r = await as("cbl", "pt_pay_rate_save", [{ id: usedRate, positions: [], areas: [], rate: 25000, to: "2026-12-31" }]);
  ok(!r.ok && /đã chốt/.test(r.error), "a rate used by a confirmed timesheet is locked", r);
  r = await as("lead", "pt_holiday_save", [{ kind: "dated", d: "2027-02-06", name: "Tết Nguyên Đán" }]); ok(r.ok, "TA Lead adds a holiday", r);
  r = await as("admin", "pt_att_admin"); ok(r.ok && r.rates.length >= 4 && r.cycles.length >= 4 && r.edit.rates && r.machines.length === 3, "Admin screen data", r.edit);
  r = await as("cbl", "pt_pay_cycle_save", [{ code: "2026-12-E1", kind: "early", month: "2026-12", half: 1, msnv: ["800101"],
    storeDeadline: "2026-12-18T14:00", cbDeadline: "2026-12-19", payDate: "2026-12-31" }]);
  ok(r.ok, "C&B Lead adds an early-pay cycle by hand", r);

  console.log("• export");
  const cyc = (await q(`select id from public.pay_cycles where code = '2026-12'`))[0].id;
  r = await as("cb", "pt_att_export_check", [cyc]); ok(r.ok && num(r.people) >= 3, "C&B export check counts confirmed people", r);
  r = (await q(`select public.pt_att_export_data($1, $2, 'within') r`, [U.cb, cyc]))[0].r;
  const pa = r.people.find(p => p.msnv === "800101");
  ok(r.ok && pa && num(pa.paidEarly) > 0 && r.stores.length >= 3, "export data: per person (with early-pay column) + per store", pa);
  ok((await as("cb", "pt_att_export_data", [U.cb, cyc, "within"])).ok === false, "export data is not callable from the site");

  console.log(`\n${pass} passed, ${fail} failed`);
  await db.end();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
