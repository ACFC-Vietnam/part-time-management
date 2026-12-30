// Scenario tests for the PTR 2.0 database rules. Run: node db.test.js  (local Postgres on /tmp:5499, db "ptr")
const { Client } = require("pg");
const db = new Client({ host: "/tmp", port: 5499, user: "postgres", database: "ptr" });
let pass = 0, fail = 0;
const ok = (cond, name, extra) => { if (cond) pass++; else { fail++; console.log("  ✗", name, extra !== undefined ? JSON.stringify(extra).slice(0, 400) : ""); } };
const U = {};
const pad = n => String(n).padStart(2, "0");
const iso = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
let TODAY;
const D = n => { const x = new Date(TODAY); x.setDate(x.getDate() + n); return iso(x); };

async function as(user, fn, args = []) {
  await db.query("begin");
  try {
    if (user === "anon") await db.query("set local role anon");
    else { await db.query("set local role authenticated"); await db.query("select set_config('request.jwt.claim.sub', $1, true)", [U[user]]); }
    const ph = args.map((_, i) => "$" + (i + 1)).join(",");
    const r = await db.query(`select public.${fn}(${ph}) as r`, args);
    await db.query("commit");
    return r.rows[0].r;
  } catch (e) { await db.query("rollback"); return { ok: false, error: e.message }; }
}
async function sqlAs(user, sql) {
  await db.query("begin");
  try { await db.query("set local role authenticated"); await db.query("select set_config('request.jwt.claim.sub', $1, true)", [U[user]]);
    const r = await db.query(sql); await db.query("commit"); return r.rows; }
  catch (e) { await db.query("rollback"); return { error: e.message }; }
}

async function seed() {
  await db.query(`truncate public.stores, public.people, public.profiles, public.responsibilities, public.events, public.tickets, public.ticket_log, public.inbox restart identity cascade; delete from auth.users; update public.settings set value = '2' where key = 'urgent_days'; update public.settings set value = '90' where key = 'max_hours_month'; update public.settings set value = '["Cashier","Project Team"]' where key = 'sp_positions';`);
  await db.query(`insert into public.stores (name, brand_code, brand_name, city, region, mall_code, login) values
    ('OWNDAYS SAIGON CENTER HCM','ODS','OWNDAYS','Hồ Chí Minh','South','SGCMAL','store-ods-sgc'),
    ('NIKE SAIGON CENTER HCM','NIK','NIKE','Hồ Chí Minh','South','SGCMAL','store-nik-sgc'),
    ('OWNDAYS PARC MALL HCM','ODS','OWNDAYS','Hồ Chí Minh','South','PRCMAL','store-ods-prc'),
    ('GAP VCC BA TRIEU HAN','GAP','GAP','Hà Nội','North','VCCBTR','store-gap-btr'),
    ('MANGO GOLD COAST KHO','MNG','MANGO','Khánh Hòa','South','GLDCST','store-mng-gc'),
    ('OLD STORE CLOSED HCM','ODS','OWNDAYS','Hồ Chí Minh','South','X','store-old')`);
  await db.query(`update public.stores set status='Closed' where name='OLD STORE CLOSED HCM'`);
  await db.query(`insert into public.people (msnv, full_name, city, region, phone, cccd_last4) values
    ('800101','NGUYEN VAN A','Hồ Chí Minh','South','0901000001','1234'), ('800102','TRAN THI B','Hồ Chí Minh','South','0901000002','2345'),
    ('800103','LE VAN C','Hà Nội','North','0901000003','3456'), ('800104','PHAM THI D','Hồ Chí Minh','South','0901000004','4567')`);
  const users = [
    ["admin", "admin", null, null, null], ["mgr", "manager", null, null, null], ["hrbp", "hrbp", null, null, null],
    ["lead", "ta_lead", null, null, null], ["ta1", "ta", null, null, "lead"], ["ta2", "ta", null, null, "lead"], ["ta3", "ta", null, null, null],
    ["st_ods", "requester", "store", "OWNDAYS SAIGON CENTER HCM", null], ["st_nik", "requester", "store", "NIKE SAIGON CENTER HCM", null],
    ["aud", "requester", "audit", null, null], ["mkt", "requester", "marketing", null, null], ["pt", "requester", "project", null, null]];
  for (const [u, role, kind, store, lead] of users) {
    const r = await db.query("insert into auth.users (email) values ($1) returning id", [u + "@pt.acfc.internal"]); U[u] = r.rows[0].id;
    await db.query(`insert into public.profiles (id, username, display_name, role, requester_kind, store_id, dept_code, lead_id, must_change_pw)
      values ($1,$2,$3,$4,$5,(select id from public.stores where name=$6),$7,$8,false)`,
      [U[u], u.replace("_", "-"), "User " + u, role, kind, store, kind === "marketing" ? "MKT" : null, lead ? U[lead] : null]);
  }
  await db.query(`insert into public.responsibilities (ta_id, ticket_type, brand_code, region) values
    ($1,'store','ODS','South'), ($1,'audit','*','South'), ($2,'store','GAP','North'), ($2,'marketing','*','*'), ($3,'store','NIK','South'), ($2,'sale_project','*','*')`, [U.ta1, U.ta2, U.ta3]);
  await db.query(`insert into public.events (name, starts_on, ends_on, enabled) values ('Super Sale 2026', current_date + 3, current_date + 10, false)`);
}

