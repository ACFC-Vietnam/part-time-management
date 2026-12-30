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
  // 0030: repeatable RRT sync
  const sync = async p => { await db.query("begin; set local role service_role;"); const x = (await db.query("select public.pt_rrt_sync($1) r", [JSON.stringify(p)])).rows[0].r; await db.query("commit"); return x; };
  const two = JSON.parse(JSON.stringify(payload.tickets.slice(0, 2)));
  r = await sync({ tickets: two }); ok(r.same === 2 && r.created === 0, "sync: nothing changed", r);
  const id0 = (await db.query("select id from public.tickets where legacy_code='ODS_SGCMAL_PT_0900_1700'")).rows[0].id;
  two[0].days[0].slots[0].status = "cancelled"; Object.assign(two[0].days[0].slots[1], { status: "filled", msnv: "800101", name: "NGUYEN VAN A" }); two[0].days[1].slots.pop();
  r = await sync({ tickets: two }); ok(r.updated === 1 && r.same === 1, "sync: one request updated in place", r);
  const sl = (await db.query("select s.work_date::text d, s.seq, s.status, (select msnv from public.assignments a where a.slot_id=s.id and released_at is null) m from public.slots s where ticket_id=$1 order by 1,2", [id0])).rows;
  ok(sl.length === 4 && sl[0].status === "cancelled" && !sl[0].m && sl[1].status === "filled" && sl[1].m === "800101" && sl[3].status === "cancelled" && !sl[3].m, "sync: filled, cancelled and deleted shifts", sl);
  const hc = (await db.query("select headcount from public.ticket_days where ticket_id=$1 order by work_date", [id0])).rows.map(x => x.headcount); ok(hc.join() === "1,0", "sync: headcount follows", hc);
  await db.query("insert into public.ticket_log (ticket_id, actor_name, action, message) values ($1, 'TA', 'assigned', 'x')", [id0]);
  two[0].days[0].slots[1].status = "open"; r = await sync({ tickets: two }); ok(r.kept === 1 && r.updated === 0, "sync: a request edited on the site is kept", r);
  r = await sync({ tickets: [], all_keys: [], from: "2026-12-01" }); ok(r.removed === 1, "sync: a request deleted from the RRT is cancelled, the edited one is not", r);
  await db.query("begin; set local role authenticated;");
  try { await db.query("select public.pt_rrt_sync('{}'::jsonb)"); ok(false, "authenticated can't sync RRT"); } catch (e) { ok(/permission/.test(e.message), "authenticated can't sync RRT"); }
  await db.query("rollback");
  await db.query("begin; set local role authenticated;");
  try { await db.query("select public.pt_import_rrt('{}'::jsonb)"); ok(false, "authenticated can't import"); } catch (e) { ok(/permission|not allowed/.test(e.message), "authenticated can't import"); }
  await db.query("rollback");
  console.log(`${pass} passed, ${fail} failed`); await db.end(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
