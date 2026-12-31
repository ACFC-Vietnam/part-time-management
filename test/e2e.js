// Browser walkthrough of every role against the local stand-in. Run: node e2e.js [phone|desktop]
const { chromium } = require("/opt/npm-tools/node_modules/playwright");
const BASE = "http://localhost:8787/";
const device = process.argv[2] || "phone";
const VIEW = device === "phone" ? { width: 390, height: 844 } : { width: 1280, height: 860 };
const pad = n => String(n).padStart(2, "0");
const vnToday = () => { const d = new Date(Date.now() + 7 * 3600e3); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); };
const D = n => { const d = vnToday(); d.setUTCDate(d.getUTCDate() + n); return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()); };
let pass = 0, fail = 0, shot = 0; const errors = [];
const ok = (c, n) => { if (c) pass++; else { fail++; console.log("  ✗", n); } };

(async () => {
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: device === "phone" ? 2 : 1, locale: "vi-VN" });
  ctx.on("dialog", d => d.accept());
  const page = await ctx.newPage();
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", e => errors.push("PAGEERROR " + e.message));
  require("fs").mkdirSync(__dirname + "/shots", { recursive: true });
  const snap = async name => page.screenshot({ path: `${__dirname}/shots/${device}-${pad(++shot)}-${name}.png`, fullPage: false });
  const text = () => page.locator("#app").innerText();
  const toastText = async () => (await page.locator("#toast").isVisible()) ? page.locator("#toast").innerText() : "";
  // menu: a screen is a visible menu item, or a tab inside its group
  async function tab(k) {
    await page.waitForSelector("body.has-nav:not(.is-typing)");
    const at = () => page.locator(`[data-tatab="${k}"], [data-tab="${k}"]`).filter({ visible: true });
    if (!(await at().count())) await page.locator(`[data-navgroup="${k.startsWith("admin:") ? "admin" : ["att", "people", "payroll", "attadmin"].includes(k) ? "att" : ["dash", "headcount"].includes(k) ? "dash" : "req"}"]`).filter({ visible: true }).click();
    await at().first().click();
  }
  async function logout() { await page.click("#menuBtn"); await page.click("#logoutBtn"); await page.waitForSelector(".login"); }
  async function loginStore(name, pin) {
    await page.click('[data-group="store"]');
    const brand = name.split(" ")[0] === "OWNDAYS" ? "ODS" : "NIK";
    await page.selectOption("#fBrand", brand); await page.selectOption("#fCity", "Hồ Chí Minh"); await page.selectOption("#fStore", name);
    await page.fill("#fPin", pin); await page.click("#loginBtn");
  }
  async function loginHR(acc, pw) { await page.click('[data-group="mail"]'); await page.fill("#fAcc", acc); await page.fill("#fPw", pw); await page.click("#loginBtn"); await page.waitForSelector("body.has-nav #view > *"); }
  // one day in one calendar, turning the month page when needed (month ends)
  async function calDay(cal, iso) {
    for (const nav of ["1", "1", "-1", "-1", "-1", "-1"]) { if (await page.locator(`${cal} [data-day="${iso}"]`).count()) break; const b = page.locator(`${cal} [data-nav="${nav}"]`); if (await b.count() && await b.isEnabled()) await b.click(); }
    await page.click(`${cal} [data-day="${iso}"]`);
  }
  async function tapDay(iso) {
    for (let i = 0; i < 3; i++) { if (await page.locator(`#cal [data-day="${iso}"], #bdCal [data-day="${iso}"], #taCal [data-day="${iso}"]`).count()) break; await page.click('[data-nav="1"]'); }
    await page.click(`[data-day="${iso}"]`);
  }

  await page.goto(BASE); await page.waitForSelector(".login");
  ok((await page.locator("[data-group]").count()) === 2 && /Email công ty/.test(await text()), "two ways to sign in: store, e-mail"); ok(/Liên hệ team HR để được hỗ trợ/.test(await text()) && (await page.locator('.login__foot a[href="mailto:luan.lephuocthanh@acfc.com.vn"]').count()) === 1, "support contact on the sign-in page"); ok(await page.locator("#botnav").isHidden() && await page.locator("#topnav").isHidden(), "no menu before sign-in"); await snap("login");

  // ---------- store request (urgent + normal day)
  console.log("• store request");
  await loginStore("OWNDAYS SAIGON CENTER HCM", "111111");
  await page.waitForSelector("#cal");
  ok((await page.locator(`[data-day="${D(0)}"]:enabled`).count()) === 0, "today not selectable");
  await page.click('[data-shift="09:00-17:00"]');
  await tapDay(D(1)); /* first tap selects + focuses */ await page.click('[data-role="focus"] [data-step="1"]');   // D+1 × 2
  await tapDay(D(6));
  await page.waitForSelector("#urgReason"); ok(true, "urgent box shown");
  ok(await page.locator("[data-submit2]").isDisabled(), "submit disabled without reason");
  await page.fill("#urgReason", "Nhân viên nghỉ đột xuất");
  await page.click('[data-reason="Thiếu nhân sự (nghỉ phép, nghỉ việc)"]');
  await snap("new-request");
  await page.click("[data-submit2]"); await page.waitForSelector("#confirmSubmit"); await snap("confirm");
  await page.click("#confirmSubmit"); await page.waitForSelector(".success");
  const code1 = (await page.locator(".success__code").innerText()).trim();
  ok(/^PT\d{4}-\d{5}$/.test(code1), "ticket code " + code1); ok((await text()).includes("chờ HRBP duyệt"), "pending message"); await snap("success");
  await page.click("#toList"); await page.waitForSelector(".req"); ok((await text()).includes("Chờ HRBP duyệt"), "list shows pending");
  ok((await text()).includes("GẤP"), "urgent tag in list");
  ok((await page.locator(".ftchip").count()) === 0 && !(await text()).includes("FT đang tuyển"), "store does not see full-time count");
  ok((await page.locator(".userow").count()) === 0, "store does not see month usage");
  // a second request, cancelled while pending; stores no longer see Sale Project
  await tab("new"); await page.waitForSelector("#cal");
  ok((await page.locator("#typeChips").count()) === 0 && !(await text()).includes("Sale Project"), "store has no Sale Project option");
  await page.click('[data-shift="08:00-22:00"]'); await tapDay(D(4)); await page.click('[data-reason="Thiếu nhân sự (nghỉ phép, nghỉ việc)"]');
  await page.click("[data-submit2]"); await page.click("#confirmSubmit"); await page.waitForSelector(".success");
  const code2 = (await page.locator(".success__code").innerText()).trim();
  await page.click("#toList"); await page.waitForSelector(".req");
  await page.locator(".req", { hasText: code2 }).locator("[data-cancelall]").click(); await page.fill("#rpText", "Đổi kế hoạch"); await page.click("#rpOk");
  await page.waitForTimeout(600); ok((await page.locator(".req", { hasText: code2 }).count()) === 0 || (await page.locator(".req", { hasText: code2 }).innerText()).includes("Đã hủy"), "cancel pending ticket");
  await logout();

  // ---------- Sale Project: HRBP sets it up, Project Team requests
  console.log("• Sale Project");
  await page.click('[data-group="mail"]'); await page.fill("#fAcc", "pt.ops"); await page.fill("#fPw", "project12345"); await page.click("#loginBtn");
  await page.waitForSelector(".empty"); ok((await text()).includes("Chưa có Sale Project nào đang mở"), "Project Team: nothing open until HR sets city + location");
  await logout();
  await loginHR("hrbp.trang", "hrbp12345");
  await tab("sp"); await page.waitForSelector("#spTable");
  ok((await page.locator("#spTable").innerText()).includes("Thiếu địa điểm"), "HR list flags the project without location");
  await page.click('#spTable [data-spedit]'); await page.selectOption("#spC", "Hồ Chí Minh"); await page.fill("#spL", "SECC Q7, Hall B"); await snap("hr-sp-edit");
  await page.click("#spOk"); await page.waitForSelector('#spTable .badge--done');
  ok((await page.locator("#spTable").innerText()).includes("SECC Q7, Hall B"), "HRBP saves city + location");
  await page.fill("#spPosNew", "Kho"); await page.click("#spPosAdd"); await page.click("#spPosSave"); await page.waitForTimeout(600);
  ok((await page.locator("#spPos").innerText()).includes("Kho"), "HRBP adds a position"); await snap("hr-sp");
  await logout();
  await page.click('[data-group="mail"]'); await page.fill("#fAcc", "pt.ops"); await page.fill("#fPw", "project12345"); await page.click("#loginBtn");
  await page.waitForSelector("#spCards");
  ok((await page.locator('#spCards [data-event][aria-pressed="true"]').count()) === 1, "the only open project is preselected");
  ok((await page.locator("#posChips [data-pos]").count()) === 3, "positions: Cashier, Project Team, Kho");
  ok((await page.locator(`[data-day="${D(2)}"]:enabled`).count()) === 0, "days limited to project dates");
  await page.click('#posChips [data-pos="Cashier"]'); await page.click('[data-shift="08:00-22:00"]');
  await tapDay(D(4)); await page.click('[data-reason="Sale Project (sự kiện bán hàng)"]'); await snap("project-request");
  ok((await page.locator("#summary").innerText()).includes("SECC Q7, Hall B"), "summary shows location");
  await page.click("[data-submit2]"); await page.waitForSelector("#confirmSubmit");
  ok((await page.locator("#modalBody").innerText()).includes("Cashier"), "confirm shows position");
  await page.click("#confirmSubmit"); await page.waitForSelector(".success");
  const codeSP = (await page.locator(".success__code").innerText()).trim(); ok(/^PT\d{4}-\d{5}$/.test(codeSP), "Sale Project ticket " + codeSP);
  await page.click("#toList"); await page.waitForSelector(".req"); ok((await page.locator(".req", { hasText: codeSP }).innerText()).includes("SECC Q7"), "Project Team list shows project · location");
  await logout();

  // ---------- HRBP approves
  console.log("• HRBP");
  await loginHR("hrbp.trang", "hrbp12345");
  await page.waitForSelector(".req"); await snap("hrbp-approve");
  ok((await text()).includes(code1), "HRBP sees pending ticket");
  const ftc = page.locator(`.req:has-text("${code1}") .ftchip`);
  ok(/FT đang tuyển\s*2/.test(await ftc.innerText()) && /1 trễ/.test(await ftc.innerText()), "pending card shows FT 2 · 1 late");
  const ur = await page.locator(`.req:has-text("${code1}") .userow`).first().innerText();
  ok(/Cửa hàng · T\d+\/\d{4}/.test(ur) && /Yêu cầu\s*\d+\s*ca/.test(ur) && /chờ duyệt/.test(ur) && /Đã xếp\s*\d+\s*ca/.test(ur), "pending card shows store's month usage", ur);
  await ftc.click(); await page.waitForSelector(".ftlist__item"); await snap("hrbp-ft-list");
  const ftTxt = await page.locator("#modalBody").innerText();
  ok(/Sales Associate/.test(ftTxt) && /Trễ hạn/.test(ftTxt) && /45/.test(ftTxt) && /Nguyen Lan Chi/.test(ftTxt) && /Lúc gửi yêu cầu: 2/.test(ftTxt), "FT list: position, late, days open, PIC, snapshot");
  await page.click("#modalBody [data-close]");
  await page.click(`.req:has-text("${code1}") [data-detail]`); await page.waitForSelector("#modalBody .ftlist__item"); ok(true, "ticket detail shows FT list"); await snap("hrbp-detail-ft");
  ok((await page.locator("#modalBody .usetable tbody tr").count()) >= 1, "ticket detail shows month usage table");
  await page.click("#modalBody [data-close]");
  await page.click(`.req:has-text("${code1}") [data-approve]`); await page.fill("#apNote", "OK, ưu tiên ngày gấp"); await page.click("#apOk");
  await page.waitForTimeout(700); ok((await toastText()).includes("Đã duyệt"), "approved toast");
  const url0 = await page.locator("#view h1").first().innerText();
  await page.click("#bellBtn"); await page.waitForSelector("#notifPop .inbox__item"); await snap("hrbp-bell");
  ok((await page.locator("#notifPop").innerText()).includes("gửi yêu cầu") && (await page.locator("#view h1").first().innerText()) === url0, "bell opens a panel over the same page");
  const un0 = await page.locator("#notifPop .inbox__dot").count(), it0 = await page.locator("#notifPop .inbox__item").count(), b0 = Number(await page.locator("#bellN").innerText());
  ok(un0 >= 1 && un0 === b0, "red dot on each unread one, same number on the bell", { un0, b0 });
  await page.locator("#notifPop .inbox__item.is-unread").first().click(); await page.waitForSelector("#modalBody .timeline");
  await page.click("#modalBody [data-close]"); await page.waitForTimeout(300);
  ok(await page.locator("#notifPop").isVisible() && (await page.locator("#notifPop .inbox__dot").count()) === un0 - 1 && (await page.locator("#notifPop .inbox__item").count()) === it0 && (await page.locator("#notifPop .is-read").count()) >= 1, "checked one stays in the panel, dimmed, without a dot"); await snap("hrbp-bell-read");
  await page.reload(); await page.waitForSelector("body.has-nav"); await page.waitForTimeout(500); await page.click("#bellBtn"); await page.waitForSelector("#notifPop .is-read"); ok((await page.locator("#notifPop .inbox__item").count()) === it0, "a reload keeps the session");
  await page.mouse.click(5, 300); ok(await page.locator("#notifPop").isHidden(), "a tap outside closes it");
  // back after more than 30 minutes: only the unread ones are in the panel, the rest on the full page
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem("ptr.notif")); s.t -= 31 * 60e3; localStorage.setItem("ptr.notif", JSON.stringify(s)); }); await page.reload(); await page.waitForSelector("body.has-nav"); await page.waitForTimeout(500);
  await page.click("#bellBtn"); await page.waitForTimeout(500); ok((await page.locator("#notifPop .is-read").count()) === 0 && (await page.locator("#notifPop .inbox__item").count()) === un0 - 1, "new session: checked ones are gone from the panel");
  await page.click(".notif__all"); await page.waitForSelector("#notifPage .inbox__item"); ok((await page.locator("#notifPage .inbox__item").count()) >= it0 && /Trước đó/.test(await text()) && await page.locator("#notifPop").isHidden(), "all notifications page has the past ones"); await snap("hrbp-all-notif");
  await tab("inbox"); await page.waitForTimeout(200); ok((await page.locator("#view .inbox__item").count()) === 0 && /Việc cần làm/.test(await text()), "To-do lists tasks, not notifications"); await snap("hrbp-todo");
  await tab("dash"); await page.waitForSelector(".kpi--urgent"); ok((await text()).includes("Yêu cầu gấp"), "dash urgent KPI"); await snap("hrbp-dash");
  if (D(1).slice(8) !== "01") ok(/còn tuyển FT/.test(await page.locator(".kpi--ft").innerText()) && /FT đang tuyển: 4/.test(await page.locator(".kpi--ft").innerText()) && /100%/.test(await page.locator(".kpi--ft .kpi__value").innerText()), "dash FT tile: 1/1 ticket at a store with open FT = 100%");
  await logout();

  // ---------- TA assigns
  console.log("• TA");
  await loginHR("loan.mai", "ta123456");
  await page.waitForSelector("[data-ta-open]"); await snap("ta-shifts");
  ok(/FT đang tuyển\s*2/.test(await page.locator(`.req:has([data-ta-open="${code1}"]) .ftchip`).innerText()), "TA card shows FT count");
  ok((await page.locator(".userow").count()) === 0, "TA does not see month usage");
  await page.click(`[data-ta-open="${code1}"]`); await page.waitForSelector("#candList");
  await page.fill("#candQ", "ANH");
  ok(/còn 90h T/.test(await page.locator('[data-cand="800100"]').innerText()), "candidate shows hours left this month");
  await page.click('[data-cand="800100"]'); await page.waitForSelector("#taCal");
  ok(/tối đa 90 giờ/.test(await page.locator("#taHours").innerText()) && (await page.locator("#taHours .hourscell").count()) >= 1, "person card shows monthly hours");
  await calDay("#taCal", D(1)); await calDay("#taCal", D(6));
  await page.click("#taSave"); await page.waitForSelector(".notice--ok"); ok((await page.locator("#modalBody").innerText()).includes("đã xếp 2 ngày"), "TA saved 2 days"); await snap("ta-saved");
  await page.click("#modalBody [data-close]");
  await logout();
  await loginHR("trang.phan", "ta123456"); await page.waitForSelector("body.has-nav #view > *");
  await page.waitForSelector('[data-scope="all"]'); await page.click('[data-scope="all"]'); await page.waitForTimeout(300);
  ok((await text()).includes("OWNDAYS SAIGON CENTER"), "team-mate sees the ODS shift");
  await page.click(`[data-ta-open="${code1}"]`); ok((await page.locator("#modalBody").innerText()).includes("chỉ xem"), "team-mate read-only");
  await page.click("#modalBody [data-close]"); await logout();

  // ---------- store sees filled, reduces with reason, inbox
  console.log("• store follow-up");
  await loginStore("OWNDAYS SAIGON CENTER HCM", "111111");
  await tab("list"); await page.waitForSelector(".req");
  ok((await text()).includes("Đang tìm 1 người"), "list shows open count after assignment");
  await page.click(`.req:has-text("${code1}") [data-detail]`); await page.waitForSelector(".timeline"); ok((await page.locator("#modalBody").innerText()).includes("NGUYEN THI ANH"), "detail shows assigned name"); await snap("store-detail");
  await page.click("#modalBody [data-close]");
  await page.click(`.req:has-text("${code1}") [data-edit]`);
  const minus = page.locator(`#modalBody [data-day="${D(1)}"] [data-step="-1"]`);
  await minus.click(); await page.fill("#rdReason", "Nhân viên đi làm lại"); await page.click("#rdSave");
  await page.waitForTimeout(700); ok((await toastText()).includes("hủy 1"), "reduce open slot ok");
  await page.click("#bellBtn"); await page.waitForSelector("#notifPop .inbox__item"); ok((await page.locator("#notifPop").innerText()).includes("duyệt"), "store bell shows approval"); await snap("store-inbox");
  await logout();

  // ---------- audit pool + marketing
  console.log("• audit + marketing");
  await page.click('[data-group="mail"]'); await page.fill("#fAcc", "audit.south"); await page.fill("#fPw", "audit12345"); await page.click("#loginBtn");
  await page.waitForSelector("#storeList");
  await page.click('[data-store="OWNDAYS PARC MALL HCM"]'); await page.click('[data-store="GAP VCC BA TRIEU HAN"]');
  ok((await text()).includes("tách thành 2 yêu cầu"), "mixed region warning");
  await page.click('[data-unpick="GAP VCC BA TRIEU HAN"]'); await page.click('[data-store="NIKE SAIGON CENTER HCM"]');
  await page.click('[data-shift="08:00-22:00"]'); await tapDay(D(8)); await page.click('[data-reason="Kiểm kê định kỳ"]');
  await page.click("[data-submit2]"); await page.click("#confirmSubmit"); await page.waitForSelector(".success"); ok(true, "audit pool submitted"); await logout();
  await page.click('[data-group="mail"]'); await page.fill("#fAcc", "mkt.one@acfc.com.vn"); await page.fill("#fPw", "marketing12345"); await page.click("#loginBtn"); await page.waitForSelector("#storeList");
  ok(!(await page.locator("#storeList").innerText()).includes("NIKE"), "marketing group 1 sees only its brands");
  await page.selectOption("#storeBrand", "GAP"); await page.click('[data-store="GAP VCC BA TRIEU HAN"]');
  await page.click('[data-shift="09:00-17:00"]'); await tapDay(D(9)); await page.click('[data-reason="Sự kiện / Activation / Booth"]');
  await page.click("[data-submit2]"); await page.click("#confirmSubmit"); await page.waitForSelector(".success"); ok(true, "marketing submitted"); await logout();

  // ---------- HRBP rejects marketing, backdates
  console.log("• HRBP reject + backdate");
  await loginHR("hrbp.trang", "hrbp12345"); await page.waitForSelector(".req");
  await page.click('.req:has-text("Marketing") [data-reject]'); await page.fill("#rpText", "Sự kiện đã có agency lo"); await page.click("#rpOk"); await page.waitForTimeout(600);
  ok((await toastText()).includes("Đã từ chối"), "reject ok");
  await tab("backdate"); await page.waitForSelector("#bdCal");
  await page.selectOption("#bdStore", "OWNDAYS SAIGON CENTER HCM"); await page.selectOption("#bdS", "09:00"); await page.selectOption("#bdE", "17:00");
  await calDay("#bdCal", D(-2)); await page.click('#bdReasons [data-reason="Thiếu nhân sự (nghỉ phép, nghỉ việc)"]');
  await page.click("#bdGo"); await page.waitForTimeout(500); ok((await page.locator("#bdErr").innerText()).includes("email"), "backdate needs email ref");
  await page.fill("#bdRef", "Email 14/12 ODS SGC"); await page.click("#bdGo"); await page.waitForTimeout(700); ok((await toastText()).includes("slot chuyển cho TA"), "backdate created"); await snap("hrbp-backdate");
  await logout();

  // ---------- Admin
  console.log("• admin");
  await loginHR("admin", "admin12345"); await tab("admin:users"); await page.waitForSelector(".admintable"); await snap("admin-users");
  await page.click("#uNew"); await page.fill("#fU", "new.ta@acfc.com.vn"); await page.fill("#fN", "New TA"); await page.selectOption("#fR", "ta"); await page.selectOption("#fL", { label: "Nguyen Lan Chi" });
  const tmp = await page.inputValue("#fP"); await page.click("#fOk"); await page.waitForTimeout(700); ok((await text()).includes("new.ta@acfc.com.vn"), "admin created TA with company email");
  await tab("admin:resp"); await page.waitForSelector("#rAdd"); ok((await text()).includes("Chưa có người phụ trách"), "coverage gaps listed"); await snap("admin-resp");
  await page.selectOption("#rTa", { label: "New TA" }); await page.selectOption("#rType", "store"); await page.selectOption("#rBrand", "TOM"); await page.selectOption("#rRegion", "South");
  await page.click("#rAdd"); await page.waitForTimeout(600); ok((await text()).includes("TOM"), "responsibility added");
  await page.selectOption("#rTa", { label: "New TA" }); await page.selectOption("#rBrand", "OFFICE"); await page.selectOption("#rRegion", "South");
  ok(await page.locator("#rType").isDisabled(), "OFFICE picks its own request types"); await page.click("#rAdd"); await page.waitForTimeout(900);
  const offRows = await page.locator(".admintable tbody tr", { hasText: "OFFICE" }).allInnerTexts(); ok(offRows.length === 3 && ["Audit", "Marketing", "Sale Project"].every(x => offRows.join().includes(x)), "OFFICE = Audit + Marketing + Sale Project rows"); await snap("admin-office");
  await tab("admin:mkt"); await page.waitForSelector("[data-saveall]"); await snap("admin-mkt");
  ok(/2 người: /.test(await page.locator("#mkRows").innerText()) && (await page.locator("#mkRows").innerText()).includes("Chưa có người"), "groups list their people");
  await page.click("#mkAdd"); await page.locator('.mkrow [data-k="name"]').last().fill("Marketing – Nhóm 3"); await page.locator('.mkrow [data-k="brands"]').last().fill("NIK"); await page.click("[data-saveall]"); await page.waitForTimeout(700);
  ok((await page.locator(".mkrow").count()) === 3 && (await toastText()).includes("Đã lưu nhóm"), "new Marketing group saved without an account");
  await tab("admin:users"); await page.click("#uNew"); await page.selectOption("#fR", "cb"); await page.fill("#fU", "new.cb@acfc.com.vn"); await page.fill("#fN", "New CB"); await page.click("#fOk"); await page.waitForTimeout(700); ok((await text()).includes("new.cb@acfc.com.vn"), "admin created a C&B account");
  await tab("admin:users"); await page.click("#uNew"); await page.selectOption("#fR", "requester"); await page.selectOption("#fK", "marketing");
  ok(await page.locator("#fD").isVisible() && (await page.locator("#fULabel").innerText()).includes("Email công ty"), "Marketing person: e-mail + group list");
  await page.fill("#fU", "mkt.three@acfc.com.vn"); await page.fill("#fN", "Mkt Three"); await page.selectOption("#fD", "MKT3"); const mkPw = await page.inputValue("#fP"); await page.click("#fOk"); await page.waitForTimeout(700);
  ok((await text()).includes("mkt.three@acfc.com.vn"), "admin created a Marketing person");
  ok((await page.locator('[data-sec="events"]').count()) === 0 && (await page.locator('[data-navgroup="req"]').count()) === 2, "Sale Project is in the request group, not Admin");
  await tab("admin:reasons"); await page.waitForSelector(".admintable"); await snap("admin-reasons");
  await tab("admin:settings"); await page.waitForSelector("[data-set]"); await snap("admin-settings");
  ok((await page.locator("[data-saveall]").count()) === 1 && await page.locator("[data-saveall]").isDisabled(), "admin settings: one Save button, off with no changes");
  await tab("admin:sync"); await page.waitForSelector(".admintable"); await snap("admin-sync");
  // bulk import: one TA Lead + one TA with coverage, one bad row first
  await tab("admin:users"); await page.waitForSelector("#uBulk"); await page.click("#uBulk");
  await page.fill("#bkText", "Email\tHọ tên\tVai trò\tMiền\tEmail TA Lead\tPhụ trách\nlead.north@acfc.com.vn\tLead North\tTA Lead\tNorth\t\t*\nx@gmail.com\tBad\tTA\tNorth\t\tGAP");
  await page.waitForTimeout(400); ok(await page.locator("#bkGo").isDisabled() && (await page.locator("#bkPreview").innerText()).includes("không phải email công ty"), "bulk: bad row blocks import");
  await page.fill("#bkText", "Email\tHọ tên\tVai trò\tMiền\tEmail TA Lead\tPhụ trách\nlead.north@acfc.com.vn\tLead North\tTA Lead\tNorth\t\t*\nduyen.vu@acfc.com.vn\tVu Thi Duyen\tTA\tBắc\tlead.north@acfc.com.vn\tGAP, ODS, OFFICE, STORE");
  await page.waitForTimeout(400); await snap("admin-bulk-preview"); ok((await page.locator("#bkGo").innerText()).includes("Tạo 2"), "bulk: preview ready");
  await page.click("#bkGo"); await page.waitForSelector('a[download="ta-accounts.csv"]'); ok((await page.locator("#modalBody").innerText()).includes("Đã tạo 2"), "bulk: 2 accounts created");
  await page.click("#modalBody [data-close]"); await page.waitForSelector("#uBulk");
  ok((await text()).includes("duyen.vu@acfc.com.vn") && (await text()).includes("Lead North"), "bulk: accounts listed with lead");
  await tab("admin:resp"); await page.waitForSelector("#rAdd"); ok((await text()).includes("Vu Thi Duyen"), "bulk: coverage rows added");
  await tab("admin:users"); await page.waitForSelector("#uStores");
  await page.click("#uStores"); await page.click('[name="pinMode"][value="shared"]'); await page.fill("#sharedPin", "246810"); await page.click("#bsGo"); await page.waitForSelector('a[download="store-pins.csv"]');
  ok((await page.locator("#modalBody").innerText()).includes("Đã tạo 4 tài khoản"), "bulk store accounts"); await page.click("#modalBody [data-close]");
  await logout();
  // new TA: forced change on first login
  await page.click('[data-group="mail"]'); await page.fill("#fAcc", "new.ta@acfc.com.vn"); await page.fill("#fPw", tmp); await page.click("#loginBtn");
  await page.waitForSelector("#pwNew"); await snap("force-change");
  await page.fill("#pwNew", "newpassword1"); await page.fill("#pwNew2", "newpassword1"); await page.click("#pwOk"); await page.waitForSelector("body.has-nav #view > *");
  ok((await text()).includes("Ca cần xếp"), "new TA lands on shifts after change"); await logout();
  await loginHR("new.ta@acfc.com.vn", "newpassword1"); ok(true, "new password works"); await logout();

  // shared default PIN works for a bulk-created store, then forces a change
  await page.reload(); await page.waitForSelector(".login");
  await page.click('[data-group="store"]'); await page.selectOption("#fBrand", "ODS"); await page.selectOption("#fCity", "Hồ Chí Minh"); await page.selectOption("#fStore", "OWNDAYS PARC MALL HCM");
  await page.fill("#fPin", "246810"); await page.click("#loginBtn"); await page.waitForSelector("#pwNew"); ok(true, "shared default PIN logs in + forced change");
  await page.click("#pwOut"); await page.waitForSelector(".login");
  // a Marketing person signs in with e-mail, sets a password, sees only the group's brands; a store account is sent to the store screen
  await page.reload(); await page.waitForSelector(".login");
  await page.click('[data-group="mail"]'); await page.fill("#fAcc", "mkt.three@acfc.com.vn"); await page.fill("#fPw", mkPw); await page.click("#loginBtn"); await page.waitForSelector("#pwNew");
  ok(/8 ký tự/.test(await page.locator("#modalBody").innerText()), "Marketing person sets a password, not a PIN");
  await page.fill("#pwNew", "marketing333"); await page.fill("#pwNew2", "marketing333"); await page.click("#pwOk"); await page.waitForSelector("#storeList");
  const mk3 = await page.locator("#storeList").innerText(); ok(mk3.includes("NIKE") && !mk3.includes("OWNDAYS"), "group 3 person sees only NIKE"); await logout();
  await page.click('[data-group="mail"]'); await page.fill("#fAcc", "st-0001"); await page.fill("#fPw", "111111"); await page.click("#loginBtn"); await page.waitForSelector("#loginErr:not([hidden])");
  ok((await page.locator("#loginErr").innerText()).includes("tài khoản cửa hàng"), "store account refused at the e-mail sign-in"); await page.reload(); await page.waitForSelector(".login");
  // ---------- store PIN forced change
  await loginStore("NIKE SAIGON CENTER HCM", "222222"); await page.waitForSelector("#pwNew");
  await page.fill("#pwNew", "12345"); await page.fill("#pwNew2", "12345"); await page.click("#pwOk"); ok((await page.locator("#pwErr").innerText()).includes("6 chữ số"), "PIN must be 6 digits");
  await page.fill("#pwNew", "654321"); await page.fill("#pwNew2", "654321"); await page.click("#pwOk"); await page.waitForSelector("#cal"); ok(true, "store PIN changed");
  // stay signed in: ticked by default; not ticked = gone when the browser closes (a new page has no session storage)
  await page.reload(); await page.waitForSelector("body.has-nav"); ok(await page.evaluate(() => !!localStorage.getItem("ptr.session3") && !sessionStorage.getItem("ptr.session3") && JSON.parse(localStorage.getItem("ptr.session3")).exp > Date.now() + 300 * 864e5), "ticked: still signed in after a reload, renewed for a year");
  const p2 = await ctx.newPage(); await p2.goto(BASE); await p2.waitForSelector("body.has-nav"); ok(true, "ticked: a new window is signed in"); await p2.close();
  await logout(); await page.click('[data-group="store"]'); ok(await page.locator("#fKeep").isChecked(), "box is ticked by default"); await page.uncheck("#fKeep"); await page.click("#backGroup");
  await page.click('[data-group="store"]'); await page.selectOption("#fBrand", "NIK"); await page.selectOption("#fCity", "Hồ Chí Minh"); await page.selectOption("#fStore", "NIKE SAIGON CENTER HCM"); await page.fill("#fPin", "654321"); await page.uncheck("#fKeep"); await page.click("#loginBtn"); await page.waitForSelector("#cal");
  await page.reload(); await page.waitForSelector("#cal"); ok(await page.evaluate(() => !localStorage.getItem("ptr.session3") && !!sessionStorage.getItem("ptr.session3")), "not ticked: a reload keeps it, nothing is left in the browser");
  const p3 = await ctx.newPage(); await p3.goto(BASE); await p3.waitForSelector(".login"); ok(true, "not ticked: a new window asks to sign in"); await p3.click('[data-group="store"]'); ok(!(await p3.locator("#fKeep").isChecked()), "the choice is remembered"); await p3.close();
  await page.evaluate(() => { window.PTR_STORE.keep = true; });
  // wrong PIN
  await logout(); await page.click('[data-group="store"]'); await page.selectOption("#fBrand", "NIK"); await page.selectOption("#fCity", "Hồ Chí Minh");
  await page.fill("#fPin", "222222"); await page.click("#loginBtn"); await page.waitForTimeout(500); ok((await page.locator("#loginErr").innerText()).includes("Sai"), "old PIN refused");

  // ---------- 15-day cap, forgot PIN → Admin
  console.log("• caps + forgot");
  await page.goto(BASE); await page.waitForSelector(".login");
  await loginStore("OWNDAYS SAIGON CENTER HCM", "111111"); await page.waitForSelector("#cal");
  await page.click('[data-shift="09:00-17:00"]');
  await page.click('#cal [data-quick="all"]'); if (!/15\/15/.test(await page.locator("#cal .calcount").innerText())) { await page.click('#cal [data-nav="1"]'); await page.click('#cal [data-quick="all"]'); }   // near a month's end one month is enough
  await page.waitForTimeout(200);
  ok((await page.locator("#cal .calcount").innerText()).includes("15/15") && await page.locator("#capNotice").isVisible(), "calendar stops at 15 days with a warning");
  ok((await toastText()).trim() === "Cửa hàng chỉ được chọn tối đa 15 ngày cho mỗi yêu cầu.", "toast: exact 15-day message");
  ok((await page.locator("#capNotice").innerText()).trim() === "⚠\nCửa hàng chỉ được chọn tối đa 15 ngày cho mỗi yêu cầu." || /^⚠?\s*Cửa hàng chỉ được chọn tối đa 15 ngày cho mỗi yêu cầu\.$/.test((await page.locator("#capNotice").innerText()).trim()), "warning has only the one sentence, no suggestion");
  ok((await page.locator("#cal .day.is-capped[disabled]").count()) > 0 && await page.locator('#cal [data-quick="all"]').isDisabled(), "other days and quick-add are disabled at 15");
  await snap("cap-15");
  await logout();
  await page.click('[data-group="store"]'); await page.selectOption("#fBrand", "ODS"); await page.selectOption("#fCity", "Hồ Chí Minh"); await page.selectOption("#fStore", "OWNDAYS SAIGON CENTER HCM");
  await page.click("#forgotBtn"); await page.fill("#fgNote", "Quản lý mới nhận ca, gọi 0901000000"); await page.click("#fgGo");
  await page.waitForSelector("#fgMsg.notice--ok"); ok(/Đã gửi yêu cầu tới Admin/.test(await page.locator("#fgMsg").innerText()), "forgot PIN sent to Admin"); await snap("forgot");
  await page.click("#modalBody [data-close]");
  await page.click("#backGroup"); await loginHR("admin", "admin12345");
  await tab("inbox"); await page.waitForSelector('[data-go="admin:users"]');
  ok(/xin đặt lại/.test(await page.locator('[data-go="admin:users"]').innerText()), "admin to-do shows reset request");
  await page.click('[data-go="admin:users"]'); await page.waitForSelector("#rsBox .personrow"); await snap("admin-resets");
  ok((await page.locator("#rsBox").innerText()).includes("Quản lý mới nhận ca"), "admin sees the request with its note");
  await page.click("#rsBox [data-rsno]"); await page.waitForTimeout(500); ok(await page.locator("#rsBox").isHidden(), "dismissed request leaves the list");
  await logout();

  // ---------- Admin sends a request for any store (0029)
  console.log("• Admin request");
  await loginHR("admin", "admin12345"); await tab("new"); await page.waitForSelector("#storeList");
  await page.selectOption("#storeBrand", "MNG"); await page.click('[data-store="MANGO GOLD COAST KHO"]'); await page.click('[data-shift="09:00-17:00"]'); await tapDay(D(9)); await page.click('[data-reason="Thiếu nhân sự (nghỉ phép, nghỉ việc)"]'); await snap("admin-new");
  await page.click("[data-submit2]"); await page.waitForSelector("#confirmSubmit"); ok((await page.locator("#modalBody").innerText()).includes("MANGO GOLD COAST KHO"), "confirm shows the chosen store"); await page.click("#confirmSubmit"); await page.waitForSelector(".success");
  const codeA = (await page.locator(".success__code").innerText()).trim(); await page.click("#toList"); await page.waitForSelector(".req");
  const aTxt = await page.locator(".req", { hasText: codeA }).innerText(); ok(aTxt.includes("MANGO GOLD COAST KHO") && aTxt.includes("Admin tạo hộ") && /Chờ HRBP duyệt/.test(aTxt), "Admin's request waits for HRBP, marked Admin tạo hộ", aTxt); await logout();

  // ---------- TA assignment both ways (0013)
  console.log("• TA theo ca / theo người");
  await loginHR("hrbp.trang", "hrbp12345"); await page.waitForSelector(".req");
  await page.click('.req:has-text("AUDIT POOL") [data-approve]'); await page.click("#apOk"); await page.waitForTimeout(700);
  await tab("backdate"); await page.waitForSelector("#bdCal");
  await page.selectOption("#bdStore", "NIKE SAIGON CENTER HCM"); await page.selectOption("#bdS", "14:00"); await page.selectOption("#bdE", "22:00");
  await calDay("#bdCal", D(-1)); await calDay("#bdCal", D(2));   // not today: the shift may already have started
  await page.click('#bdReasons [data-reason="Thiếu nhân sự (nghỉ phép, nghỉ việc)"]'); await page.fill("#bdRef", "Email NIKE SGC"); await page.click("#bdGo"); await page.waitForTimeout(700);
  await logout();
  await loginHR("loan.mai", "ta123456"); await page.waitForSelector("[data-slot]:not([hidden])");
  await page.locator(".req:has-text('AUDIT POOL') [data-slot]:not([hidden])").first().click();
  await page.locator(".req:has-text('OWNDAYS SAIGON CENTER') [data-past]").first().click();      // its only open day is past: folded until tapped
  await page.locator(".req:has-text('OWNDAYS SAIGON CENTER') [data-slot]:not([hidden])").first().click();
  await page.waitForSelector("#selBar"); ok(/2<\/b> ca đã chọn · 2 cửa hàng/.test(await page.locator("#selBar").innerHTML()), "selection bar: 2 slots across 2 requests"); await snap("ta-select-slots");
  await page.click("#selGo"); await page.waitForSelector("#ppList [data-pp]");
  await page.fill("#ppQ", "BINH"); await page.click('#ppList [data-pp="800101"]'); await page.waitForSelector("#raSave");
  ok((await page.locator("#raSave").innerText()).includes("Lưu 2 ca"), "review: both slots fit"); await snap("ta-review");
  await page.click("#raSave"); await page.waitForSelector("#modalBody .notice--ok");
  ok(/Đã xếp <b>2<\/b> ca/.test(await page.locator("#modalBody").innerHTML()), "2 slots saved in one go"); await page.click("#modalBody [data-close]");
  ok((await page.locator("#selBar").count()) === 0, "selection cleared after save");
  await page.click('[data-mode="person"]'); await page.waitForSelector("#pmList [data-pp]");
  await page.fill("#pmQ", "CHAU"); await page.click('#pmList [data-pp="800102"]'); await page.waitForSelector("#pmChange");
  const fitN = await page.locator("[data-pick-slot]:not([disabled])").count(); ok(fitN >= 1, "person mode lists fitting slots: " + fitN);
  await page.locator("[data-pick-slot]:not([disabled])").first().check(); await page.waitForSelector("#pmSave"); await snap("ta-person-mode");
  await page.click("#pmSave"); await page.waitForSelector(".card .notice--ok"); ok(/Đã xếp <b>1<\/b> ca/.test(await page.locator("#view").innerHTML()), "person mode saved 1 slot");
  ok((await page.locator("#view .hourscell").count()) >= 1, "person mode shows monthly hours");
  await logout();

  const real = errors.filter(e => !/favicon|fonts.g/.test(e));
  ok(real.length === 0, "no console errors: " + real.join(" | "));
  console.log(`\n${device}: ${pass} passed, ${fail} failed`);
  await browser.close(); process.exit(fail ? 1 : 0);
})().catch(async e => { console.error(e); process.exit(1); });