(async () => {
  await db.connect();
  TODAY = new Date((await db.query("select (now() at time zone 'Asia/Ho_Chi_Minh')::date::text d")).rows[0].d + "T00:00:00");
  await seed();
  let r, t1, t2;

  console.log("• access before login / meta");
  r = await as("anon", "pt_public_meta"); ok(r.ok && r.stores.length === 5, "public meta lists open stores only", r.stores && r.stores.length);
  r = await as("anon", "pt_meta"); ok(!r.ok, "anon cannot read meta");
  r = await as("st_ods", "pt_meta"); ok(r.ok && r.firstDate === D(1) && r.reasons.length >= 5, "meta for store", r.firstDate);
  r = await as("st_ods", "pt_session"); ok(r.ok && r.session.role === "store" && r.session.store === "OWNDAYS SAIGON CENTER HCM", "store session", r);
  r = await sqlAs("st_ods", "select * from public.tickets"); ok(r.error && /permission/.test(r.error), "no direct table read", r);
  r = await sqlAs("st_ods", "select username from public.profiles"); ok(r.length === 1, "profiles: self only", r);

  console.log("• requests");
  const base = { start: "09:00", end: "17:00", reason: "Thiếu nhân sự (nghỉ phép, nghỉ việc)", note: "" };
  r = await as("st_ods", "pt_submit", [{ ...base, days: { [D(0)]: 1 } }]); ok(!r.ok && /ngày mai/.test(r.error), "today blocked", r);
  r = await as("st_ods", "pt_submit", [{ ...base, days: { [D(-2)]: 1 } }]); ok(!r.ok && /ngày mai/.test(r.error), "backdate blocked", r);
  r = await as("st_ods", "pt_submit", [{ ...base, days: { [D(1)]: 1, [D(5)]: 2 } }]); ok(!r.ok && /lý do gấp/.test(r.error), "urgent needs reason", r);
  r = await as("st_ods", "pt_submit", [{ ...base, reason: "Khác", days: { [D(5)]: 1 } }]); ok(!r.ok && /ghi chú/.test(r.error), "reason needs note", r);
  r = await as("st_ods", "pt_submit", [{ ...base, reason: "Kiểm kê định kỳ", days: { [D(5)]: 1 } }]); ok(!r.ok, "audit reason not for store", r);
  r = await as("st_ods", "pt_submit", [{ ...base, days: { [D(5)]: 11 } }]); ok(!r.ok && /Tối đa 10/.test(r.error), "max headcount", r);
  r = await as("st_ods", "pt_submit", [{ ...base, urgentReason: "Nhân viên nghỉ đột xuất", days: { [D(1)]: 1, [D(5)]: 2, [D(6)]: 2 } }]);
  ok(r.ok && r.urgentDays.length === 1 && r.slots === 5 && /^PT\d{4}-\d{5}$/.test(r.code), "store submit with urgent day", r); t1 = r.id;
  r = await as("st_ods", "pt_submit", [{ ...base, start: "18:00", end: "02:00", days: { [D(7)]: 1 } }]); ok(r.ok, "overnight shift submit", r); t2 = r.id;
  r = await as("hrbp", "pt_inbox"); ok(r.unread === 2 && /GẤP/.test(r.items[1].message), "HRBP inbox gets submissions", r);
  r = await as("hrbp", "pt_counts"); ok(r.pending === 2 && r.pendingUrgent === 1, "HRBP counts", r);
  r = await as("st_nik", "pt_list"); ok(r.ok && r.requests.length === 0, "other store sees nothing");
  r = await as("st_ods", "pt_list"); ok(r.requests.length === 2 && r.requests[0].state === "pending", "own list", r.requests && r.requests.map(x => x.state));
  r = await as("st_ods", "pt_decide", [t1, true, null]); ok(!r.ok && /HRBP/.test(r.error), "store can't approve");
  r = await as("ta1", "pt_decide", [t1, true, null]); ok(!r.ok, "TA can't approve");
  r = await as("lead", "pt_decide", [t1, true, null]); ok(!r.ok, "TA Lead can't approve");

  console.log("• approval");
  r = await as("hrbp", "pt_decide", [t2, false, ""]); ok(!r.ok && /lý do từ chối/.test(r.error), "reject needs reason");
  r = await as("hrbp", "pt_decide", [t2, false, "Không đủ ngân sách ca đêm"]); ok(r.ok && r.status === "rejected", "reject", r);
  r = await as("st_ods", "pt_inbox"); ok(r.unread === 1 && r.items[0].action === "rejected", "requester told of reject", r);
  r = await as("hrbp", "pt_decide", [t2, true, null]); ok(!r.ok && /đã được xử lý/.test(r.error), "can't decide twice");
  let tm0 = (await as("st_ods", "pt_submit", [{ ...base, days: { [D(12)]: 1 } }])).id;
  r = await as("mgr", "pt_decide", [tm0, true, null]); ok(r.ok && r.status === "approved", "manager can approve", r);
  r = await as("st_ods", "pt_inbox"); ok(/Manager User mgr duyệt/.test(r.items[0].message), "requester sees manager approval", r.items && r.items[0]);
  await as("st_ods", "pt_cancel", [tm0, "test cleanup"]);
  for (const u of ["ta1", "lead", "st_ods"]) await as(u, "pt_inbox_read", [null]);
  r = await as("hrbp", "pt_decide", [t1, true, "OK"]); ok(r.ok && r.slots === 5, "approve creates 5 slots", r);
  r = await as("ta1", "pt_inbox"); ok(r.unread === 1 && r.items[0].action === "approved", "TA told of approval", r);
  r = await as("lead", "pt_inbox"); ok(r.unread === 1, "TA Lead told too", r);
  r = await as("ta3", "pt_inbox"); ok(r.unread === 0, "other-team TA not told", r);

  console.log("• TA visibility + assignment");
  r = await as("ta1", "pt_ta_shifts"); ok(r.shifts.length === 1 && r.shifts[0].mine === true && r.shifts[0].urgent === true, "TA1 sees + owns", r.shifts);
  r = await as("ta2", "pt_ta_shifts"); ok(r.shifts.length === 1 && r.shifts[0].mine === false, "team-mate sees, can't assign", r.shifts && r.shifts.map(x => x.mine));
  r = await as("ta3", "pt_ta_shifts"); ok(r.shifts.length === 0, "other team sees nothing");
  r = await as("hrbp", "pt_ta_shifts"); ok(r.shifts.length === 1 && r.shifts[0].mine === false, "HRBP sees all, can't assign");
  r = await as("st_ods", "pt_ta_shifts"); ok(!r.ok, "store can't use TA view");
  r = await as("ta2", "pt_ta_save", [t1, "800101", [D(5)], []]); ok(!r.ok && /phạm vi/.test(r.error), "team-mate blocked", r);
  r = await as("hrbp", "pt_ta_save", [t1, "800101", [D(5)], []]); ok(!r.ok, "HRBP can't assign");
  r = await as("ta1", "pt_ta_save", [t1, "800101", [D(1), D(5), D(6)], []]); ok(r.ok && r.added.length === 3, "TA1 assigns 3 days", r);
  r = await as("ta1", "pt_ta_save", [t1, "800101", [D(5)], []]); ok(r.fails[D(5)] === "Đã xếp người này", "same person twice", r);
  r = await as("lead", "pt_ta_save", [t1, "800102", [D(5)], []]); ok(r.ok && r.added.length === 1, "lead assigns", r);
  r = await as("lead", "pt_ta_save", [t1, "800103", [D(5)], []]); ok(r.fails[D(5)] === "Hết slot", "no slot left", r);
  r = await as("mgr", "pt_ta_save", [t1, "800104", [D(6)], []]); ok(r.ok && r.added.length === 1, "manager assigns", r);
  r = await as("st_ods", "pt_list"); const st = r.status[r.requests.find(x => x.id === t1).code + "|" + D(5)];
  ok(st.filled === 2 && st.open === 0 && st.names.length === 2, "store sees names + filled", st);
  r = await as("st_ods", "pt_inbox"); ok(r.items.some(i => i.action === "assigned"), "store told of assignment");

  console.log("• overlap check");
  let t3 = (await as("st_nik", "pt_submit", [{ ...base, start: "16:00", end: "22:00", days: { [D(5)]: 1 } }])).id;
  await as("hrbp", "pt_decide", [t3, true, null]);
  r = await as("ta3", "pt_ta_save", [t3, "800101", [D(5)], []]); ok(r.fails[D(5)] && /Trùng ca/.test(r.fails[D(5)]), "overlap refused", r);
  let t4 = (await as("st_nik", "pt_submit", [{ ...base, start: "22:00", end: "06:00", days: { [D(4)]: 1 } }])).id;
  await as("hrbp", "pt_decide", [t4, true, null]);
  r = await as("ta3", "pt_ta_save", [t4, "800101", [D(4)], []]); ok(r.ok && r.added.length === 1, "night before 09:00 shift ends 06:00 → no clash", r);
  let t5 = (await as("st_nik", "pt_submit", [{ ...base, start: "23:00", end: "10:00", days: { [D(4)]: 1 } }])).id;
  await as("hrbp", "pt_decide", [t5, true, null]);
  r = await as("ta3", "pt_ta_save", [t5, "800102", [D(4)], []]); ok(r.ok, "other person ok", r);
  r = await as("ta1", "pt_ta_save", [t1, "800102", [D(6)], []]); // 800102 works 23:00 D4 → 10:00 D5; t1 D6 09-17 no clash
  ok(r.ok && !/Trùng/.test(r.fails[D(6)] || ""), "no clash next-next day (slot already full is fine)", r);
  let t6 = (await as("st_ods", "pt_submit", [{ ...base, start: "08:00", end: "12:00", days: { [D(5)]: 1 } }])).id;
  await as("hrbp", "pt_decide", [t6, true, null]);
  r = await as("ta1", "pt_ta_save", [t6, "800104", [D(5)], []]); ok(r.ok, "800104 free on D5", r);
  r = await as("ta3", "pt_ta_save", [t5, "800104", [D(4)], []]); ok(r.fails[D(4)] && /Trùng ca/.test(r.fails[D(4)]), "overnight into next morning clashes", r);

  console.log("• reduce / cancel");
  r = await as("st_ods", "pt_change", [t1, { [D(5)]: 1 }, "Bớt người"]); ok(!r.ok && r.filledConflict && r.filledConflict[0] === D(5), "requester can't go below filled", r);
  r = await as("st_ods", "pt_change", [t1, { [D(5)]: 3 }, "Thêm"]); ok(!r.ok && /tạo yêu cầu mới/.test(r.error), "increase refused");
  r = await as("st_ods", "pt_change", [t1, { [D(6)]: 2 }, ""]); ok(!r.ok && /lý do/.test(r.error), "reduce needs reason");
  await as("hrbp", "pt_inbox_read", [null]); await as("ta1", "pt_inbox_read", [null]);
  r = await as("st_nik", "pt_change", [t1, { [D(6)]: 1 }, "x"]); ok(!r.ok, "other store can't change");
  // D6 has 2 filled (800101, 800104?) — check open first
  r = await as("st_ods", "pt_list"); const s6 = r.status[r.requests.find(x => x.id === t1).code + "|" + D(6)];
  ok(s6.filled === 2, "D6 has 2 filled (800101 + 800104)", s6);
  r = await as("hrbp", "pt_change", [t1, { [D(6)]: 1 }, "Cửa hàng báo giảm qua email"]); ok(r.ok && r.stats.released === 1, "HRBP reduces filled day, releases one", r);
  r = await as("ta1", "pt_inbox"); ok(r.unread === 1 && r.items[0].action === "reduced", "TA alerted of reduction", r.items && r.items[0]);
  r = await as("st_ods", "pt_inbox"); ok(r.items[0].action === "reduced", "store alerted when HRBP reduces");
  r = await as("st_ods", "pt_cancel", [t6, "Không cần nữa"]); ok(!r.ok && r.filledConflict, "store can't cancel filled ticket", r);
  r = await as("hrbp", "pt_cancel", [t6, "Đóng ca"]); ok(r.ok && r.cancelledAll, "HRBP cancels filled ticket", r);
  let t7 = (await as("st_ods", "pt_submit", [{ ...base, days: { [D(9)]: 2 } }])).id;
  r = await as("st_ods", "pt_cancel", [t7, "Đặt nhầm"]); ok(r.ok && r.cancelledAll, "cancel pending ticket", r);
  r = await as("st_ods", "pt_list"); ok(r.requests.find(x => x.id === t7).state === "cancelled", "pending → cancelled");
  r = await as("hrbp", "pt_decide", [t7, true, null]); ok(!r.ok, "can't approve cancelled");

  console.log("• audit pool");
  const ab = { start: "08:00", end: "22:00", reason: "Kiểm kê định kỳ", note: "" };
  r = await as("aud", "pt_submit", [{ ...ab, stores: ["OWNDAYS PARC MALL HCM", "GAP VCC BA TRIEU HAN"], days: { [D(8)]: 3 } }]); ok(!r.ok && /tách/.test(r.error), "mixed regions refused", r);
  r = await as("aud", "pt_submit", [{ ...ab, stores: ["OWNDAYS PARC MALL HCM", "NIKE SAIGON CENTER HCM"], days: { [D(8)]: 3 } }]); ok(r.ok && r.slots === 3 && r.stores.length === 2, "audit pool = 3 people total", r);
  const ta = r.id; await as("hrbp", "pt_decide", [ta, true, null]);
  r = await as("ta1", "pt_ta_shifts"); const pool = r.shifts.find(x => x.id === ta);
  ok(pool && pool.store === "AUDIT POOL Hồ Chí Minh" && pool.stores.length === 2 && pool.mine, "pool shown + owned by audit TA", pool);
  r = await as("aud", "pt_submit", [{ ...ab, stores: ["OWNDAYS PARC MALL HCM", "MANGO GOLD COAST KHO"], days: { [D(8)]: 1 } }]); ok(r.ok, "multi-city same region", r);
  r = await as("aud", "pt_list"); ok(r.requests[0].store === "AUDIT POOL miền Nam", "multi-city label", r.requests[0].store);

  console.log("• marketing + sale project");
  r = await as("mkt", "pt_submit", [{ ...base, reason: "Sự kiện / Activation / Booth", store: "GAP VCC BA TRIEU HAN", days: { [D(9)]: 2 } }]);
  ok(r.ok, "marketing submit", r); const tm = r.id; await as("hrbp", "pt_decide", [tm, true, null]);
  r = await as("ta2", "pt_ta_shifts"); ok(r.shifts.find(x => x.id === tm && x.mine && x.position === "Event Staff"), "marketing → ta2, Event Staff");
  r = await as("mkt", "pt_submit", [{ ...base, reason: "Sự kiện / Activation / Booth", store: "OLD STORE CLOSED HCM", days: { [D(9)]: 2 } }]); ok(!r.ok && /đóng cửa/.test(r.error), "closed store refused", r);
  await db.query(`update public.settings set value = '[["MKT Nhóm 1","MKT1","mkt",["GAP"]]]' where key = 'depts'`);
  r = await as("mkt", "pt_submit", [{ ...base, reason: "Sự kiện / Activation / Booth", store: "OWNDAYS PARC MALL HCM", days: { [D(9)]: 1 } }]); ok(!r.ok && /không thuộc nhóm brand/.test(r.error), "marketing group limited to its brands", r);
  r = await as("mkt", "pt_session"); ok(r.session.group === "MKT Nhóm 1" && r.session.brands[0] === "GAP", "session carries group + brands", r.session);
  await db.query(`update public.settings set value = '[["Marketing – Nhóm 1","MKT1","dept-mkt-1",[]],["Marketing – Nhóm 2","MKT2","dept-mkt-2",[]]]' where key = 'depts'`);
  const ev = (await db.query("select id from public.events limit 1")).rows[0].id;
  console.log("• Sale Project: HR sets it up, Project Team requests (0017)");
  r = await as("ta1", "pt_sp_events"); ok(!r.ok && /HRBP, Manager hoặc Admin/.test(r.error), "TA cannot manage Sale Projects", r);
  r = await as("hrbp", "pt_admin_event_save", [{ id: ev, name: "Super Sale 2026", starts_on: D(3), ends_on: D(10), city: "Atlantis", location: "SECC Q7", enabled: false }]);
  ok(!r.ok && /Tỉnh \/ Thành/.test(r.error), "unknown city refused", r);
  r = await as("hrbp", "pt_admin_event_save", [{ id: ev, name: "Super Sale 2026", starts_on: D(3), ends_on: D(10), city: "Hồ Chí Minh", location: " ", enabled: false }]);
  ok(!r.ok && /địa điểm/.test(r.error), "location required", r);
  r = await as("hrbp", "pt_admin_event_save", [{ id: ev, name: "Super Sale 2026", starts_on: D(3), ends_on: D(10), city: "Hồ Chí Minh", location: "SECC Q7, Hall B", enabled: false }]);
  ok(r.ok && r.region === "South", "HRBP saves Sale Project, city → South", r);
  r = await as("mgr", "pt_sp_events"); ok(r.ok && r.events[0].location === "SECC Q7, Hall B" && r.positions.join() === "Cashier,Project Team" && r.cities.some(c => c[0] === "Hà Nội" && c[1] === "North") && r.projectTeam === 1, "Manager sees Sale Projects, positions, cities", r);
  r = await as("pt", "pt_session"); ok(r.session.role === "project", "Project Team session role", r.session);
  const sp = { ...base, type: "sale_project", eventId: ev, reason: "Sale Project (sự kiện bán hàng)", position: "Cashier" };
  r = await as("pt", "pt_submit", [{ ...sp, days: { [D(4)]: 1 } }]); ok(!r.ok && /chưa mở/.test(r.error), "event off", r);
  await db.query("update public.events set enabled = true");
  r = await as("st_ods", "pt_meta"); ok(r.events.length === 0, "stores no longer see Sale Projects", r.events);
  r = await as("pt", "pt_meta"); ok(r.events.length === 1 && r.events[0].location === "SECC Q7, Hall B" && r.events[0].city === "Hồ Chí Minh" && r.spPositions.length === 2, "Project Team sees the open project", r.events);
  r = await as("st_ods", "pt_submit", [{ ...sp, days: { [D(4)]: 1 } }]); ok(!r.ok && /Project Team/.test(r.error), "store cannot request Sale Project", r);
  r = await as("mkt", "pt_submit", [{ ...sp, store: "NIKE SAIGON CENTER HCM", days: { [D(4)]: 1 } }]); ok(!r.ok && /Project Team/.test(r.error), "Marketing cannot request Sale Project", r);
  r = await as("pt", "pt_submit", [{ ...sp, days: { [D(11)]: 1 } }]); ok(!r.ok && /ngoài thời gian/.test(r.error), "outside event dates", r);
  r = await as("pt", "pt_submit", [{ ...sp, position: "", days: { [D(4)]: 1 } }]); ok(!r.ok && /vị trí/.test(r.error), "position required", r);
  r = await as("pt", "pt_submit", [{ ...sp, position: "Kho", days: { [D(4)]: 1 } }]); ok(!r.ok && /danh sách/.test(r.error), "position must be on the list", r);
  r = await as("pt", "pt_submit", [{ ...sp, days: { [D(4)]: 2, [D(5)]: 1 } }]); ok(r.ok && r.stores[0] === "Super Sale 2026 · SECC Q7, Hall B", "Project Team submit", r);
  const tsp = r.id;
  let row = (await db.query("select store_id, brand_code, region, city, position, requester_label from public.tickets where id = $1", [tsp])).rows[0];
  ok(row.store_id === null && row.brand_code === "SP" && row.region === "South" && row.city === "Hồ Chí Minh" && row.position === "Cashier" && /^Project Team: /.test(row.requester_label), "ticket: no store, SP, South, Cashier", row);
  r = await as("st_ods", "pt_sp_positions_save", [JSON.stringify(["x"])]); ok(!r.ok, "store cannot edit positions");
  r = await as("hrbp", "pt_sp_positions_save", [JSON.stringify(["Cashier", " Project Team ", "Kho", "cashier", ""])]); ok(r.ok && r.positions.join() === "Cashier,Project Team,Kho", "HRBP edits position list (trimmed, no duplicates)", r);
  r = await as("pt", "pt_submit", [{ ...sp, position: "Kho", start: "07:00", end: "11:00", days: { [D(6)]: 1 } }]); ok(r.ok, "new position usable", r); const tsp2 = r.id;
  r = await as("pt", "pt_list", ["mine"]); ok(r.requests.some(x => x.id === tsp && x.store === "Super Sale 2026 · SECC Q7, Hall B"), "Project Team sees own requests", r.requests && r.requests.map(x => x.store));
  await as("hrbp", "pt_decide", [tsp, true, null]);
  r = await as("ta2", "pt_ta_shifts"); ok(r.shifts.find(x => x.id === tsp && x.mine && x.position === "Cashier"), "Sale Project → TA with sale_project row", r.shifts && r.shifts.map(x => x.id));
  r = await as("hrbp", "pt_list", ["all"]); const u = (r.requests.find(x => x.id === tsp) || {}).use;
  ok(u && u[0].req === 4 && u[0].tickets === 2, "month usage counts the Sale Project's own tickets", u);
  r = await as("aud", "pt_submit", [{ ...sp, stores: ["OWNDAYS PARC MALL HCM"], days: { [D(4)]: 1 } }]); ok(!r.ok, "audit can't sale project");
  await as("hrbp", "pt_cancel", [tsp2, "test cleanup"]);

  console.log("• HRBP backdate");
  r = await as("hrbp", "pt_hr_backdate", [{ ...base, requester: "st-ods", days: { [D(-3)]: 1 } }]); ok(!r.ok && /email/.test(r.error), "backdate needs email ref", r);
  r = await as("hrbp", "pt_hr_backdate", [{ ...base, requester: "st-ods", backdateRef: "Email 12/12 – Store ODS SGC", days: { [D(-3)]: 1, [D(0)]: 1 } }]);
  ok(r.ok && r.status === "approved" && r.slots === 2, "backdate straight to TA", r);
  r = await as("st_ods", "pt_hr_backdate", [{ ...base, requester: "st-ods", backdateRef: "x", days: { [D(-3)]: 1 } }]); ok(!r.ok, "store can't backdate");

  console.log("• expiry");
  let te = (await as("st_ods", "pt_submit", [{ ...base, days: { [D(3)]: 1 } }])).id;
  await db.query("update public.ticket_days set work_date = work_date - 10 where ticket_id = $1", [te]);
  r = (await db.query("select private.expire_pending() n")).rows[0].n; ok(r === 1, "expire job", r);
  r = await as("st_ods", "pt_list"); ok(r.requests.find(x => x.id === te).state === "expired", "ticket expired");
  r = await as("st_ods", "pt_inbox"); ok(r.items[0].action === "expired", "requester told of expiry");

  console.log("• dashboard + counts");
  r = await as("hrbp", "pt_dash"); ok(r.ok && r.rows.length > 5 && r.types.includes("audit") && r.rows[0].length === 11, "dash for HRBP", r.rows && r.rows[0]);
  r = await as("ta3", "pt_dash"); ok(r.ok && r.stores.every(s => /NIKE/.test(s)), "TA3 dash scoped to own team", r.stores);
  r = await as("st_ods", "pt_dash"); ok(!r.ok, "store has no dashboard");
  r = await as("ta1", "pt_counts"); ok(r.ok && r.toAssign >= 1, "TA counts", r);

  console.log("• full-time open requests (0010)");
  const ftRows = [
    { store: "OWNDAYS SAIGON CENTER HCM", position: "Sales Associate", job_level: "Store Staff", hiring_type: "Replacement", open_date: D(-40), std_close_date: D(-25), sla: "Late", pic: "Nguyen Lan Chi", req_id: "X1", src_row: 10 },
    { store: "owndays  saigon center hcm ", position: "Optician", job_level: "Specialist", hiring_type: "Replacement", open_date: D(-3), std_close_date: D(42), sla: "On Track", pic: "Bui Ngoc Bao Yen", req_id: "X1", src_row: 11 },
    { store: "NIKE SAIGON CENTER HCM", position: "Cashier", open_date: null, std_close_date: null, sla: null, pic: null, src_row: 12 },
    { store: "JO MALONE", position: "Cashier", src_row: 13 }];
  r = await as("hrbp", "pt_ft_replace", [JSON.stringify(ftRows)]); ok(!r.ok, "website users can't write FT data", r);
  r = (await db.query("select public.pt_ft_replace($1::jsonb) r", [JSON.stringify(ftRows)])).rows[0].r;
  ok(r.rows === 4 && r.matched === 3 && r.unmatched.length === 1 && r.unmatched[0] === "JO MALONE", "sync replace: case/space-insensitive match, unmatched kept + reported", r);
  r = await sqlAs("hrbp", "select * from public.ft_open_requests"); ok(r.error && /permission/.test(r.error), "no direct FT table read", r);
  let tf = (await as("st_ods", "pt_submit", [{ ...base, days: { [D(9)]: 1 } }])).id;
  r = await as("hrbp", "pt_list", ["pending"]); let fr = r.requests.find(x => x.id === tf);
  ok(fr && fr.ftAt === 2 && fr.ft.n === 2 && fr.ft.late === 1, "HRBP: live count + snapshot at submission", fr && { ft: fr.ft, at: fr.ftAt });
  r = await as("mgr", "pt_list", ["pending"]); ok(r.requests.find(x => x.id === tf).ft.n === 2, "Manager sees FT count");
  r = await as("st_ods", "pt_list"); fr = r.requests.find(x => x.id === tf); ok(fr && fr.ft === undefined && fr.ftAt === undefined, "store does NOT see FT count", fr && Object.keys(fr));
  r = await as("st_ods", "pt_ft_open", [tf]); ok(!r.ok && /quyền/.test(r.error), "store can't open FT list", r);
  r = await as("lead", "pt_ft_open", [tf]);
  ok(r.ok && r.rows.length === 2 && r.rows[0].late === true && r.rows[0].days === 40 && r.rows[1].days === 3 && r.atSubmit === 2 && r.rows[0].pic === "Nguyen Lan Chi" && r.rows[0].remark === undefined,
    "TA Lead: list, Late first, days open from Open Date", r.rows);
  r = await as("ta1", "pt_ft_open", [tf]); ok(r.ok && r.rows.length === 2, "TA sees list on own-team ticket", r);
  r = await as("ta3", "pt_ft_open", [tf]); ok(!r.ok && /Không tìm thấy/.test(r.error), "TA outside scope can't open", r);
  await as("hrbp", "pt_decide", [tf, true, null]);
  r = await as("ta1", "pt_ta_shifts"); fr = r.shifts.find(x => x.id === tf); ok(fr && fr.ft.n === 2, "TA assignment screen gets FT count", fr && fr.ft);
  let tpool = (await as("aud", "pt_submit", [{ start: "08:00", end: "17:00", reason: "Kiểm kê định kỳ", note: "", stores: ["OWNDAYS PARC MALL HCM", "NIKE SAIGON CENTER HCM"], days: { [D(10)]: 2 } }])).id;
  r = await as("hrbp", "pt_list", ["pending"]); fr = r.requests.find(x => x.id === tpool); ok(fr && fr.ftAt === 1 && fr.ft.n === 1, "audit pool sums its stores", fr && { ft: fr.ft, at: fr.ftAt });
  r = await as("hrbp", "pt_ft_open", [tpool]); ok(r.ok && r.rows.length === 1 && r.rows[0].store === "NIKE SAIGON CENTER HCM" && r.rows[0].days === null, "pool list names the store; blank Open Date → no days", r.rows);
  r = await as("hrbp", "pt_dash"); ok(r.ftTotal === 4 && r.ftLate === 1 && r.ftStores === 2 && r.ftCodes[(await as("hrbp", "pt_list", ["all"])).requests.find(x => x.id === tf).code] === 2, "dashboard FT figures", { t: r.ftTotal, l: r.ftLate, s: r.ftStores, c: r.ftCodes });
  r = (await db.query("select public.pt_ft_replace('[]'::jsonb) r")).rows[0].r; ok(r.rows === 0, "empty sync clears FT", r);
  r = await as("hrbp", "pt_list", ["all"]); fr = r.requests.find(x => x.id === tf); ok(fr.ft.n === 0 && fr.ftAt === 2, "live drops to 0, snapshot stays", fr && { ft: fr.ft, at: fr.ftAt });
  r = (await db.query("select distinct ft_at_submit from public.mirror_slots where ticket_id = $1", [tf])).rows; ok(r.length === 1 && r[0].ft_at_submit === 2, "mirror carries snapshot", r);
  await as("hrbp", "pt_cancel", [tf, "test cleanup"]); await as("hrbp", "pt_decide", [tpool, false, "test cleanup"]);

  console.log("• store part-time usage per month on the ticket (0014)");
  {
    const t0 = new Date(TODAY), M = new Date(t0.getFullYear(), t0.getMonth() + 5, 1), Md = n => iso(new Date(M.getFullYear(), M.getMonth(), n));
    const mk = Md(1).slice(0, 7), last = iso(new Date(M.getFullYear(), M.getMonth() + 1, 0)), nextM = iso(new Date(M.getFullYear(), M.getMonth() + 1, 1));
    const use = async (who, id) => { const x = (await as(who, "pt_list", ["all"])).requests.find(q => q.id === id); return x && x.use; };
    const tu1 = (await as("st_ods", "pt_submit", [{ ...base, days: { [Md(3)]: 2, [Md(4)]: 1 } }])).id;
    let u = await use("hrbp", tu1);
    ok(u && u.length === 1 && u[0].m === mk && u[0].req === 3 && u[0].pending === 3 && u[0].tickets === 1 && u[0].filled === 0 && u[0].people === 0, "HRBP: month usage of a new ticket", u);
    const tu2 = (await as("st_ods", "pt_submit", [{ ...base, start: "08:00", end: "12:00", days: { [Md(5)]: 1 } }])).id;
    await as("hrbp", "pt_decide", [tu1, true, null]);
    r = await as("lead", "pt_ta_save", [tu1, "800101", [Md(3), Md(4)], []]); ok(r.ok && r.added.length === 2, "assign 800101 twice", r);
    r = await as("lead", "pt_ta_save", [tu1, "800102", [Md(3)], []]); ok(r.ok && r.added.length === 1, "assign 800102 once", r);
    u = await use("mgr", tu2);
    ok(u && u[0].req === 4 && u[0].pending === 1 && u[0].tickets === 2 && u[0].filled === 3 && u[0].people === 2, "Manager: store totals across tickets — requested 4, assigned 3 shifts by 2 people", u);
    const tu3 = (await as("st_ods", "pt_submit", [{ ...base, start: "13:00", end: "17:00", days: { [Md(6)]: 3 } }])).id;
    await as("hrbp", "pt_decide", [tu3, false, "test"]);
    u = await use("hrbp", tu2); ok(u[0].req === 4 && u[0].tickets === 2, "rejected ticket not counted", u);
    const tu4 = (await as("st_ods", "pt_submit", [{ ...base, start: "18:00", end: "22:00", days: { [last]: 1, [nextM]: 1 } }])).id;
    u = await use("hrbp", tu4); ok(u && u.length === 2 && u[0].m === mk && u[1].m === nextM.slice(0, 7) && u[1].req === 1, "ticket across two months gets both months", u);
    ok((await use("ta1", tu1)) === undefined && (await use("lead", tu1)) === undefined, "TA / TA Lead do not get usage");
    ok((await use("st_ods", tu1)) === undefined, "store does not get usage");
    for (const t of [tu1, tu2, tu4]) await as("hrbp", "pt_cancel", [t, "test cleanup"]);
  }

  console.log("• caps (0011): 15 days per ticket, hours per month");
  r = await as("st_ods", "pt_meta"); ok(r.maxDays === 15 && Number(r.maxHoursMonth) === 90, "meta has both caps", { d: r.maxDays, h: r.maxHoursMonth });
  const many = n => { const o = {}; for (let i = 0; i < n; i++) o[D(20 + i)] = 1; return o; };
  r = await as("st_ods", "pt_submit", [{ ...base, days: many(16) }]); ok(!r.ok && r.error === "Cửa hàng chỉ được chọn tối đa 15 ngày cho mỗi yêu cầu.", "16 days refused, exact message", r);
  r = await as("st_ods", "pt_submit", [{ ...base, days: many(15) }]); ok(r.ok && r.days === 15, "15 days accepted", r); const t15 = r.id;
  const back = n => { const o = {}; for (let i = 1; i <= n; i++) o[D(-i)] = 1; return o; };
  r = await as("hrbp", "pt_hr_backdate", [{ ...base, requester: "st-ods", backdateRef: "x", days: back(16) }]); ok(!r.ok && /tối đa 15 ngày cho mỗi yêu cầu/.test(r.error), "Nhập bù capped too", r);
  r = await as("admin", "pt_admin_setting_save", ["max_days_per_ticket", "abc"]); ok(!r.ok, "days cap must be a number", r);
  r = await as("admin", "pt_admin_setting_save", ["max_hours_month", 0]); ok(!r.ok, "hours cap must be > 0", r);
  r = await as("admin", "pt_admin_setting_save", ["max_hours_month", 20]); ok(r.ok, "admin sets hours cap to 20", r);
  await as("hrbp", "pt_decide", [t15, true, null]);
  // 09:00–17:00 = 8 h: two days fit in 20 h, the third would make 24 h
  const m0 = D(20).slice(0, 7), sameMonth = Object.keys(many(15)).filter(d => d.slice(0, 7) === m0).slice(0, 3);
  r = await as("ta1", "pt_ta_save", [t15, "800104", sameMonth, []]);
  ok(r.ok && r.added.length === 2 && /Vượt 20 giờ quy đổi\/tháng/.test(r.fails[sameMonth[2]] || "") && /còn 4 giờ/.test(r.fails[sameMonth[2]] || ""), "3rd 8-h day in a month refused at 20 h", r);
  ok(Number(r.hours[m0]) === 16 && Number(r.maxHoursMonth) === 20, "save returns hours used", r.hours);
  r = await as("ta1", "pt_ta_candidates"); ok(r.ok && Number(r.hours["800104"][m0]) === 16 && Number(r.maxHoursMonth) === 20, "candidates carry hours per month", r.hours && r.hours["800104"]);
  r = await as("ta1", "pt_ta_save", [t15, "800104", [sameMonth[2]], [sameMonth[0]]]); ok(r.ok && r.added.length === 1 && r.removed.length === 1, "releasing a day frees its hours", r);
  r = await as("admin", "pt_admin_setting_save", ["max_hours_month", 90]); ok(r.ok, "cap back to 90");
  await as("hrbp", "pt_cancel", [t15, "test cleanup"]);

  console.log("• assign many / person view (0013)");
  const sub = async (u, start, end, days) => { const x = await as(u, "pt_submit", [{ ...base, start, end, days }]); await as("hrbp", "pt_decide", [x.id, true, null]); return x.id; };
  const tA = await sub("st_ods", "09:00", "17:00", { [D(40)]: 1, [D(41)]: 1 });
  const tB = await sub("st_ods", "12:00", "20:00", { [D(40)]: 1, [D(42)]: 1 });
  const tN = await sub("st_nik", "09:00", "17:00", { [D(43)]: 1 });
  r = await as("hrbp", "pt_ta_assign_many", ["800102", JSON.stringify([{ ticket: tA, dates: [D(40)] }])]); ok(!r.ok, "HRBP can't assign", r);
  r = await as("ta1", "pt_ta_assign_many", ["800102", JSON.stringify([{ ticket: tA, dates: [D(40), D(41)] }, { ticket: tB, dates: [D(40), D(42)] }, { ticket: tN, dates: [D(43)] }])]);
  const rb = r.results && r.results.find(x => x.ticket === tB), rn = r.results && r.results.find(x => x.ticket === tN);
  ok(r.ok && r.added === 3 && r.failed === 2, "3 of 5 slots across 3 requests assigned", r);
  ok(rb && /Trùng ca/.test(rb.fails[D(40)] || ""), "overlap between two selected requests refused", rb);
  ok(rn && /phạm vi/.test(rn.error || ""), "request outside the TA's scope refused, others kept", rn);
  r = await as("ta1", "pt_ta_person", ["800102"]);
  ok(r.ok && r.busy.filter(b => b.date >= D(40)).length === 3 && Number(r.hours[D(40).slice(0, 7)]) >= 8 && Number(r.maxHoursMonth) === 90, "person view: busy shifts + hours", r.busy && r.busy.length);
  r = await as("st_ods", "pt_ta_person", ["800102"]); ok(!r.ok, "requesters can't read person view");
  for (const t of [tA, tB, tN]) await as("hrbp", "pt_cancel", [t, "test cleanup"]);

  console.log("• forgot PIN / password (0012)");
  r = await as("anon", "pt_forgot", [{ kind: "store", store: "OWNDAYS SAIGON CENTER HCM", note: "Quản lý mới, không biết PIN" }]);
  ok(r.ok && /Đã gửi yêu cầu tới Admin/.test(r.message), "anon store asks for a reset", r);
  r = await as("anon", "pt_forgot", [{ kind: "store", store: "OWNDAYS SAIGON CENTER HCM" }]); ok(r.ok && r.again, "same store within 15 min is throttled", r);
  r = await as("anon", "pt_forgot", [{ kind: "email", email: "NOBODY@acfc.com.vn" }]); ok(r.ok && /Đã gửi yêu cầu tới Admin/.test(r.message) && !r.again, "unknown account gets the same answer", r);
  r = await as("anon", "pt_forgot", [{ kind: "email", email: "" }]); ok(!r.ok && /email/.test(r.error), "email required", r);
  r = await as("anon", "pt_forgot", [{ kind: "email", email: "HRBP" }]); ok(r.ok, "HR account by username", r);
  r = await as("admin", "pt_inbox"); ok(r.items.filter(i => i.action === "reset_request").length === 2 && r.items.some(i => /User st_ods \(st-ods\) quên mã PIN.*Quản lý mới/.test(i.message)), "admins get 2 alerts, not the unknown one", r.items.filter(i => i.action === "reset_request").map(i => i.message));
  r = await as("hrbp", "pt_inbox"); ok(!r.items.some(i => i.action === "reset_request"), "non-admins get no reset alert");
  r = await as("admin", "pt_counts"); ok(r.resets === 2, "admin counts open resets", r);
  r = await as("hrbp", "pt_admin_resets"); ok(!r.ok, "only admin lists resets");
  r = await as("admin", "pt_admin_resets"); ok(r.ok && r.requests.length === 2 && r.requests.some(x => x.username === "st-ods" && x.note === "Quản lý mới, không biết PIN"), "admin lists open resets", r.requests);
  r = await as("admin", "pt_admin_reset_done", [U.st_ods, "reset"]); ok(r.ok && r.closed === 1, "mark store reset done", r);
  r = await as("admin", "pt_admin_resets"); ok(r.requests.length === 1, "one left");
  r = await as("admin", "pt_counts"); ok(r.resets === 1 && r.unread >= 0, "count drops");
  r = await sqlAs("st_ods", "select * from public.reset_requests"); ok(r.error && /permission/.test(r.error), "no direct table read", r);

  console.log("• admin");
  r = await as("hrbp", "pt_admin_data"); ok(!r.ok, "non-admin denied");
  r = await as("admin", "pt_admin_data"); ok(r.ok && r.profiles.length === 12 && r.responsibilities.length === 6, "admin data", r.profiles && r.profiles.length);
  r = await as("admin", "pt_admin_resp_save", [{ taId: U.ta3, type: "store", brand: "mng", region: "South" }]); ok(r.ok, "add responsibility", r);
  r = await as("ta3", "pt_ta_shifts"); ok(r.ok, "ta3 still fine");
  r = await as("admin", "pt_admin_profile_save", [{ id: U.admin, role: "hrbp" }]); ok(!r.ok, "can't demote self");
  r = await as("admin", "pt_admin_profile_save", [{ id: U.ta3, role: "ta", leadId: U.lead, active: true }]); ok(r.ok, "move ta3 into team");
  r = await as("ta1", "pt_ta_shifts"); ok(r.shifts.some(x => x.store === "NIKE SAIGON CENTER HCM" && !x.mine), "team view now includes ta3's NIKE shifts");
  r = await as("admin", "pt_admin_profile_save", [{ id: U.ta2, role: "ta", active: false }]); ok(r.ok, "deactivate ta2");
  r = await as("ta2", "pt_meta"); ok(!r.ok && /khóa/.test(r.error), "inactive user blocked", r);
  r = await as("admin", "pt_admin_setting_save", ["urgent_days", 3]); ok(r.ok, "setting save");
  r = await as("st_ods", "pt_meta"); ok(r.urgentDays === 3, "setting applied");
  r = await as("st_ods", "pt_password_changed"); ok(r.ok, "password changed flag");

  console.log("• OFFICE / STORE groups (0027) + Marketing e-mail accounts (0026)");
  const grp = async (type, pos, brand) => (await db.query("select private.ticket_group(jsonb_populate_record(null::public.tickets, $1::jsonb)) g", [JSON.stringify({ type, position: pos, brand_code: brand })])).rows[0].g;
  ok(await grp("audit", "Inventory", "AUD") === "OFFICE" && await grp("marketing", "Event Staff", "GAP") === "OFFICE" && await grp("sale_project", "Project Team", "SP") === "OFFICE"
    && await grp("sale_project", "Cashier", "SP") === "STORE" && await grp("sale_project", "Kho", "SP") === "STORE" && await grp("store", "Cashier", "ODS") === "ODS", "ticket groups");
  const cov = async (rt, rb, rr, t) => (await db.query("select private.covers(jsonb_populate_record(null::public.responsibilities, $1::jsonb), jsonb_populate_record(null::public.tickets, $2::jsonb)) c",
    [JSON.stringify({ ticket_type: rt, brand_code: rb, region: rr }), JSON.stringify(t)])).rows[0].c;
  const cash = { type: "sale_project", position: "Cashier", brand_code: "SP", region: "South" }, team = { ...cash, position: "Project Team" }, mk = { type: "marketing", position: "Event Staff", brand_code: "GAP", region: "North" };
  ok(await cov("sale_project", "STORE", "South", cash) && !(await cov("sale_project", "OFFICE", "South", cash)) && await cov("sale_project", "OFFICE", "South", team) && !(await cov("sale_project", "STORE", "South", team)), "Sale Project splits by position");
  ok(await cov("marketing", "OFFICE", "North", mk) && !(await cov("marketing", "OFFICE", "South", mk)) && !(await cov("store", "OFFICE", "North", mk)), "Marketing → OFFICE of its region");
  ok(await cov("sale_project", "*", "*", cash) && await cov("marketing", "GAP", "North", mk) && !(await cov("store", "STORE", "South", { type: "store", brand_code: "ODS", region: "South" })), "old rows work as before");
  await db.query("update public.settings set value = $1 where key = 'depts'", [JSON.stringify([["Marketing – Nhóm 1", "MKT1", "", ["GAP"]], ["Marketing – Nhóm 2", "MKT2", "", []]])]);
  await db.query("update public.profiles set username = 'an.mkt@acfc.com.vn', dept_code = 'MKT1' where id = $1", [U.mkt]);
  r = await as("mkt", "pt_session"); ok(r.ok && r.session.group === "Marketing – Nhóm 1" && r.session.brands.join() === "GAP", "e-mail account finds its group by code", r.session);
  r = await as("mkt", "pt_submit", [{ ...base, type: "marketing", store: "NIKE SAIGON CENTER HCM", reason: "Sự kiện / Activation / Booth", days: { [D(6)]: 1 } }]); ok(!r.ok && /brand|nhóm/i.test(r.error), "other brands refused for that group", r);
  await db.query("update public.profiles set dept_code = 'MKT2' where id = $1", [U.mkt]);
  r = await as("mkt", "pt_session"); ok(r.ok && r.session.brands.length === 0 && r.session.group === "Marketing – Nhóm 2", "group without brands = every brand");
  r = await as("anon", "pt_forgot", [{ kind: "email", email: "an.mkt@acfc.com.vn" }]); const lg = (await db.query("select message from public.ticket_log where action = 'reset_request' order by id desc limit 1")).rows[0].message;
  ok(r.ok && /quên mật khẩu/.test(lg), "Marketing e-mail account forgets a password, not a PIN", lg);

  console.log("• Admin request for any store (0029)");
  const ar = { ...base, store: "OWNDAYS SAIGON CENTER HCM", days: { [D(12)]: 1 } };
  r = await as("admin", "pt_submit", [ar]); ok(r.ok && r.status === "pending", "admin submits for a store, HRBP still approves", r);
  const own = (await db.query("select requester_id, created_by, requester_label from public.tickets where id = $1", [r.id])).rows[0]; ok(own.requester_id === U.st_ods && own.created_by === U.admin && /Admin tạo hộ/.test(own.requester_label), "belongs to the store, created by Admin", own);
  r = await as("st_ods", "pt_inbox"); ok(/Admin tạo hộ/.test(r.items[0].message), "store is told", r.items[0]);
  r = await as("admin", "pt_submit", [{ ...ar, days: { [D(0)]: 1 } }]); ok(!r.ok && /ngày mai/.test(r.error), "same rules: not today", r);
  r = await as("admin", "pt_submit", [{ ...ar, store: "" }]); ok(!r.ok && /cửa hàng/.test(r.error), "a store is required", r);
  for (const u of ["hrbp", "mgr", "ta1"]) { r = await as(u, "pt_submit", [ar]); ok(!r.ok, u + " cannot"); }
  await db.query("update public.profiles set active = false where id = $1", [U.st_ods]);
  r = await as("admin", "pt_submit", [{ ...ar, days: { [D(13)]: 1 } }]); ok(r.ok, "a store without an active account works too", r); await db.query("update public.profiles set active = true where id = $1", [U.st_ods]);

  console.log(`\n${pass} passed, ${fail} failed`);
  await db.end(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
