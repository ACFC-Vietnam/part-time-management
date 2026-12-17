// Import + mirror tests (run after db.test.js seeds data)
const { Client } = require("pg");
const db = new Client({ host: "/tmp", port: 5499, user: "postgres", database: "ptr" });
let pass = 0, fail = 0; const ok = (c, n, x) => { if (c) pass++; else { fail++; console.log("  ✗", n, JSON.stringify(x || "").slice(0, 300)); } };
(async () => {
  await db.connect();
  const payload = { tickets: [
    { legacy_code: "ODS_SGCMAL_PT_0900_1700", month: "202701", type: "store", store: "OWNDAYS SAIGON CENTER HCM", start: "09:00", end: "17:00", reason: "Thiếu nhân sự", note: "Ca xoay", by: "RRT",
      days: [{ date: "2027-01-02", slots: [{ seq: 1, status: "filled", legacy_id: "ODS_SGCMAL_PT_0900_1700_20270102_01", msnv: "800101", name: "NGUYEN VAN A", ta: "Mai Hoang Thao Loan" }, { seq: 2, status: "open", legacy_id: "ODS_SGCMAL_PT_0900_1700_20270102_02" }]},
             { date: "2027-01-03", slots: [{ seq: 1, status: "cancelled", legacy_id: "x3" }, { seq: 2, status: "filled", msnv: "899999", name: "NEW PERSON" }]}] },
    { legacy_code: "AUD_PRCMAL_PT_0800_2200", month: "202701", type: "audit", store: "OWNDAYS PARC MALL HCM", start: "08:00", end: "22:00", reason: "Kiểm kê", days: [{ date: "2027-01-05", slots: [{ seq: 1, status: "open" }] }] },
    { legacy_code: "BAD", month: "202701", type: "store", store: "NO SUCH STORE", start: "08:00", end: "12:00", days: [] }] };
  await db.query("begin; set local role service_role;");
  let r = (await db.query("select public.pt_import_rrt($1, false) r", [payload])).rows[0].r;
  await db.query("commit");
  ok(r.tickets === 2 && r.slots === 5 && r.assignments === 2 && r.newPeople === 1 && r.errors.length === 1, "import counts", r);
  await db.query("begin; set local role service_role;");
  r = (await db.query("select public.pt_import_rrt($1, false) r", [payload])).rows[0].r; await db.query("commit");
  ok(r.tickets === 0 && r.skipped === 2, "re-run skips", r);
  await db.query("begin; set local role service_role;");
  r = (await db.query("select public.pt_import_rrt($1, true) r", [payload])).rows[0].r; await db.query("commit");
  ok(r.tickets === 2, "replace re-imports", r);
  const t = (await db.query("select t.*, (select requester_id from public.tickets where id=t.id) req from public.tickets t where legacy_code='ODS_SGCMAL_PT_0900_1700'")).rows;
  ok(t.length === 1 && t[0].req && t[0].status === "approved", "store ticket linked to store account", t[0]);
  const days = (await db.query("select work_date::text, requested, headcount from public.ticket_days where ticket_id=$1 order by 1", [t[0].id])).rows;
  ok(days[1].requested === 2 && days[1].headcount === 1, "cancelled slot lowers headcount", days);
  await db.query("begin; set local role service_role;");
  const m = (await db.query("select * from public.mirror_slots where request_code like 'ODS_SGCMAL%' order by work_date, seq")).rows; await db.query("commit");
  ok(m.length === 4 && m[0].request_id === "ODS_SGCMAL_PT_0900_1700_20270102_01" && m[0].full_name === "NGUYEN VAN A", "mirror view", m[0]);
  const aud = (await db.query("select store_id, type from public.tickets where legacy_code='AUD_PRCMAL_PT_0800_2200'")).rows[0];
  ok(aud.type === "audit" && aud.store_id === null, "AUD imported as pool", aud);
  const snap = (await db.query("select count(*)::int n from public.tickets where legacy_code is not null and ft_at_submit is not null")).rows[0].n;
  ok(snap === 0, "imported RRT tickets have no FT snapshot", snap);
  await db.query("begin; set local role service_role;");
  r = (await db.query(`select public.pt_ft_replace('[{"store":"OWNDAYS SAIGON CENTER HCM","position":"SA"}]'::jsonb) r`)).rows[0].r; await db.query("commit");
  ok(r.rows === 1 && r.matched === 1, "service role (Apps Script) can replace FT data", r);
  await db.query("begin; set local role authenticated;");
  try { await db.query("select public.pt_ft_replace('[]'::jsonb)"); ok(false, "authenticated can't replace FT"); } catch (e) { ok(/permission|not allowed/.test(e.message), "authenticated can't replace FT"); }
  await db.query("rollback");
  await db.query("begin; set local role authenticated;");
  try { await db.query("select * from public.mirror_slots"); ok(false, "authenticated blocked from mirror"); } catch (e) { ok(/permission/.test(e.message), "authenticated blocked from mirror"); }
  await db.query("rollback");
  await db.query("begin; set local role authenticated;");
  try { await db.query("select public.pt_import_rrt('{}'::jsonb)"); ok(false, "authenticated can't import"); } catch (e) { ok(/permission|not allowed/.test(e.message), "authenticated can't import"); }
  await db.query("rollback");
  console.log(`${pass} passed, ${fail} failed`); await db.end(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
