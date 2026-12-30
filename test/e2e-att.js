// Phase 2 browser walkthrough: upload → View 2 → TA → Store → TA → HRBP → View 1 → C&B → Admin. Run: node e2e-att.js [phone|desktop]
// Needs the local Postgres (with 0018–0024) and mockserver.js on :8787. Seeds its own data (December 2026, period 01–15).
const { chromium } = require("/opt/npm-tools/node_modules/playwright");
const { Client } = require("pg");
const fs = require("fs"), crypto = require("crypto");
const BASE = "http://localhost:8787/";
const device = process.argv[2] || "desktop";
const VIEW = device === "phone" ? { width: 390, height: 844 } : { width: 1360, height: 900 };
const hash = s => crypto.createHash("sha256").update(String(s)).digest("hex");
let pass = 0, fail = 0, shot = 0; const errors = [];
const ok = (c, n, x) => { if (c) pass++; else { fail++; console.log("  ✗", n, x !== undefined ? JSON.stringify(x).slice(0, 300) : ""); } };

async function seed() {
  const db = new Client({ host: "/tmp", port: 5499, user: "postgres", database: "ptr" }); await db.connect();
  await db.query(`truncate public.stores, public.people, public.profiles, public.responsibilities, public.events, public.tickets, public.ticket_log, public.inbox,
    public.machines, public.scan_uploads, public.att_batches, public.att_exports restart identity cascade; delete from auth.users; delete from public.holidays_dated;`);
  await db.query(fs.readFileSync(__dirname + "/../supabase/migrations/0019_pay_rules.sql", "utf8")); await db.query(fs.readFileSync(__dirname + "/../supabase/migrations/0036_policy_2027.sql", "utf8"));
  await db.query(`update public.settings set value = '90' where key = 'max_hours_month'`);
  await db.query(`update public.settings set value = case key when 'att_merge_min' then '3'::jsonb else '2'::jsonb end where key in ('att_merge_min','att_store_days')`);
  await db.query(`insert into public.stores (name, brand_code, brand_name, city, region, mall_code, mall_name) values
    ('OWNDAYS SAIGON CENTER HCM','ODS','OWNDAYS','Hồ Chí Minh','South','SGCMAL','SAIGON CENTRE'),
    ('NIKE SAIGON CENTER HCM','NIK','NIKE','Hồ Chí Minh','South',null,'SAIGON CENTRE'),
    ('OWNDAYS PARC MALL HCM','ODS','OWNDAYS','Hồ Chí Minh','South','PRCMAL','PARC MALL')`);
  await db.query(`insert into public.people (msnv, full_name, city, region, verified_at) values
    ('800101','NGUYEN VAN A','Hồ Chí Minh','South','2026-10-07 10:00+07'), ('800102','TRAN THI B','Hồ Chí Minh','South','2026-10-07 10:00+07'),
    ('800103','LE VAN C','Hồ Chí Minh','South','2026-10-07 10:00+07'), ('800104','PHAM THI D','Hồ Chí Minh','South','2026-12-05 10:00+07')`);
  const U = {};
  const users = [["admin@acfc.com.vn", "admin", "Test Admin"], ["hrbp@acfc.com.vn", "hrbp", "Test HRBP"], ["lead@acfc.com.vn", "ta_lead", "Test TA Lead"],
    ["cbl@acfc.com.vn", "cb_lead", "Test C&B Lead"], ["cb@acfc.com.vn", "cb", "Test C&B"]];
  for (const [e, r, n] of users) { const id = (await db.query("insert into auth.users (email, pw) values ($1,$2) returning id", [e, hash("Test1234!")])).rows[0].id; U[r] = id;
    await db.query(`insert into public.profiles (id, username, display_name, role, must_change_pw) values ($1,$2,$3,$4,false)`, [id, e, n, r]); }
  const sid = (await db.query("insert into auth.users (email, pw) values ('store-ods-sgc@pt.acfc.internal',$1) returning id", [hash("123456")])).rows[0].id;
  await db.query(`insert into public.profiles (id, username, display_name, role, requester_kind, store_id, must_change_pw) values ($1,'store-ods-sgc','OWNDAYS SAIGON CENTER HCM','requester','store',(select id from public.stores where name='OWNDAYS SAIGON CENTER HCM'),false)`, [sid]);
  await db.query(`update public.stores set login='store-ods-sgc' where name='OWNDAYS SAIGON CENTER HCM'`);
  await db.query(`insert into public.responsibilities (ta_id, ticket_type, brand_code, region) values ($1,'store','*','*')`, [U.ta_lead]);
  const shift = async (store, s, e, d, m) => {
    const t = (await db.query(`insert into public.tickets (code, type, region, city, store_id, brand_code, position, shift_start, shift_end, reason, status)
      select 'T' || floor(random()*1e7)::int, 'store', region, city, id, brand_code, 'Part-time Sales Staff', $2, $3, 'Test', 'approved' from public.stores where name=$1 returning id`, [store, s, e])).rows[0].id;
    const sl = (await db.query(`insert into public.slots (ticket_id, work_date, seq, status) values ($1,$2,1,'filled') returning id`, [t, d])).rows[0].id;
    await db.query(`insert into public.assignments (slot_id, msnv, assigned_by_name) values ($1,$2,'test')`, [sl, m]);
  };
  const O = "OWNDAYS SAIGON CENTER HCM";
  await shift(O, "17:00", "23:00", "2026-12-01", "800101");
  await shift(O, "17:00", "23:00", "2026-12-01", "800102");
  await shift(O, "08:00", "12:00", "2026-12-02", "800101");
  await shift(O, "17:00", "22:00", "2026-12-02", "800101");
  await shift(O, "08:00", "12:00", "2026-12-04", "800101");
  await shift("NIKE SAIGON CENTER HCM", "12:20", "17:00", "2026-12-04", "800101");
  await shift(O, "09:00", "14:00", "2026-12-07", "800104");
  await shift(O, "22:00", "06:00", "2026-12-10", "800103");
  await shift(O, "09:00", "14:00", "2026-12-12", "800103");
  await db.end();
}
// a machine export like the real one: header row, then code / date / time / machine
function machineCsv() {
  const M = "HCM Owndays Saigon Center", N = "HCM Nike Saigon Center";
  const r = [["Mã NV", "Ngày", "Giờ", "Tên máy"],
    ["800101", "01/12/2026", "16:50:12", M], ["800101", "01/12/2026", "23:10:40", M],
    ["800102", "01/12/2026", "16:50:00", M], ["800102", "01/12/2026", "17:10:00", M], ["800102", "01/12/2026", "22:45:00", M], ["800102", "01/12/2026", "23:10:00", M],
    ["800101", "02/12/2026", "07:55:00", M], ["800101", "02/12/2026", "22:10:00", M],
    ["800101", "04/12/2026", "07:58:00", M], ["800101", "04/12/2026", "17:05:00", N],
    ["800101", "06/12/2026", "09:00:00", M], ["800101", "06/12/2026", "15:00:00", M],
    ["800104", "07/12/2026", "10:20:00", M], ["800104", "07/12/2026", "14:03:00", M],
    ["800103", "10/12/2026", "21:55:00", M], ["800103", "11/12/2026", "06:05:00", M]];
  const f = __dirname + "/shots/machine-0112-1512.csv"; fs.writeFileSync(f, r.map(x => x.join(",")).join("\n")); return f;
}

