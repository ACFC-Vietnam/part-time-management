// Part-time policy 2027 (0036): rates, allowance, limits, Optician, holiday ranges. One transaction, rolled back. After e2e-seed.js.
const { Client } = require("pg"); const db = new Client({ host: "/tmp", port: 5499, user: "postgres", database: "ptr" });
let pass = 0, fail = 0; const ok = (c, n, x) => { if (c) pass++; else { fail++; console.log("  ✗", n, JSON.stringify(x === undefined ? "" : x).slice(0, 500)); } };
(async () => {
  await db.connect(); await db.query("begin"); const file = f => db.query(require("fs").readFileSync(__dirname + "/../supabase/migrations/" + f, "utf8"));
  await db.query("delete from public.pay_rates where true"); await db.query("update public.settings set value='0' where key='pay_threshold'"); await db.query("delete from public.holidays_dated where true"); await file("0019_pay_rules.sql"); await file("0036_policy_2027.sql"); await file("0036_policy_2027.sql"); const q = async (s, p) => (await db.query(s, p)).rows;
  const pay = async (a, b, g, c) => (await q("select pay, allow, conv::float conv from private.att_hours($1,$2,$3,$4)", [a, b, g || "store", c || "Hồ Chí Minh"]))[0], eq = async (n, a, b, g, c, p, al) => { const r = await pay(a, b, g, c); ok(r.pay === p && r.allow === (al || 0), n, r); };
  // policy table: every price, 8 h (night: 4 h without counting twice)
  const D = "2027-01-05", H = "2027-01-01", N = "2027-01-06";
  for (const [g, c, d, n, h, hn, al] of [["store", "Hà Nội", 28000, 36000, 56000, 70000, 50000], ["store", "Quảng Ninh", 30000, 40000, 60000, 75000, 50000], ["audit", "Hà Nội", 30000, 40000, 60000, 75000, 0], ["audit", "Quảng Ninh", 30000, 40000, 60000, 75000, 0], ["optician", "Quảng Ninh", 60000, 75000, 120000, 140000, 0], ["marketing", "Hà Nội", 28000, 36000, 56000, 70000, 50000]]) {
    await eq(`${g} ${c} day`, D + " 09:00", D + " 17:00", g, c, 8 * d); await eq(`${g} ${c} night 4 h`, D + " 22:00", N + " 02:00", g, c, 4 * n + al, al);
    await eq(`${g} ${c} holiday`, H + " 09:00", H + " 17:00", g, c, 8 * h); await eq(`${g} ${c} holiday night`, H + " 00:00", H + " 04:00", g, c, 4 * hn + al, al); }
  await eq("exactly 2 night hours: no allowance", D + " 18:00", N + " 00:00", "store", "Hà Nội", 4 * 28000 + 2 * 36000);
  await eq("2.5 night hours: allowance", D + " 18:00", N + " 00:30", "store", "Hà Nội", 4 * 28000 + 2.5 * 36000 + 50000, 50000);
  await eq("7h50 pays 8 h", D + " 09:00", D + " 16:50", "store", "Hà Nội", 224000); await eq("7h40 pays 7.5 h", D + " 09:00", D + " 16:40", "store", "Hà Nội", 210000);
  await eq("December 2026 keeps multipliers", "2026-12-05 17:00", "2026-12-05 23:00", "store", "Hà Nội", 169000);
  ok((await pay(H + " 09:00", H + " 17:00")).conv === 16 && (await pay(D + " 22:00", N + " 06:00")).conv === 10.5 && (await pay(H + " 00:00", H + " 04:00")).conv === 10 && (await pay("2026-12-05 17:00", "2026-12-05 23:00")).conv === 6.5, "converted hours follow the price list from 2027, the multipliers before");
  await db.query("update public.hour_multipliers set factor = 9 where bucket <> 'reg_day'"); ok((await pay(H + " 09:00", H + " 17:00")).conv === 16, "multipliers no longer touch 2027"); await db.query("update public.hour_multipliers set factor = case bucket when 'reg_night' then 1.5 when 'hol_day' then 3 end where bucket <> 'reg_day'");
  const id = async (r, x) => (await q("select id from public.profiles where role::text=$1 and active " + (x || "") + " limit 1", [r]))[0].id;
  const as = async (uid, fn, args) => { await db.query("savepoint s"); try { await db.query("select set_config('request.jwt.claim.sub',$1,true)", [uid]); await db.query("set local role authenticated"); const x = (await q(`select public.${fn}(${args.map((_, i) => "$" + (i + 1)).join(",")}) r`, args.map(a => a !== null && typeof a === "object" && !Array.isArray(a) ? JSON.stringify(a) : a)))[0].r; await db.query("reset role"); return x; } catch (e) { await db.query("rollback to savepoint s"); await db.query("reset role"); return { ok: false, error: e.message }; } };
  const lead = await id("ta_lead"), admin = await id("admin").catch(() => null) || (await q("update public.profiles set role='admin', requester_kind=null where id=(select id from public.profiles where role='requester' and requester_kind='marketing' limit 1) returning id"))[0].id;
  // holidays
  let r = await as(lead, "pt_holiday_save", [{ kind: "dated", d: "2027-02-05", to: "2027-02-11", name: "Tết Nguyên Đán" }]); ok(r.ok && (await q("select count(*)::int n from public.holidays_dated where name='Tết Nguyên Đán'"))[0].n === 7, "a week in one go", r);
  await eq("Tết day price", "2027-02-08 09:00", "2027-02-08 17:00", "store", "Hà Nội", 448000);
  r = await as(lead, "pt_holiday_save", [{ kind: "dated", d: "2027-03-05", to: "2027-03-01", name: "X" }]); ok(!r.ok && /bắt đầu/.test(r.error), "end before start refused", r); r = await as(lead, "pt_holiday_save", [{ kind: "dated", d: "2027-03-01", to: "2028-03-01", name: "X" }]); ok(!r.ok, "a year-long holiday refused", r);
  r = await as(lead, "pt_holiday_save", [{ kind: "dated", d: "2027-02-05", to: "2027-02-11", delete: true }]); ok(r.ok && (await q("select count(*)::int n from public.holidays_dated where d between '2027-02-05' and '2027-02-11'"))[0].n === 0, "range removed", r);
  // rates screen
  r = await as(admin, "pt_pay_rate_save", [{ positions: ["store"], areas: [], rate: 29000, night: 37000, from: "2027-06-01" }]); ok(!r.ok && /đủ/.test(r.error), "half a price list refused", r);
  r = await as(admin, "pt_att_admin", []); ok(r.ok && r.rates.filter(x => x.night).length === 4 && r.positions.includes("optician") && r.settings.max_hours_month_hl.value === 84 && r.settings.pay_threshold.value === 2530000, "price list on the screen", r.settings);
  // limits: Ha Long 84, others 90; income warning
  const st = async city => (await q("select id from public.stores where city=$1 limit 1", [city]))[0] || (await q("insert into public.stores (name, brand_code, city, region) values ('TEST HA LONG QNI','ODS','Quảng Ninh','North') returning id"))[0];
  const hl = (await st("Quảng Ninh")).id, sg = (await st("Hồ Chí Minh")).id, m = "800104"; await db.query("delete from public.assignments where msnv=$1", [m]);
  const mk = async (sid, s, e, days, pos) => { const t = (await q("insert into public.tickets (type, requester_label, region, city, store_id, brand_code, position, shift_start, shift_end, reason, status, code) select 'store','x',region,city,id,brand_code,$2,$3,$4,'x','approved','T'||floor(random()*1e9) from public.stores where id=$1 returning id", [sid, pos || "Part-time Sales Staff", s, e]))[0].id; for (const d of days) { await db.query("insert into public.slots (ticket_id, work_date, seq) values ($1,$2,1)", [t, d]); } return t; };
  const days = n => Array.from({ length: n }, (_, i) => "2027-03-" + String(i + 1).padStart(2, "0"));
  const t1 = await mk(sg, "09:00", "17:00", days(12)); r = await as(admin, "pt_ta_save", [t1, m, days(12), []]); ok(r.ok && r.added.length === 11 && /90/.test(r.fails["2027-03-12"]) && r.incomeOver.length === 0, "90 h outside Hạ Long, 88 h is under the income limit", r);
  const t2 = await mk(sg, "18:00", "20:00", days(1)); r = await as(admin, "pt_ta_save", [t2, m, days(1), []]); ok(r.ok && r.added.length === 1 && r.incomeOver.length === 0, "90 h = 2,520,000: no warning", r);
  await db.query("delete from public.assignments where msnv=$1", [m]); await db.query("update public.slots set status='open' where ticket_id in ($1,$2)", [t1, t2]);
  const t3 = await mk(hl, "09:00", "17:00", days(12)); r = await as(admin, "pt_ta_save", [t3, m, days(12), []]); ok(r.ok && r.added.length === 10 && /84/.test(r.fails["2027-03-11"]), "84 h in Hạ Long", r);
  r = await as(admin, "pt_ta_save", [t1, m, ["2027-03-12"], []]); ok(r.ok && !r.added.length && /84/.test(r.fails["2027-03-12"]), "a Hạ Long month stays at 84 h in another city", r);
  await db.query("delete from public.assignments where msnv=$1", [m]); const t4 = await mk(sg, "22:00", "02:00", days(15)); r = await as(admin, "pt_ta_assign_many", [m, JSON.stringify([{ ticket: t4, dates: days(15) }])]);
  ok(r.ok && r.added === 15 && r.incomeOver.join() === "2027-03", "15 nights with allowance = 2,910,000: saved, with a warning", r);
  r = await as(lead, "pt_att_people", ["2027-03"]); const p = (r.people || []).find(x => x.msnv === m); ok(p && p.level === "red" && p.overIncome && !p.overHours && p.pay === null && p.projectedPay === null, "TA Lead sees the red flag, not the amounts", p);
  // Optician
  const ods = (await q("select p.id from public.profiles p join public.stores s on s.id=p.store_id where s.brand_code='ODS' and p.active limit 1"))[0].id, oth = (await q("insert into public.stores (name, brand_code, city, region) values ('TEST GAP HCM','GAP','Hồ Chí Minh','South') returning id"))[0].id;
  const reason = (await q("select label from public.reasons where active and scope in ('all','store') and not note_required limit 1"))[0].label, sub = pos => ({ start: "09:00", end: "17:00", reason, urgentReason: "x", note: "x", position: pos, days: { [(await_day)]: 1 } }); 
  r = await as(ods, "pt_submit", [sub("Optician")]); ok(r.ok, "OWNDAYS asks for an Optician", r); if (r.ok) { const t = (await q("select t.position, private.rate_group(t) g from public.tickets t where id=$1", [r.id]))[0]; ok(t.position === "Optician" && t.g === "optician", "position and rate group", t); }
  r = await as(ods, "pt_submit", [sub("")]); ok(r.ok && (await q("select private.rate_group(t) g from public.tickets t where id=$1", [r.id]))[0].g === "store", "Sales by default", r);
  await db.query("update public.profiles set store_id=$1 where id=$2", [oth, ods]); r = await as(ods, "pt_submit", [sub("Optician")]); ok(!r.ok && /OWNDAYS/.test(r.error), "other brands can't", r);
  console.log(`${pass} passed, ${fail} failed`); await db.query("rollback"); await db.end(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
const await_day = new Date(Date.now() + 7 * 36e5 + 10 * 864e5).toISOString().slice(0, 10);
