// Mock data for the User Guide screenshots (local stand-in only; every person and account here is fictitious).
// Run after the schema is loaded: node guide-seed.js
const { Client } = require("pg"); const crypto = require("crypto");
const hash = s => crypto.createHash("sha256").update(String(s)).digest("hex");
const db = new Client({ host: "/tmp", port: 5499, user: "postgres", database: "ptr" });
const U = {};
let TODAY;
const pad = n => String(n).padStart(2, "0");
const D = n => { const x = new Date(TODAY); x.setDate(x.getDate() + n); return x.getFullYear() + "-" + pad(x.getMonth() + 1) + "-" + pad(x.getDate()); };
async function as(user, fn, args = []) {
  await db.query("begin");
  try {
    await db.query("set local role authenticated"); await db.query("select set_config('request.jwt.claim.sub', $1, true)", [U[user]]);
    const r = await db.query(`select public.${fn}(${args.map((_, i) => "$" + (i + 1)).join(",")}) as r`, args.map(a => a !== null && typeof a === "object" && !Array.isArray(a) ? JSON.stringify(a) : a));
    await db.query("commit"); const out = r.rows[0].r;
    if (out && out.ok === false) throw new Error(fn + ": " + out.error);
    return out;
  } catch (e) { await db.query("rollback"); throw new Error(user + " " + fn + " → " + e.message); }
}

