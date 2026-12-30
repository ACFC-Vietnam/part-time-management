// Seeds the local DB with demo stores, people and accounts for browser tests. Passwords are test-only.
const { Client } = require("pg"); const crypto = require("crypto");
const hash = s => crypto.createHash("sha256").update(String(s)).digest("hex");
(async () => {
  const db = new Client({ host: "/tmp", port: 5499, user: "postgres", database: "ptr" }); await db.connect();
  await db.query(`truncate public.stores, public.people, public.profiles, public.responsibilities, public.events, public.tickets, public.ticket_log, public.inbox, public.sync_runs restart identity cascade; delete from auth.users;
    update public.settings set value='2' where key='urgent_days'; update public.settings set value='["Cashier","Project Team"]' where key='sp_positions'; update public.settings set value='"https://script.google.com/macros/s/TEST/exec"' where key='sync_url';
    update public.settings set value='[["Marketing – Nhóm 1","MKT1","dept-mkt",["GAP","ODS"]],["Marketing – Nhóm 2","MKT2","dept-mkt-2",[]]]' where key='depts';`);
  const S = [["OWNDAYS SAIGON CENTER HCM","ODS","OWNDAYS","Hồ Chí Minh","South","SGCMAL"],["NIKE SAIGON CENTER HCM","NIK","NIKE","Hồ Chí Minh","South","SGCMAL"],
    ["OWNDAYS PARC MALL HCM","ODS","OWNDAYS","Hồ Chí Minh","South","PRCMAL"],["GAP VCC BA TRIEU HAN","GAP","GAP","Hà Nội","North","VCCBTR"],
    ["MANGO GOLD COAST KHO","MNG","MANGO","Khánh Hòa","South","GLDCST"],["TOMMY HILFIGER VCC DONG KHOI HCM","TOM","TOMMY HILFIGER","Hồ Chí Minh","South","VCCDKH"]];
  for (const s of S) await db.query("insert into public.stores (name, brand_code, brand_name, city, region, mall_code) values ($1,$2,$3,$4,$5,$6)", s);
  // open full-time requests (as synced from RRT Tracking ▸ NEW MASTER): 2 at ODS SGC (1 late), 1 at NIKE SGC, 1 unmatched
  const vn = n => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
  await db.query("select public.pt_ft_replace($1::jsonb)", [JSON.stringify([
    { store: "OWNDAYS SAIGON CENTER HCM", position: "Sales Associate", job_level: "Store Staff", hiring_type: "Replacement", open_date: vn(-45), std_close_date: vn(-30), sla: "Late", pic: "Nguyen Lan Chi" },
    { store: "OWNDAYS SAIGON CENTER HCM", position: "Optician", job_level: "Specialist", hiring_type: "Replacement", open_date: vn(-5), std_close_date: vn(40), sla: "On Track", pic: "Bui Ngoc Bao Yen" },
    { store: "NIKE SAIGON CENTER HCM", position: "Cashier", job_level: "Store Staff", hiring_type: "NSO", open_date: null, pic: "Mai Hoang Thao Loan" },
    { store: "JO MALONE", position: "Cashier" }])]);
  await db.query("insert into public.sync_runs (kind, requested_by, finished_at, ok, message) values ('fulltime', 'tự động', now(), true, '4 FT đang tuyển · 3 khớp cửa hàng · không khớp: JO MALONE')");
  const names = ["NGUYEN THI ANH","TRAN VAN BINH","LE HOAI CHAU","PHAM NGOC DUNG","HOANG MINH GIANG","VO THANH HA","DANG GIA KHOA","BUI BAO LINH"];
  for (let i = 0; i < names.length; i++) await db.query("insert into public.people (msnv, full_name, city, region, phone, cccd_last4) values ($1,$2,$3,$4,$5,$6)",
    [String(800100 + i), names[i], i === 3 ? "Hà Nội" : "Hồ Chí Minh", i === 3 ? "North" : "South", "09010000" + String(10 + i), String(1000 + i * 111)]);
  const U = {};
  const mk = async (u, pw, role, name, extra = {}) => {
    const id = (await db.query("insert into auth.users (email, pw) values ($1,$2) returning id", [u.includes("@") ? u : u + "@pt.acfc.internal", hash(pw)])).rows[0].id; U[u] = id;
    await db.query(`insert into public.profiles (id, username, display_name, role, requester_kind, store_id, dept_code, region, lead_id, must_change_pw)
      values ($1,$2,$3,$4,$5,(select id from public.stores where name=$6),$7,$8,$9,$10)`, [id, u, name, role, extra.kind || null, extra.store || null, extra.dept || null, extra.region || null, extra.lead ? U[extra.lead] : null, !!extra.must]);
    if (extra.store) await db.query("update public.stores set login=$1 where name=$2", [u, extra.store]);
  };
  await mk("admin", "admin12345", "admin", "Luan Le");
  await mk("hrbp.trang", "hrbp12345", "hrbp", "Le Thi Phuong Trang");
  await mk("ops.manager", "manager12345", "manager", "Ops Manager");
  await mk("chi.lead", "lead12345", "ta_lead", "Nguyen Lan Chi");
  await mk("loan.mai", "ta123456", "ta", "Mai Hoang Thao Loan", { lead: "chi.lead", region: "South" });
  await mk("trang.phan", "ta123456", "ta", "Phan Thi Trang", { lead: "chi.lead", region: "North" });
  await mk("st-0001", "111111", "requester", "OWNDAYS SAIGON CENTER HCM", { kind: "store", store: "OWNDAYS SAIGON CENTER HCM", region: "South" });
  await mk("st-0002", "222222", "requester", "NIKE SAIGON CENTER HCM", { kind: "store", store: "NIKE SAIGON CENTER HCM", region: "South", must: true });
  await mk("audit.south", "audit12345", "requester", "Finance Audit South", { kind: "audit" });
  await mk("dept-mkt", "333333", "requester", "Marketing", { kind: "marketing", dept: "MKT" });
  await mk("mkt.one@acfc.com.vn", "marketing12345", "requester", "Marketing Mkt One", { kind: "marketing", dept: "MKT1" });
  await mk("pt.ops", "project12345", "requester", "Ops Project Team", { kind: "project" });
  const R = [["loan.mai","store","ODS","South"],["loan.mai","store","NIK","South"],["loan.mai","audit","*","South"],["trang.phan","store","GAP","North"],["trang.phan","marketing","*","*"],["chi.lead","store","*","South"],["chi.lead","sale_project","*","*"]];
  for (const r of R) await db.query("insert into public.responsibilities (ta_id, ticket_type, brand_code, region) values ($1,$2,$3,$4)", [U[r[0]], r[1], r[2], r[3]]);
  await db.query("insert into public.events (name, starts_on, ends_on, enabled) values ('Super Sale 2026', (now() at time zone 'Asia/Ho_Chi_Minh')::date + 3, (now() at time zone 'Asia/Ho_Chi_Minh')::date + 20, true)");
  console.log("seeded"); await db.end();
})();
