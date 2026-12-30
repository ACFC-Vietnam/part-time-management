// Headcount (0031): upload, matching, figures, rights. Runs in one transaction that is rolled back. Needs the data of db.test.js / e2e-seed.js.
const { Client } = require("pg");
const db = new Client({ host: "/tmp", port: 5499, user: "postgres", database: "ptr" });
let pass = 0, fail = 0; const ok = (c, n, x) => { if (c) pass++; else { fail++; console.log("  ✗", n, JSON.stringify(x || "").slice(0, 400)); } };
(async () => {
  await db.connect(); await db.query("begin");
  const q = async (s, p) => (await db.query(s, p)).rows;
  await db.query("delete from public.hc_uploads where true"); await db.query("delete from public.hc_map where true"); await db.query("delete from public.hc_hired where true"); await db.query("delete from public.ft_open_requests where true");
  const role = async r => (await q("select id from public.profiles where role::text=$1 and active limit 1", [r]))[0].id;
  const as = async (r, fn, args) => { await db.query("savepoint s"); try { await db.query("select set_config('request.jwt.claim.sub',$1,true)", [await role(r)]); await db.query("set local role authenticated");
    const x = (await q(`select public.${fn}(${args.map((_, i) => "$" + (i + 1)).join(",")}) r`, args.map(a => a !== null && typeof a === "object" ? JSON.stringify(a) : a)))[0].r; await db.query("reset role"); return x; }
    catch (e) { await db.query("rollback to savepoint s"); await db.query("reset role"); return { ok: false, error: e.message }; } };
  for (const x of ["cb", "ta_lead", "ta", "manager"])      // roles the seed may not have: borrow a requester account
    if (!(await q("select 1 from public.profiles where role::text=$1 and active", [x])).length)
      await db.query("update public.profiles set role=$1::public.user_role, requester_kind=null, store_id=null, active=true, region='South' where id=(select id from public.profiles where role='requester' and (requester_kind<>'store' or store_id is distinct from (select id from public.stores where name='OWNDAYS SAIGON CENTER HCM')) order by created_at desc limit 1)", [x]);
  const [{ y, d }] = await q("select extract(year from private.today())::int y, (private.today()-11)::text d");
  const st = (await q("select id::int, name from public.stores where name = 'OWNDAYS SAIGON CENTER HCM'"))[0], st2 = (await q("select id::int,name from public.stores where id<>$1 order by id limit 1", [st.id]))[0];
  let r = await as("hrbp", "pt_hc_upload", [{ kind: "plan", year: y, file: "p.xlsx", rows: [["Owndays  Saigon Center HCM", "ODS", "Active", "", "SA - Sales Associate", 5], [st.name, "ODS", "Active", "", "VMI - VM In-store", 1], ["OWNDAYS OTHER NAME", "ODS", "Active", "", "", 4], ["BRAND NEW HCM", "ODS", "New Store", "2027-06-01", "", 3]] }]);
  ok(r.ok && r.stores === 3 && r.total === 13, "plan saved; same store in two spellings is one", r);
  r = await as("cb", "pt_hc_upload", [{ kind: "actual", asOf: d, file: "a.xlsx", rows: [[st.name, "", "", "", "Sales Associate", 3], [st.name + " - CS", "", "", "", "Cashier", 1], [st.name, "", "", "", "Sales Associate cum Cashier", 1], ["OWNDAYS OTHER NAME", "", "", "", "Area VM Instore", 2]] }]);
  ok(r.ok && r.stores === 2 && r.total === 7, "C&B uploads the actual list; ' - CS' belongs to the store", r);
  await db.query("select public.pt_hc_hired_replace($1::jsonb)", [JSON.stringify([{ store: st.name, position: "Sales Associate", kind: "done", on_date: (await q("select (private.today()-2)::text x"))[0].x }, { store: st.name, position: "Cashier", kind: "done", on_date: (await q("select (private.today()-30)::text x"))[0].x }, { store: st.name, position: "Sales Associate", kind: "accept", on_date: null }])]);
  r = await as("ta_lead", "pt_hc_page", [null]); if (!r.ok) throw new Error(r.error); let row = r.rows.find(x => x.id === st.id);
  ok(r.view && row && row.plan === 6 && row.actual === 5 && row.done === 1 && row.accept === 1, "plan, actual, hired after the file date, accepted", row);
  ok(r.unmatched.length === 2 && r.unmatched.find(u => u.key === "BRAND NEW HCM").isNew && !r.unmatched.find(u => u.key === "OWNDAYS OTHER NAME").isNew, "unmatched: one to match, one planned new store", r.unmatched);
  r = await as("hrbp", "pt_hc_map", [{ key: "OWNDAYS OTHER NAME", store: st2.name }]); ok(r.ok, "match a name", r);
  r = await as("manager", "pt_hc_page", [null]); row = r.rows.find(x => x.id === st2.id); ok(row && row.plan === 4 && row.actual === 2 && r.unmatched.length === 1, "matched figures appear at once", row);
  r = await as("hrbp", "pt_hc_store", [st.id, null]); const p = Object.fromEntries(r.positions.map(x => [x.pos, x]));
  ok(p["Sales Associate"].plan === 5 && p["Sales Associate"].actual === 4 && p["Sales Associate"].done === 1 && p["VM In-Store"].plan === 1 && p.Cashier.actual === 1 && p.Cashier.done === 0, "by position, titles merged", r.positions);
  for (const [pos, back] of [["Cashier", 4], ["Cashier", 40]]) await db.query("insert into public.ft_open_requests (store_id, store_name, position, req_date) values ($1,$2,$3,private.today()-$4::int)", [st.id, st.name, pos, back]);
  await db.query("insert into public.hc_hired (skey, store_name, position, kind, on_date) select skey, store_name, 'Cashier', 'done', private.today()+3 from public.hc_hired limit 1");
  r = await as("hrbp", "pt_hc_store", [st.id, null]); ok(r.sum.opened === 1 && r.sum.open === 2 && r.sum.done === 1 && r.sum.accept === 2, "since the actual file: 1 new request, 1 joined, 2 accepted", r.sum);
  ok(r.changes.length === 4 && r.changes.filter(c => c.k === "accept").length === 2 && r.changes.filter(c => c.k === "open").length === 1, "the list holds the same changes, not older ones", r.changes);
  // Cancel / On hold since the actual file (0035). d = cut-off, 11 days ago
  await db.query("delete from public.ft_status where true"); await db.query("delete from public.ft_left where true");
  const D = async n => (await q("select (private.today()+$1::int)::text x", [n]))[0].x, ftSync = rows => db.query("select public.pt_ft_replace($1::jsonb)", [JSON.stringify(rows)]), offSync = rows => db.query("select public.pt_ft_status_replace($1::jsonb)", [JSON.stringify(rows)]);
  const R = (id, back) => ({ req_id: id, store: st.name, position: "Cashier", req_date: back }), old = await D(-40), sum = async () => (await as("hrbp", "pt_hc_store", [st.id, null])).sum;
  await ftSync([R("A", old), R("B", old), R("C", old)]); await ftSync([R("B", old), R("C", old)]);
  let off = [{ ...R("A", old), kind: "cancel" }, { ...R("OLD", old), kind: "cancel" }, { ...R("OLD", old), kind: "cancel" }, { ...R("NEW", await D(-5)), kind: "cancel" }, { ...R("H1", old), kind: "hold", on_date: await D(-3) }, { ...R("H2", old), kind: "hold", on_date: await D(-20) }];
  await offSync(off); r = await sum(); ok(r.cancel === 2 && r.hold === 1, "first sync: left Processing or asked after the cut-off count, old ones don't", r);
  off = off.concat({ ...R("B", old), kind: "hold" }); await offSync(off); r = await sum(); ok(r.hold === 2, "a later change counts from the day it is seen", r);
  await offSync(off.map(x => ({ ...x, position: "Sales Associate" }))); r = await sum(); ok(r.cancel === 2 && r.hold === 2, "editing a row is not a change", r);
  await offSync(off.filter(x => x.req_id !== "OLD")); await offSync(off); r = await sum(); ok(r.cancel === 2, "a row that drops out and returns is not a change", r);
  await offSync([]); r = await sum(); ok(r.cancel === 2, "an empty read changes nothing", r); await offSync(off.filter(x => x.req_id !== "H1")); r = await sum(); ok(r.hold === 1, "back to recruiting: no longer on hold", r);
  await ftSync([]); ok((await q("select count(*)::int n from public.ft_left"))[0].n === 1, "an empty full-time read is not 'everything left'");
  r = await as("hrbp", "pt_hc_store", [st.id, null]); ok(r.changes.filter(c => c.k === "cancel").length === 2 && r.changes.filter(c => c.k === "hold").length === 1, "listed in the details", r.changes);
  r = await as("hrbp", "pt_ft_status_replace", [[]]); ok(!r.ok, "website users can't write statuses");
  r = await as("cb", "pt_hc_page", [null]); ok(r.ok && !r.view && r.rows.length === 0, "C&B uploads but sees no store figures", r.rows);
  r = await as("ta", "pt_hc_page", [null]); ok(!r.ok, "TA has no headcount page"); r = await as("requester", "pt_hc_page", [null]); ok(!r.ok, "stores have no headcount page");
  r = await as("ta", "pt_hc_store", [st.id, null]); ok(!r.ok, "TA can't read a store's headcount");
  const t = (await q("select id from public.tickets where store_id=$1 and type='store' limit 1", [st.id]))[0];
  if (t) for (const [who, has] of [["hrbp", true], ["ta", false]]) { await db.query("select set_config('request.jwt.claim.sub',$1,true)", [await role(who)]); const j = (await q("select private.ticket_json(t, private.today()) j from public.tickets t where id=$1", [t.id]))[0].j; ok(!!j.hc === has && (!has || j.hc.plan === 6), "ticket figures for " + who, j.hc); }
  r = await as("hrbp", "pt_hc_upload", [{ kind: "plan", year: y, file: "p2.xlsx", rows: [[st.name, "ODS", "Active", "", "", 9]] }]); r = await as("hrbp", "pt_hc_page", [null]);
  ok(r.uploads.filter(u => u.kind === "plan").length === 1 && r.rows.find(x => x.id === st.id).plan === 9, "a new file for the same year replaces the old one", r.uploads);
  r = await as("ta_lead", "pt_hc_upload_delete", [r.uploads[0].id]); ok(!r.ok, "only the uploader or Admin deletes");
  r = await as("hrbp", "pt_hc_upload", [{ kind: "actual", asOf: "2099-01-01", rows: [["A", "", "", "", "B", 1]] }]); ok(!r.ok, "future date refused");
  r = await as("hrbp", "pt_hc_hired_replace", [[]]); ok(!r.ok, "website users can't write hires");
  await db.query("rollback"); console.log(`${pass} passed, ${fail} failed`); await db.end(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