(async () => {
  await seed();
  fs.mkdirSync(__dirname + "/shots", { recursive: true });
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ viewport: VIEW, locale: "vi-VN" });
  ctx.on("dialog", d => d.accept());
  await ctx.route("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/**", r => r.fulfill({ path: __dirname + "/node_modules/xlsx/dist/xlsx.full.min.js", contentType: "text/javascript" }));
  await ctx.route("https://fonts.googleapis.com/**", r => r.fulfill({ body: "", contentType: "text/css" }));
  const page = await ctx.newPage();
  page.on("pageerror", e => errors.push("PAGEERROR " + e.message));
  page.on("console", m => { if (m.type() === "error" && !/fonts|favicon/.test(m.text())) errors.push(m.text()); });
  const snap = async n => page.screenshot({ path: `${__dirname}/shots/att-${device}-${String(++shot).padStart(2, "0")}-${n}.png`, fullPage: true });
  const app = () => page.locator("#app").innerText();
  const waitToast = async re => { await page.waitForFunction(r => { const t = document.getElementById("toast"); return t && !t.hidden && new RegExp(r).test(t.textContent); }, re.source, { timeout: 15000 }).catch(() => {}); return page.locator("#toast").innerText(); };
  async function loginHR(acc) { await page.goto(BASE); await page.waitForSelector(".login"); await page.click('[data-group="mail"]'); await page.fill("#fAcc", acc); await page.fill("#fPw", "Test1234!"); await page.click("#loginBtn"); await page.waitForSelector("body.has-nav:not(.is-typing) #view > *"); }
  // menu: a screen is a visible menu item, or a tab inside its group
  async function tabKey(k) {
    await page.waitForSelector("body.has-nav:not(.is-typing)");
    const at = () => page.locator(`[data-tatab="${k}"], [data-tab="${k}"]`).filter({ visible: true });
    if (!(await at().count())) await page.locator(`[data-navgroup="${k.startsWith("admin:") ? "admin" : ["att", "people", "payroll", "attadmin"].includes(k) ? "att" : ["dash", "headcount"].includes(k) ? "dash" : "req"}"]`).filter({ visible: true }).click();
    await at().first().click();
  }
  async function logout() { await page.click("#menuBtn"); await page.click("#logoutBtn"); await page.waitForSelector(".login"); await page.evaluate(() => localStorage.clear()); await page.goto(BASE); await page.waitForSelector(".login"); }
  let t;
  const KEYS = { "Chấm công": "att", "Bảng công": "att", "Tổng hợp giờ": "people", "Bảng lương": "payroll", "Cài đặt lương": "attadmin", "Việc cần làm": "inbox", "Dashboard": "dash", "Ca cần xếp": "shifts" };
  const tab = async label => { await tabKey(KEYS[label] || label); await page.waitForTimeout(400); };

  console.log("• TA Lead uploads 01–15/12");
  await loginHR("lead@acfc.com.vn");
  await tab("Chấm công");
  ok(/Chưa có dữ liệu chấm công/.test(await app()), "empty state before upload");
  await page.click("#atUp");
  await page.selectOption("#upM", "2026-12"); await page.selectOption("#upH", "1");
  await page.setInputFiles("#upF", machineCsv());
  await page.waitForSelector("#upP .dtable", { timeout: 15000 });
  const prev = await page.locator("#upP .notice").innerText();
  ok(/16\s*lần quẹt hợp lệ/.test(prev) && /4\s*người/.test(prev), "preview reads the CSV (16 scans, 4 people)", prev.slice(0, 200));
  await snap("upload-preview");
  await page.click("#upGo");
  await page.waitForSelector("#upOpen", { timeout: 30000 });
  ok(/Đã tải dữ liệu kỳ 01–15\/12\/2026/.test(await page.locator("#modalBody").innerText()) && /chưa gửi cửa hàng/.test(await page.locator("#modalBody").innerText()), "upload finished, nothing sent yet");
  await snap("upload-done");
  await page.click("#upOpen");
  await page.waitForSelector(".atbatches");
  ok((await page.locator(".atbatches tbody tr").count()) === 2, "2 store timesheets (Owndays + Nike)");
  await page.click('[data-lv="shift"]'); await page.waitForSelector(".atbatches tfoot");
  t = await app();
  ok((await page.locator(".atshifts tbody tr").count()) >= 5 && /Giờ còn thiếu/.test(t) && /Tổng/.test(t), "View 2 by shift: store × shift rows");
  await snap("by-shift");
  if (device === "desktop") {   // header stays in view while the table scrolls
    await page.setViewportSize({ width: 1360, height: 420 });
    const pos = await page.evaluate(() => { const card = document.querySelector(".card.tablecard"); card.scrollTop = 120;
      const th = card.querySelector("thead th").getBoundingClientRect().top, ft = card.querySelector("tfoot td").getBoundingClientRect().bottom, c = card.getBoundingClientRect();
      return { scrolls: card.scrollHeight > card.clientHeight, head: Math.round(th - c.top), foot: Math.round(c.bottom - ft) }; });
    ok(pos.scrolls && Math.abs(pos.head) <= 2 && Math.abs(pos.foot) <= 2, "header and total row stay in view while scrolling", pos);
    await snap("sticky-header");
    await page.evaluate(() => { document.querySelector(".card.tablecard").scrollTop = 0; });
    await page.setViewportSize(VIEW);
  }
  await page.click('.atbatches tr[data-shift="09:00–14:00"]:has-text("OWNDAYS")'); await page.waitForSelector(".atgrid tr.is-focus");
  ok(true, "shift row opens the grid on that shift");
  await page.click("#atBack"); await page.waitForSelector(".atbatches"); await page.click('[data-lv="store"]'); await page.waitForSelector(".atbatches tbody tr");
  await snap("batches");
  await page.click('.atbatches tr:has-text("OWNDAYS SAIGON CENTER HCM")');
  await page.waitForSelector(".atlines");
  t = await app();
  ok(/Chưa gửi cửa hàng/.test(t) && /Liền ca/.test(t) && /Thiếu giờ ra/.test(t) && /Ngày đăng ký vân tay/.test(t), "View 2 shows flags (Liền ca, missing Out, registration)");
  await snap("batch-draft");
  await page.click('[data-lnv="grid"]'); await page.waitForSelector(".atgrid");
  ok((await page.locator(".atgrid tbody tr").count()) >= 4 && (await page.locator(".atchip--err").count()) >= 3, "shift × day grid with missing shifts in red");
  await snap("batch-grid");
  await page.click('[data-lnv="line"]'); await page.waitForSelector(".atlines");
  ok((await page.locator("[data-edit]").count()) === 0 && (await page.locator("#atSubmit").count()) === 0, "no editing before the store has checked");
  await page.click("[data-ver='a']"); ok(/Thực tế/.test(await app()), "version switch"); await page.click("[data-ver='w']");
  await page.waitForSelector("#atSend"); await page.click("#atBack"); await page.waitForSelector("#atSendAll"); await snap("unsent");
  await page.click("#atSendAll"); await page.waitForSelector("#atSendOk"); await snap("send-confirm"); await page.click("#atSendOk"); ok(/Đã gửi 1 bảng công/.test(await waitToast(/Đã gửi/)), "one button sends the timesheets to the stores");
  await page.waitForFunction(() => !document.querySelector("#atSendAll") && document.querySelector(".atbatches tbody tr")); ok(/Chờ cửa hàng xác nhận/.test(await app()), "…and the button is gone");
  await tab("Dashboard"); await page.waitForSelector(".atdash .atkpi", { timeout: 15000 });
  t = await page.locator(".atdash").innerText();
  ok(/Chờ TA kiểm tra/.test(t) && /Liền ca chờ xác nhận/.test(t) && /Chờ cửa hàng/.test(t) && /Giờ quy đổi tháng/.test(t) && !/Đã chốt/.test(t), "TA Lead dashboard: timesheet tiles for TA", t.slice(0, 200));
  await snap("dash-talead");
  await page.click('.atdash [data-attgo="with_store"]'); await page.waitForSelector(".atbatches");
  ok((await page.locator(".atbatches tbody tr").count()) >= 1 && /Chờ cửa hàng xác nhận/.test(await app()), "tile opens Chấm công filtered");
  await tab("Tổng hợp giờ"); await page.waitForSelector(".kpis");
  t = await app(); ok(/Tổng hợp giờ/.test(t) && !/Tạm tính/.test(t), "View 1 for TA Lead: hours, no pay"); await snap("view1-lead");
  await logout();

  console.log("• Store verifies");
  await page.click('[data-group="store"]'); await page.selectOption("#fBrand", "ODS"); await page.selectOption("#fCity", "Hồ Chí Minh");
  await page.selectOption("#fStore", "OWNDAYS SAIGON CENTER HCM"); await page.fill("#fPin", "123456"); await page.click("#loginBtn"); await page.waitForSelector("body.has-nav:not(.is-typing) #view > *");
  await tab("Việc cần làm"); await page.waitForSelector("[data-batch]"); ok(/Kiểm tra bảng công/.test(await app()), "store: the timesheet is a To-do"); await snap("store-todo");
  await tab("Bảng công"); await page.waitForSelector("[data-period]"); await snap("store-periods");
  await tab("Việc cần làm"); await page.click("[data-batch]"); await page.waitForSelector(".atlines");
  t = await app(); ok(!/Tạm tính/.test(t) && /Sửa giờ/.test(t), "store sees its timesheet without pay");
  ok(/Cửa hàng/.test(await page.locator(".atsteps li.is-now").innerText()), "flow stepper shows the store step");
  if (device !== "phone") { const w = await page.evaluate(() => document.querySelector(".app").getBoundingClientRect().width); ok(w > 1100, "timesheet page uses the wide layout", w); }
  await page.waitForSelector("#atbar #atVerify"); ok(/còn thiếu giờ/.test(await page.locator("#atbar").innerText()), "bar warns about lines without In / Out"); await snap("store-lines");
  await page.click('tr:has-text("02/12") >> nth=0 >> [data-edit]'); await page.waitForSelector("#edSave"); ok((await page.locator("#edB2bOk").count()) === 0, "store has no Liền ca buttons");
  await page.fill("#edOutT", "12:00"); await page.fill("#edR", "Quên quẹt ra"); await snap("store-edit"); await page.click("#edSave");
  ok(/Đã lưu/.test(await waitToast(/Đã lưu/)), "store corrects a missing Out"); await page.waitForSelector(".atadj");
  ok(/1 đã sửa/.test(await page.locator("#atbar").innerText()) && (await page.locator("[data-flag]").count()) === 0 && !/Nhờ TA/.test(await app()), "bottom bar counts the change; no Nhờ TA", await page.locator("#atbar").innerText());
  // a refresh stays on the same timesheet
  await page.reload(); await page.waitForSelector(".atlines", { timeout: 15000 }); ok(await page.locator("#atbar #atVerify").isVisible() && /OWNDAYS/.test(await app()), "refresh stays on the open timesheet");
  await page.click("#atVerify"); await page.waitForSelector("#atVerifyOk"); await snap("store-confirm");
  await page.click("#atVerifyOk"); ok(/Đã xác nhận/.test(await waitToast(/Đã xác nhận/)), "store sends it to TA");
  await page.waitForSelector(".badge:has-text('Chờ TA kiểm tra')"); await snap("store-done");
  await tab("Việc cần làm"); await page.waitForTimeout(500); ok((await page.locator("[data-batch]").count()) === 0, "the store's To-do is empty again");
  await logout();

  console.log("• TA Lead finalises, HRBP decides");
  await loginHR("lead@acfc.com.vn"); await tab("Việc cần làm"); await page.waitForSelector('[data-att="store_done"]'); await snap("ta-todo"); await page.click('[data-att="store_done"]'); await page.waitForSelector(".atbatches"); await page.click('.atbatches tr:has-text("OWNDAYS")');
  await page.waitForSelector("#atSubmit"); await snap("ta-check");
  await page.click("#atSubmit"); ok(/Liền ca/.test(await waitToast(/Liền ca/)), "sending is blocked while Liền ca is pending");
  await page.click("#atBackGo"); await page.waitForSelector("#rtGo"); await page.locator('tr:has-text("02/12") [data-no]').first().click(); await page.waitForSelector("#rmT"); await page.fill("#rmT", "Có ai xác nhận giờ ra không?"); await page.click("#rmOk");
  await page.waitForSelector("tr.is-picked .atreason"); ok(/Trả lại 1 dòng/.test(await page.locator("#rtGo").innerText()), "TA marks a line for the store"); await snap("ta-return");
  await page.click("#rtGo"); ok(/Đã trả lại cửa hàng/.test(await waitToast(/Đã trả lại/)), "TA returns it to the store"); await page.waitForSelector(".atsteps li.is-back"); await logout();
  await page.click('[data-group="store"]'); await page.selectOption("#fBrand", "ODS"); await page.selectOption("#fCity", "Hồ Chí Minh");
  await page.selectOption("#fStore", "OWNDAYS SAIGON CENTER HCM"); await page.fill("#fPin", "123456"); await page.click("#loginBtn"); await page.waitForSelector("body.has-nav:not(.is-typing) #view > *");
  await tab("Việc cần làm"); await page.waitForSelector("[data-batch]"); ok(/TA trả lại bảng công/.test(await app()), "store: returned timesheet is a To-do"); await page.click("[data-batch]"); await page.waitForSelector(".atask"); await snap("store-returned");
  await page.click("#atVerify"); await page.click("#atVerifyOk"); await waitToast(/Đã xác nhận/); await logout();
  await loginHR("lead@acfc.com.vn"); await tab("Chấm công"); await page.click("[data-period]"); await page.click('.atbatches tr:has-text("OWNDAYS")'); await page.waitForSelector("#atSubmit");
  await page.click('[data-edit]:has-text("Liền ca")'); await page.waitForSelector("#edB2bOk"); await snap("liền-ca"); await page.click("#edB2bOk"); await waitToast(/Liền ca/);
  await page.click('tr:has-text("02/12") >> nth=0 >> [data-edit]'); await page.waitForSelector(".athist"); await page.fill("#edOutT", "11:30"); await page.fill("#edR", "Theo camera"); await snap("ta-edit"); await page.click("#edSave"); await waitToast(/Đã lưu/);
  await page.waitForSelector("[data-hist]"); await page.click("[data-hist]"); ok((await page.locator(".athist li").count()) === 2 && /Cửa hàng/.test(await page.locator(".athist").innerText()), "history shows the store's and the TA's figure"); await snap("history"); await page.click("#modalBody [data-close]");
  await page.waitForSelector("#atSubmit"); await page.click("#atSubmit"); ok(/Đã gửi HRBP/.test(await waitToast(/Đã gửi HRBP/)), "TA submits to HRBP");
  await logout();
  await loginHR("hrbp@acfc.com.vn"); await tab("Chấm công"); await page.click("[data-period]"); await page.click('.atbatches tr:has-text("OWNDAYS")');
  await page.waitForSelector("#atDecideGo"); await page.click("#atDecideGo"); await page.waitForSelector(".atwarn", { timeout: 15000 });
  t = await page.locator("#atPrev").innerText();
  ok(/dòng đã điều chỉnh/.test(t), "HRBP pre-check (adjusted lines)", t.slice(0, 200));
  await page.waitForSelector("#atbar #dcAll:not([disabled])");
  await page.locator('tr:has-text("12/12") [data-no]').click(); await page.waitForSelector("#rmT");
  await page.click('[data-q="Cần cửa hàng xác nhận lại"]'); await page.click("#rmOk"); await page.waitForSelector("#atbar #dcRej");
  ok(/trả TA 1 dòng/.test(await page.locator("#atbar").innerText()), "HRBP return: bar switches to return button");
  await snap("hrbp-warning");
  await page.locator('tr:has-text("12/12") [data-ok]').click(); await page.waitForSelector("#atbar #dcAll");
  ok(await page.locator("tr.is-picked").count() === 0, "HRBP can undo a return");
  await tab("Dashboard"); await page.waitForSelector(".atdash .atkpi", { timeout: 15000 });
  ok(await page.locator("#atbar").count() === 0 && !(await page.evaluate(() => document.body.classList.contains("is-wide"))), "leaving the timesheet clears the bar and wide page");
  t = await page.locator(".atdash").innerText();
  ok(/Chờ HRBP xác nhận/.test(t) && /Đã chốt/.test(t) && !/Chờ TA kiểm tra/.test(t), "HRBP dashboard: HRBP tiles", t.slice(0, 200));
  await snap("dash-hrbp");
  await page.click('.atdash [data-attgo="submitted"]'); await page.waitForSelector(".atbatches"); await page.click('.atbatches tr:has-text("OWNDAYS")');
  await page.waitForSelector("#atDecideGo"); await page.click("#atDecideGo"); await page.waitForSelector(".atwarn", { timeout: 15000 });
  await page.click("#atbar #dcAll:not([disabled])"); ok(/Đã xác nhận bảng công/.test(await waitToast(/Đã xác nhận/)), "HRBP confirms all");
  await page.waitForSelector(".badge:has-text('Đã chốt')"); ok(/K\/h/.test(await app()), "HRBP sees pay"); await snap("confirmed");
  await tab("Bảng lương"); await page.waitForSelector("[data-export]"); ok(/2026-12/.test(await app()), "payroll lists the December cycle"); await snap("payroll");
  await logout();

  console.log("• C&B, Admin");
  await loginHR("cb@acfc.com.vn");
  const tabs = await page.locator(".nav__item").filter({ visible: true }).allInnerTexts();
  ok(tabs.length === 5 && tabs.join("|").includes("Chấm công") && tabs.join("|").includes("Bảng lương") && !tabs.join("|").includes("Duyệt yêu cầu"), "C&B sees only its tabs", tabs);
  await tab("Chấm công"); await page.click("[data-period]"); await page.waitForSelector(".atbatches");
  ok((await page.locator(".atbatches tbody tr").count()) === 1, "C&B sees only the confirmed timesheet");
  await tab("Bảng lương"); await page.click("[data-export]"); await page.waitForSelector("#exGo");
  ok(/người có giờ đã chốt/.test(await page.locator("#modalBody").innerText()), "export check modal"); await snap("cb-export");
  await page.click("#exGo"); ok(/Chưa cấu hình Apps Script/.test(await waitToast(/Apps Script/)), "export asks for the Apps Script address");
  await page.keyboard.press("Escape");
  await logout();
  await loginHR("admin@acfc.com.vn"); await tab("Cài đặt lương"); await page.waitForSelector("[data-sec]");
  for (const s of ["settings", "rates", "mult", "cycles", "machines", "malls"]) { await page.click(`[data-sec="${s}"]`); await page.waitForTimeout(250); await snap("admin-" + s); }
  const db = new Client({ host: "/tmp", port: 5499, user: "postgres", database: "ptr" }); await db.connect();
  // one Save button: off until something changes, back off when the edit is undone, saves every change at once
  const phone = device === "phone", SB = "[data-saveall]", off = () => page.locator(SB).isDisabled();
  await page.click('[data-sec="settings"]'); await page.waitForSelector(SB);
  ok((await page.locator("[data-save]").count()) === 0 && await off(), "settings: one Save button, off with no changes");
  await page.fill('[data-set="att_merge_min"]', "4"); ok(!(await off()), "settings: an edit turns Save on");
  await page.fill('[data-set="att_merge_min"]', "3"); ok(await off(), "settings: undoing the edit turns it off");
  await page.fill('[data-set="att_merge_min"]', ""); await page.click(SB); ok(/nhập một số/.test(await waitToast(/nhập một số/)), "settings: an empty value is refused");
  await page.fill('[data-set="att_merge_min"]', "4"); await page.fill('[data-set="att_store_days"]', "5"); await snap("admin-settings-edited");
  { const b = await page.locator(SB).boundingBox(), v = page.viewportSize(), n = await page.locator(".botnav").boundingBox().catch(() => null), s = await page.locator('[data-sec="settings"]').boundingBox();
    ok(phone ? b.y + b.height <= (n ? n.y : v.height) : Math.abs((b.y + b.height / 2) - (s.y + s.height / 2)) < 12, phone ? "settings: Save stays above the menu" : "settings: Save is on the tab line", [b, n, s]); }
  ok(await page.evaluate(() => { const t = document.querySelector(".settable").closest(".tscroll"); return t.scrollWidth <= t.clientWidth + 1; }), "settings: table fits without sideways scrolling");
  await page.click(SB); await page.waitForFunction(() => { const b = document.querySelector("[data-saveall]"); return b && b.disabled && !b.querySelector(".spinner") && document.querySelector('[data-set="att_store_days"]').value === "5"; });
  ok((await db.query("select count(*)::int n from public.settings where (key,value::text) in (('att_merge_min','4'),('att_store_days','5'))")).rows[0].n === 2, "settings: both changes saved together");
  await db.query("update public.settings set value = case key when 'att_merge_min' then '3'::jsonb else '2'::jsonb end where key in ('att_merge_min','att_store_days')"); await db.end();
  await page.click('[data-sec="mult"]'); await page.waitForSelector("[data-mult]"); ok((await page.locator("[data-msave]").count()) === 0 && await off(), "multipliers: one Save button, off with no changes");
  await page.locator("[data-mult]").nth(1).fill("1.55"); await page.click(SB); ok(/Đã lưu hệ số/.test(await waitToast(/Đã lưu hệ số/)), "multipliers saved");
  await page.waitForTimeout(500); await page.locator("[data-mult]").nth(1).fill("1.5"); await page.click(SB); await page.waitForTimeout(700);
  await page.click('[data-sec="rates"]'); ok((await page.locator(SB).count()) === 0, "no Save button where rows open their own form"); ok(/28\.000 đ/.test(await app()) && /Quảng Ninh/.test(await app()), "rates table shows default 28K and QNI 30K");
  await page.click('[data-sec="mult"]'); await page.fill("#hdD", "2027-02-06"); await page.fill("#hdN", "Tết Nguyên Đán"); await page.click("#hdAdd");
  ok(/Đã thêm/.test(await waitToast(/Đã thêm/)), "admin adds a dated holiday");
  await page.click('[data-sec="machines"]'); ok(/HCM Owndays Saigon Center/.test(await app()), "machines list");
  // the tab bar keeps its scroll position when a tab is picked (phone: the bar scrolls sideways)
  await page.evaluate(() => { const b = document.querySelector(".tabs"); b.scrollLeft = b.scrollWidth; });
  const before = await page.evaluate(() => document.querySelector(".tabs").scrollLeft);
  await page.click('.tab:has-text("Cài đặt lương")'); await page.waitForTimeout(300);
  const after = await page.evaluate(() => document.querySelector(".tabs").scrollLeft);
  ok(before === 0 || after > 0, "tab bar keeps its scroll position", { before, after });

  console.log(`\n${pass} passed, ${fail} failed${errors.length ? "\nPage errors:\n  " + [...new Set(errors)].join("\n  ") : ""}`);
  await browser.close(); process.exit(fail || errors.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