(async () => {
  await db.connect();
  TODAY = new Date((await db.query("select (now() at time zone 'Asia/Ho_Chi_Minh')::date::text d")).rows[0].d + "T00:00:00");
  await db.query(`truncate public.stores, public.people, public.profiles, public.responsibilities, public.events, public.tickets, public.ticket_log, public.inbox, public.sync_runs restart identity cascade; delete from auth.users;
    update public.settings set value='2' where key='urgent_days';
    update public.settings set value='"https://script.google.com/macros/s/DEMO/exec"' where key='sync_url';
    update public.settings set value='"HR Communication · hrcommunication@acfc.com.vn"' where key='hr_contact';
    -- store reasons as set live in Admin (18/12/2026)
    update public.reasons set active = false where scope = 'store';
    insert into public.reasons (label, scope, note_required, sort)
      select v.l, 'store', v.n, v.o from (values ('Bổ sung nhân sự', false, 10), ('Nhập hàng & Kiểm kê', false, 30), ('Trưng bày hàng hóa', false, 100),
        ('Khai trương/ Đóng Cửa hàng', false, 101), ('Hỗ trợ vận hành khác', true, 102)) v(l, n, o)
       where not exists (select 1 from public.reasons r where r.label = v.l);
    update public.reasons set active = true where label in ('Bổ sung nhân sự','Nhập hàng & Kiểm kê','Trưng bày hàng hóa','Khai trương/ Đóng Cửa hàng','Hỗ trợ vận hành khác');
    update public.settings set value='[["Marketing – Nhóm 1","MKT1","dept-mkt-1",["GAP","LEV","TOM"]],["Marketing – Nhóm 2","MKT2","dept-mkt-2",["NIK","ODS","MNG"]]]' where key='depts';`);

  const S = [
    ["OWNDAYS SAIGON CENTER HCM", "ODS", "OWNDAYS", "Hồ Chí Minh", "South", "SGCMAL"], ["NIKE SAIGON CENTER HCM", "NIK", "NIKE", "Hồ Chí Minh", "South", "SGCMAL"],
    ["NIKE AEM TAN PHU HCM", "NIK", "NIKE", "Hồ Chí Minh", "South", "AEMTPH"], ["LEVIS CRESCENT MALL HCM", "LEV", "LEVI'S", "Hồ Chí Minh", "South", "CSTMAL"],
    ["GAP VCC DONG KHOI HCM", "GAP", "GAP", "Hồ Chí Minh", "South", "VCCDKH"], ["TOMMY VCC DONG KHOI HCM", "TOM", "TOMMY HILFIGER", "Hồ Chí Minh", "South", "VCCDKH"],
    ["MANGO CRESCENT MALL HCM", "MNG", "MANGO", "Hồ Chí Minh", "South", "CSTMAL"],
    ["LEVIS LOTTE MALL HAN", "LEV", "LEVI'S", "Hà Nội", "North", "LTEHAN"], ["GAP VCC BA TRIEU HAN", "GAP", "GAP", "Hà Nội", "North", "VCCBTR"],
    ["OWNDAYS HANOI CENTRE HAN", "ODS", "OWNDAYS", "Hà Nội", "North", "HNCHAN"], ["NIKE AEM HAI PHONG HPH", "NIK", "NIKE", "Hải Phòng", "North", "AEMHPH"]];
  for (const s of S) await db.query("insert into public.stores (name, brand_code, brand_name, city, region, mall_code) values ($1,$2,$3,$4,$5,$6)", s);

  const P = ["NGUYỄN THỊ MAI ANH", "TRẦN QUỐC BẢO", "LÊ HOÀI CHÂU", "PHẠM NGỌC DIỆP", "HOÀNG MINH ĐỨC", "VÕ THANH HÀ", "ĐẶNG GIA KHÔI", "BÙI BẢO LINH",
    "NGÔ THU NGÂN", "DƯƠNG TẤN PHÁT", "LÝ KIM QUYÊN", "TRỊNH MINH SANG", "PHAN THẢO VY", "HỒ ĐỨC TRUNG", "MAI PHƯƠNG UYÊN", "CAO NHẬT HUY",
    "ĐỖ KHÁNH LINH", "LƯU THANH TÙNG", "TẠ HỒNG NHUNG", "QUÁCH VĂN LỢI"];
  for (let i = 0; i < P.length; i++) {
    const north = i >= 15;
    await db.query("insert into public.people (msnv, full_name, city, region, phone, cccd_last4) values ($1,$2,$3,$4,$5,$6)",
      [String(800120 + i), P[i], north ? "Hà Nội" : "Hồ Chí Minh", north ? "North" : "South", "09" + String(12345670 + i * 137).slice(0, 8), String(2000 + i * 173).slice(-4)]);
  }

  const mk = async (u, pw, role, name, extra = {}) => {
    const email = u.indexOf("@") > 0 ? u : u + "@pt.acfc.internal";
    const id = (await db.query("insert into auth.users (email, pw) values ($1,$2) returning id", [email, hash(pw)])).rows[0].id; U[u] = id;
    await db.query(`insert into public.profiles (id, username, display_name, role, requester_kind, store_id, dept_code, region, lead_id, must_change_pw)
      values ($1,$2,$3,$4,$5,(select id from public.stores where name=$6),$7,$8,$9,$10)`, [id, u, name, role, extra.kind || null, extra.store || null, extra.dept || null, extra.region || null, extra.lead ? U[extra.lead] : null, !!extra.must]);
    if (extra.store) await db.query("update public.stores set login=$1 where name=$2", [u, extra.store]);
  };
  await mk("demo.admin@acfc.com.vn", "Demo12345", "admin", "Demo Admin");
  await mk("demo.manager@acfc.com.vn", "Demo12345", "manager", "Hoàng Gia Bảo");
  await mk("demo.hrbp@acfc.com.vn", "Demo12345", "hrbp", "Trịnh Ngọc Giàu");
  await mk("demo.lead.south@acfc.com.vn", "Demo12345", "ta_lead", "Nguyễn Minh Châu", { region: "South" });
  await mk("demo.ta.south@acfc.com.vn", "Demo12345", "ta", "Nguyễn Lan Chi", { lead: "demo.lead.south@acfc.com.vn", region: "South" });
  await mk("demo.ta.south2@acfc.com.vn", "Demo12345", "ta", "Trần Bích Ngọc", { lead: "demo.lead.south@acfc.com.vn", region: "South" });
  await mk("demo.lead.north@acfc.com.vn", "Demo12345", "ta_lead", "Đặng Quốc Việt", { region: "North" });
  await mk("demo.ta.north@acfc.com.vn", "Demo12345", "ta", "Võ Ngọc Lan", { lead: "demo.lead.north@acfc.com.vn", region: "North" });
  await mk("demo.ta.new@acfc.com.vn", "Temp-4821", "ta", "Nguyễn Hữu Phúc", { lead: "demo.lead.south@acfc.com.vn", region: "South", must: true });
  const storeAcc = {};
  for (let i = 0; i < S.length; i++) { const u = "st-" + String(i + 1).padStart(4, "0"); storeAcc[S[i][0]] = u; await mk(u, "111111", "requester", S[i][0], { kind: "store", store: S[i][0], region: S[i][4] }); }
  await mk("demo.audit@acfc.com.vn", "Demo12345", "requester", "Finance Audit · Miền Nam", { kind: "audit" });
  await mk("dept-mkt-1", "222222", "requester", "Marketing – Nhóm 1", { kind: "marketing", dept: "MKT1" });
  await mk("dept-mkt-2", "222222", "requester", "Marketing – Nhóm 2", { kind: "marketing", dept: "MKT2" });
  await mk("demo.project@acfc.com.vn", "Demo12345", "requester", "Phan Thanh Tùng · Ops Project Team", { kind: "project" });

  const R = [["demo.ta.south@acfc.com.vn", "store", "ODS", "South"], ["demo.ta.south@acfc.com.vn", "store", "NIK", "South"], ["demo.ta.south@acfc.com.vn", "audit", "*", "South"],
    ["demo.ta.south2@acfc.com.vn", "store", "LEV", "South"], ["demo.ta.south2@acfc.com.vn", "store", "GAP", "South"], ["demo.ta.south2@acfc.com.vn", "store", "TOM", "South"], ["demo.ta.south2@acfc.com.vn", "store", "MNG", "South"],
    ["demo.ta.south2@acfc.com.vn", "marketing", "*", "South"], ["demo.lead.south@acfc.com.vn", "sale_project", "*", "South"],
    ["demo.ta.north@acfc.com.vn", "store", "*", "North"], ["demo.ta.north@acfc.com.vn", "marketing", "*", "North"], ["demo.lead.north@acfc.com.vn", "audit", "*", "North"]];
  for (const r of R) await db.query("insert into public.responsibilities (ta_id, ticket_type, brand_code, region) values ($1,$2,$3,$4)", [U[r[0]], r[1], r[2], r[3]]);
  await db.query("update public.settings set value = '[\"Cashier\",\"Project Team\"]' where key = 'sp_positions'");
  await db.query("insert into public.events (name, starts_on, ends_on, enabled, city, region, location) values ('Super Sale 2026', $1, $2, true, 'Hồ Chí Minh', 'South', 'SECC Q7, Hall B')", [D(3), D(20)]);
  await db.query("insert into public.events (name, starts_on, ends_on, enabled, city, region, location) values ('Year-end Warehouse Sale', $1, $2, false, 'Hà Nội', 'North', 'Cung Văn hóa Lao động, Hall A')", [D(30), D(33)]);

  // open full-time requests (as if synced from RRT Tracking ▸ NEW MASTER)
  const ft = (store, position, level, type, open, slaDays, pic) => ({ store, position, job_level: level, hiring_type: type, open_date: open === null ? null : D(open),
    std_close_date: open === null ? null : D(open + slaDays), sla: open === null ? null : (open + slaDays < 0 ? "Late" : "On Track"), pic });
  await db.query("select public.pt_ft_replace($1::jsonb)", [JSON.stringify([
    ft("OWNDAYS SAIGON CENTER HCM", "Sales Associate", "Store Staff", "Replacement", -45, 15, "Nguyễn Lan Chi"),
    ft("OWNDAYS SAIGON CENTER HCM", "Optician", "Specialist", "Replacement", -5, 45, "Nguyễn Lan Chi"),
    ft("NIKE AEM TAN PHU HCM", "Sales Associate", "Store Staff", "Replacement", -60, 15, "Nguyễn Lan Chi"),
    ft("NIKE AEM TAN PHU HCM", "Sales Associate", "Store Staff", "Replacement", -38, 15, "Nguyễn Lan Chi"),
    ft("NIKE AEM TAN PHU HCM", "Cashier", "Store Staff", "Replacement", -6, 15, "Trần Bích Ngọc"),
    ft("NIKE SAIGON CENTER HCM", "Cashier", "Store Staff", "Replacement", -12, 15, "Trần Bích Ngọc"),
    ft("LEVIS LOTTE MALL HAN", "Assistant Store Manager", "Store Leader", "Replacement", -50, 30, "Võ Ngọc Lan"),
    ft("GAP VCC DONG KHOI HCM", "Sales Associate", "Store Staff", "Organic", -3, 15, "Trần Bích Ngọc"),
    ft("TOMMY VCC DONG KHOI HCM", "Sales Associate", "Store Staff", "Replacement", -30, 15, "Trần Bích Ngọc"),
    ft("TOMMY VCC DONG KHOI HCM", "Sales Supervisor", "Store Leader", "Replacement", -9, 30, "Trần Bích Ngọc"),
    ft("NIKE AEM HAI PHONG HPH", "Sales Associate", "Store Staff", "Replacement", -70, 15, "Võ Ngọc Lan"),
    ft("NIKE AEM HAI PHONG HPH", "Sales Associate", "Store Staff", "Replacement", -41, 15, "Võ Ngọc Lan"),
    ft("OWNDAYS HANOI CENTRE HAN", "Optician", "Specialist", "NSO", null, 45, "Võ Ngọc Lan"),
    ft("JO MALONE", "Cashier", "Store Staff", "Replacement", -8, 15, "Trần Bích Ngọc")])]);
  await db.query("insert into public.sync_runs (kind, requested_by, started_at, finished_at, ok, message) values ('fulltime','tự động', now() - interval '20 minutes', now() - interval '20 minutes', true, '14 FT đang tuyển · 13 khớp cửa hàng · không khớp: JO MALONE'), ('stores','tự động', now() - interval '20 minutes', now() - interval '20 minutes', true, '11 cửa hàng (0 đã đóng)'), ('people','tự động', now() - interval '20 minutes', now() - interval '20 minutes', true, '20 người (20 đã xác nhận) · 0 ngừng')");

  const HR = "demo.hrbp@acfc.com.vn", TA = "demo.ta.south@acfc.com.vn", TA2 = "demo.ta.south2@acfc.com.vn", TAN = "demo.ta.north@acfc.com.vn";
  const days = (from, to, hc) => { const o = {}; for (let i = from; i <= to; i++) o[D(i)] = hc; return o; };
  const R1 = "Bổ sung nhân sự", R2 = "Trưng bày hàng hóa";

  // ---- history: last 3 weeks (HRBP Nhập bù), mostly filled — feeds the Dashboard
  const hist = [
    ["OWNDAYS SAIGON CENTER HCM", "09:00", "17:00", -20, -14, 1, R1, TA, [0, 1]], ["NIKE SAIGON CENTER HCM", "14:00", "22:00", -18, -10, 2, R2, TA, [2, 3]],
    ["NIKE AEM TAN PHU HCM", "12:00", "20:00", -15, -6, 1, R1, TA, [4]], ["LEVIS CRESCENT MALL HCM", "09:00", "17:00", -14, -8, 1, R2, TA2, [5]],
    ["GAP VCC DONG KHOI HCM", "16:00", "22:00", -12, -3, 1, R2, TA2, [6]], ["TOMMY VCC DONG KHOI HCM", "08:00", "22:00", -10, -1, 1, R1, TA2, [7]],
    ["LEVIS LOTTE MALL HAN", "09:00", "17:00", -16, -5, 1, R1, TAN, [15]], ["NIKE AEM HAI PHONG HPH", "14:00", "22:00", -12, -2, 2, R2, TAN, [16, 17]]];
  for (const [store, s, e, a, b, hc, rsn, ta, ppl] of hist) {
    const r = await as(HR, "pt_hr_backdate", [{ store, start: s, end: e, reason: rsn, note: "", backdateRef: "Email " + D(a).slice(8) + "/" + D(a).slice(5, 7) + " – cửa hàng xin bổ sung", days: days(a, b, hc) }]);
    for (const k of ppl) {
      const all = Object.keys(days(a, b, 1)).filter(d => d >= D(-30)).filter((d, i) => (i + k) % 5 !== 0);   // leave a few gaps
      await as(ta, "pt_ta_save", [r.id, String(800120 + k), all, []]);
    }
  }

  // ---- upcoming, approved
  const st = name => storeAcc[name];
  let r;
  r = await as(st("OWNDAYS SAIGON CENTER HCM"), "pt_submit", [{ start: "09:00", end: "17:00", reason: R1, note: "1 SA nghỉ phép năm", days: days(3, 4, 1) }]);
  await as(HR, "pt_decide", [r.id, true, "OK"]); await as(TA, "pt_ta_save", [r.id, "800120", [D(3), D(4)], []]);
  r = await as(st("OWNDAYS SAIGON CENTER HCM"), "pt_submit", [{ start: "14:00", end: "22:00", reason: R2, note: "Cuối tuần cao điểm", days: { [D(7)]: 2, [D(8)]: 2, [D(9)]: 1 } }]);
  await as(HR, "pt_decide", [r.id, true, null]); await as(TA, "pt_ta_save", [r.id, "800121", [D(7), D(8), D(9)], []]); await as(TA, "pt_ta_save", [r.id, "800122", [D(7)], []]);
  r = await as(st("OWNDAYS SAIGON CENTER HCM"), "pt_submit", [{ start: "12:00", end: "20:00", reason: R2, note: "", days: { [D(12)]: 1 } }]);
  await as(HR, "pt_decide", [r.id, false, "Cửa hàng đã có nhân viên luân chuyển từ OWNDAYS PARC MALL hỗ trợ ngày này."]);
  r = await as("demo.project@acfc.com.vn", "pt_submit", [{ type: "sale_project", eventId: "1", position: "Cashier", start: "08:00", end: "22:00", reason: "Sale Project (sự kiện bán hàng)", note: "Super Sale – quầy thu ngân", days: days(5, 8, 2) }]);
  await as(HR, "pt_decide", [r.id, true, null]); await as("demo.lead.south@acfc.com.vn", "pt_ta_save", [r.id, "800123", [D(5), D(6), D(7)], []]);
  r = await as(st("LEVIS CRESCENT MALL HCM"), "pt_submit", [{ start: "09:00", end: "17:00", reason: R1, note: "", days: days(4, 6, 1) }]);
  await as(HR, "pt_decide", [r.id, true, null]); await as(TA2, "pt_ta_save", [r.id, "800124", [D(4), D(5)], []]);
  r = await as(st("GAP VCC BA TRIEU HAN"), "pt_submit", [{ start: "14:00", end: "22:00", reason: R2, note: "", days: days(3, 7, 1) }]);
  await as(HR, "pt_decide", [r.id, true, null]); await as(TAN, "pt_ta_save", [r.id, "800135", [D(3), D(4), D(5)], []]);
  r = await as(st("NIKE AEM HAI PHONG HPH"), "pt_submit", [{ start: "09:00", end: "17:00", reason: R1, note: "2 SA nghỉ việc, đang tuyển thay", days: days(4, 8, 2) }]);
  await as("demo.manager@acfc.com.vn", "pt_decide", [r.id, true, "Duyệt – ưu tiên tuyển FT song song"]);

  // ---- waiting for HRBP / Manager
  await as(st("NIKE AEM TAN PHU HCM"), "pt_submit", [{ start: "14:00", end: "22:00", reason: R2, note: "Cuối tuần + chương trình Member Day", days: { [D(6)]: 2, [D(7)]: 2, [D(8)]: 1 } }]);
  await as(st("LEVIS LOTTE MALL HAN"), "pt_submit", [{ start: "09:00", end: "17:00", reason: R1, note: "ASM nghỉ việc, SA kiêm nhiệm", days: { [D(4)]: 1, [D(5)]: 1 } }]);
  await as(st("TOMMY VCC DONG KHOI HCM"), "pt_submit", [{ start: "12:00", end: "20:00", reason: R1, note: "", urgentReason: "SA nghỉ ốm đột xuất 2 ngày", days: { [D(2)]: 1, [D(3)]: 1 } }]);
  await as("demo.audit@acfc.com.vn", "pt_submit", [{ start: "08:00", end: "22:00", reason: "Kiểm kê định kỳ", note: "Kiểm kê cuối năm – quận 1 & 7", stores: ["OWNDAYS SAIGON CENTER HCM", "NIKE SAIGON CENTER HCM", "LEVIS CRESCENT MALL HCM"], days: { [D(10)]: 4 } }]);
  await as("dept-mkt-1", "pt_submit", [{ start: "09:00", end: "21:00", reason: "Sự kiện / Activation / Booth", note: "Booth GAP Holiday – sảnh Vincom", store: "GAP VCC DONG KHOI HCM", days: { [D(10)]: 3, [D(11)]: 3 } }]);
  // inbox: mark older items read so the bell shows only recent ones
  await db.query("update public.inbox set read_at = now() where log_id in (select id from public.ticket_log where action in ('backdated','assigned'))");
  console.log("guide data seeded · today", D(0));
  await db.end();
})().catch(e => { console.error(e.message); process.exit(1); });
