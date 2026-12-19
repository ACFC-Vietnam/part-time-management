// DEV ONLY: rebuilds a local "ptr_nov" database from exported data in /home/claude/data (not personal fields) and runs the engine.
// Build a local November 2026 database from Calculator data and run the new engine. Prints a reconciliation.
const { Client } = require("pg");
const fs = require("fs"), { execSync } = require("child_process");
const D = "/home/claude/data/";
const sh = (c) => execSync(c, { stdio: "pipe" }).toString();
(async () => {
  sh(`psql -h /tmp -p 5499 -U postgres -c "drop database if exists ptr_nov" -c "create database ptr_nov"`);
  const files = ["/home/claude/part-time-management/test/stub.sql", ...fs.readdirSync("/home/claude/part-time-management/supabase/migrations").filter(f => !f.startsWith("0003")).sort()
    .map(f => "/home/claude/part-time-management/supabase/migrations/" + f)];
  for (const f of files) sh(`psql -h /tmp -p 5499 -U postgres -d ptr_nov -q -v ON_ERROR_STOP=1 -f ${f}`);
  const db = new Client({ host: "/tmp", port: 5499, user: "postgres", database: "ptr_nov" }); await db.connect();
  const stores = JSON.parse(fs.readFileSync(D + "stores.json"));
  for (const s of stores) await db.query(`insert into public.stores (name, brand_code, brand_name, city, region, mall_code, mall_name, status) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [s.name, s.brand_code, s.brand_name, s.city, s.region, s.mall_code, s.mall_name, s.status]);
  const people = JSON.parse(fs.readFileSync(D + "people.json"));
  for (const [m, v] of people) await db.query(`insert into public.people (msnv, full_name, verified_at) values ($1, 'PT ' || $1, $2)`, [m, v]);
  const lead = (await db.query(`insert into auth.users (email) values ('lead@x') returning id`)).rows[0].id;
  await db.query(`insert into public.profiles (id, username, display_name, role, must_change_pw) values ($1,'lead','Lead','ta_lead',false)`, [lead]);
  // shifts: Filled, with times, Oct 31 – Dec 1 (neighbours for overnight / nearest-shift)
  const iso = d => { const [dd, mm, yy] = d.split("/"); return `${yy}-${mm}-${dd}`; };
  const rows = JSON.parse(fs.readFileSync(D + "shifts.json")).filter(r => r.status === "Filled" && r.start && r.end && r.date && r.msnv
    && iso(r.date) >= "2026-10-31" && iso(r.date) <= "2026-12-01");
  const tk = {}; let nSlots = 0, skipped = 0;
  for (const r of rows) {
    const msnv = String(r.msnv).replace(/\D/g, "").padStart(6, "0");
    const known = (await db.query(`select 1 from public.people where msnv = $1`, [msnv])).rowCount;
    if (!known) { skipped++; continue; }
    const key = [r.code, r.store, r.start, r.end].join("|");
    if (!tk[key]) tk[key] = (await db.query(`insert into public.tickets (code, type, region, city, store_id, brand_code, position, shift_start, shift_end, reason, status)
       select $1, 'store', s.region, s.city, s.id, s.brand_code, 'Part-time Sales Staff', $3, $4, 'RRT', 'approved' from public.stores s where s.name = $2 returning id`,
       [r.code || key, r.store, r.start, r.end])).rows[0].id;
    const seq = (await db.query(`select coalesce(max(seq), 0) + 1 n from public.slots where ticket_id = $1 and work_date = $2`, [tk[key], iso(r.date)])).rows[0].n;
    const sl = (await db.query(`insert into public.slots (ticket_id, work_date, seq, status) values ($1,$2,$3,'filled') returning id`, [tk[key], iso(r.date), seq])).rows[0].id;
    await db.query(`insert into public.assignments (slot_id, msnv, assigned_by_name) values ($1,$2,'RRT')`, [sl, msnv]); nSlots++;
  }
  console.log("tickets", Object.keys(tk).length, "assigned shifts", nSlots, "skipped (MSNV not in Employee List)", skipped);
  // scans → two uploads through the real RPCs
  const scans = JSON.parse(fs.readFileSync(D + "scans_calc.json")).map(r => [r[0], iso(r[1]), r[2], r[3] || ""]);
  const as = async (fn, args) => { await db.query("begin"); await db.query("set local role authenticated");
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [lead]);
    const ph = args.map((_, i) => "$" + (i + 1)).join(",");
    try { const r = (await db.query(`select public.${fn}(${ph}) r`, args)).rows[0].r; await db.query("commit"); return r; }
    catch (e) { await db.query("rollback"); return { ok: false, error: e.message }; } };
  for (const half of [1, 2]) {
    const part = scans.filter(r => half === 1 ? r[1] <= "2026-11-16" : r[1] >= "2026-11-15");
    let t0 = Date.now();
    const b = await as("pt_att_upload_begin", [{ month: "2026-11", half, file: "Calculator Check In Out" }]);
    for (let i = 0; i < part.length; i += 2500) { const r = await as("pt_att_upload_rows", [b.upload, JSON.stringify(part.slice(i, i + 2500))]); if (!r.ok) console.log(r); }
    const f = await as("pt_att_upload_finish", [b.upload]);
    console.log(`half ${half}: ${part.length} rows →`, f.ok ? `${f.rows} ok, ${f.bad} bad, ${f.people} people, unknown ${f.unknownCodes.length} · ${f.build.message} · ${f.build.batches} batches` : f.error, `(${((Date.now()-t0)/1000).toFixed(1)} s)`);
  }
  await db.end();
})().catch(e => { console.error(e); process.exit(1); });
