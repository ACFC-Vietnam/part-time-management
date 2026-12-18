// Screenshots for the Part-time Request 2.0 User Guide, from the local stand-in seeded by test/guide/guide-seed.js.
// Each shot also records the boxes of key elements (CSS px of the viewport) so the deck can place numbered callouts.
const { chromium } = require("/opt/npm-tools/node_modules/playwright");
const fs = require("fs");
const OUT = process.env.SHOTS || (__dirname + "/shots"); fs.mkdirSync(OUT, { recursive: true });
const BASE = "http://localhost:8787/";
const PHONE = { width: 390, height: 844 }, DESK = { width: 1280, height: 760 };
const marks = fs.existsSync(OUT + "/marks.json") ? JSON.parse(fs.readFileSync(OUT + "/marks.json")) : {};
const only = process.argv.slice(2);
const pad = n => String(n).padStart(2, "0");
const vnToday = () => { const d = new Date(Date.now() + 7 * 3600e3); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); };
const D = n => { const d = vnToday(); d.setUTCDate(d.getUTCDate() + n); return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()); };

async function session(view, fn) {
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ viewport: view, deviceScaleFactor: 2, locale: "vi-VN" });
  const page = await ctx.newPage(); const errs = [];
  page.on("pageerror", e => errs.push(e.message));
  await page.addStyleTag({ content: "" }).catch(() => {});
  const hideToast = () => page.evaluate(() => { const t = document.getElementById("toast"); if (t) t.hidden = true; });
  async function shot(name, sels = [], opts = {}) {
    if (only.length && !only.some(o => name.startsWith(o))) return;
    await page.waitForTimeout(opts.wait || 350); await hideToast();
    if (opts.scrollTo) { await page.locator(opts.scrollTo).first().scrollIntoViewIfNeeded(); await page.evaluate(y => window.scrollBy(0, y), opts.offset || -12); await page.waitForTimeout(150); }
    const boxes = [];
    for (const s of sels) {
      const sel = typeof s === "string" ? s : s.sel; const el = page.locator(sel).first();
      if (!(await el.count())) { console.log("  ! no element", name, sel); boxes.push(null); continue; }
      const b = await el.boundingBox(); boxes.push(b ? { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) } : null);
    }
    await page.screenshot({ path: `${OUT}/${name}.png` });
    marks[name] = { view: { w: page.viewportSize().width, h: page.viewportSize().height }, boxes };
    console.log("  ✓", name);
  }
  try { await page.goto(BASE); await page.waitForSelector(".login"); await fn(page, shot); }
  finally { if (errs.length) console.log("  page errors:", errs.join(" | ")); await browser.close(); }
}
const logout = async page => { await page.evaluate(() => { localStorage.clear(); }); await page.goto(BASE); await page.waitForSelector(".login"); };
async function loginHR(page, acc, pw = "Demo12345") { await page.click('[data-group="ta"]'); await page.fill("#fAcc", acc); await page.fill("#fPw", pw); await page.click("#loginBtn"); }

(async () => {
  require("child_process").execSync("node guide-seed.js", { cwd: __dirname, stdio: "inherit" });
  // ======================= STORE (phone)
  await session(PHONE, async (page, shot) => {
    await shot("s01-groups", ['[data-group="store"]']);
    await page.click('[data-group="store"]');
    await page.selectOption("#fBrand", "ODS"); await page.selectOption("#fCity", "Hồ Chí Minh"); await page.selectOption("#fStore", "OWNDAYS SAIGON CENTER HCM"); await page.fill("#fPin", "111111");
    await shot("s02-login", ["#fBrand", "#fCity", "#fStore", "#fPin", "#loginBtn", "#forgotBtn"]);
    await page.click("#loginBtn"); await page.waitForSelector("#cal");
    await page.click('[data-shift="14:00-22:00"]');
    await shot("s03-shift", ['[data-shift="14:00-22:00"]', "#tStart"], { scrollTo: "#quickShifts", offset: -120 });
    await page.click(`[data-day="${D(1)}"]`); await page.click('[data-role="focus"] [data-step="1"]');
    await page.click(`[data-day="${D(5)}"]`); await page.click(`[data-day="${D(6)}"]`);
    await shot("s04-days", [`[data-day="${D(1)}"]`, '[data-role="focus"]', "#cal .calcount"], { scrollTo: "#cal", offset: -40 });
    // 15-day cap: next month, "+ Cả tháng" fills up to 15, the rest greys out
    await page.click('#cal [data-nav="1"]'); await page.click('#cal [data-quick="all"]'); await page.waitForTimeout(4200);
    await page.evaluate(() => { const r = document.querySelector("#cal .cal__nav").getBoundingClientRect(); window.scrollBy(0, r.top - 66); });
    await shot("s04b-cap", ["#cal .calcount", "#capNotice", "#cal .day.is-capped", '#cal [data-quick="all"]'], {});
    await page.click('#cal [data-quick="clear"]'); await page.click('#cal [data-nav="-1"]');
    await page.fill("#urgReason", "Nhân viên nghỉ ốm đột xuất");
    await page.click('[data-reason="Bổ sung nhân sự"]');
    await shot("s05-urgent-reason", ["#urgReason", '[data-reason="Bổ sung nhân sự"]', "[data-submit2]"], { scrollTo: "#urgReason", offset: -120 });
    await page.click("[data-submit2]"); await page.waitForSelector("#confirmSubmit");
    await shot("s06-confirm", ["#confirmSubmit"]);
    await page.click("#confirmSubmit"); await page.waitForSelector(".success");
    await shot("s07-success", [".success__code"]);
    await page.click("#toList"); await page.waitForSelector(".req"); await page.click("#toggleAll"); await page.waitForTimeout(300);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot("s08-list", ['[data-tab="list"]', ".req .badge", "#toggleAll"]);
    await page.evaluate(() => { const el = [...document.querySelectorAll(".req")].find(x => /Đang tìm/.test(x.innerText)); el && el.scrollIntoView({ block: "start" }); window.scrollBy(0, -80); });
    await shot("s09-list-approved", [".req .badge--open", ".progress"]);
    await page.locator(".req", { hasText: "Đang tìm" }).first().locator("[data-detail]").click(); await page.waitForSelector(".timeline");
    await shot("s10-detail", [".daytable", ".timeline"]);
    await page.click("#modalBody [data-close]");
    await page.locator(".req", { hasText: "Đang tìm" }).first().locator("[data-edit]").click(); await page.waitForSelector("#rdSave");
    await page.locator('#modalBody [data-step="-1"]:not([disabled])').first().click(); await page.fill("#rdReason", "Nhân viên FT đi làm lại");
    await shot("s11-reduce", ["#modalBody .daytable", "#rdReason", "#rdSave"]);
    await page.click("#modalBody [data-close]");
    await page.click('[data-tab="inbox"]'); await page.waitForSelector(".inbox__item");
    await shot("s12-inbox", ['[data-tab="inbox"]', ".inbox__item"]);
  });

  // ======================= MARKETING + AUDIT (desktop)
  await session(DESK, async (page, shot) => {
    await shot("m01-groups", ['[data-group="store"]', '[data-group="audit"]', '[data-group="dept"]', '[data-group="ta"]', '[data-group="project"]']);
    await page.click('[data-group="dept"]'); await page.selectOption("#fDept", "Marketing – Nhóm 1"); await page.fill("#fPin", "222222");
    await shot("m02-mkt-login", ["#fDept", "#fPin"]);
    await page.click("#loginBtn"); await page.waitForSelector("#storeList");
    await page.selectOption("#storeBrand", "GAP"); await page.click('[data-store="GAP VCC DONG KHOI HCM"]');
    await shot("m03-mkt-store", ["#storeBrand", '[data-store="GAP VCC DONG KHOI HCM"]'], { scrollTo: "#storeList", offset: -160 });
    await page.click('[data-shift="09:00-17:00"]'); await page.click(`[data-day="${D(12)}"]`); await page.click('[data-reason="Sự kiện / Activation / Booth"]');
    await page.fill("#note", "Booth GAP – Holiday pop-up").catch(() => {});
    await shot("m04-mkt-form", ['[data-shift="09:00-17:00"]', `[data-day="${D(12)}"]`, '[data-reason="Sự kiện / Activation / Booth"]'], { scrollTo: "#cal", offset: -200 });
    await logout(page);
    await page.click('[data-group="audit"]'); await page.fill("#fAcc", "demo.audit@acfc.com.vn"); await page.fill("#fPw", "Demo12345"); await page.click("#loginBtn"); await page.waitForSelector("#storeList");
    for (const s of ["MANGO CRESCENT MALL HCM", "TOMMY VCC DONG KHOI HCM", "GAP VCC DONG KHOI HCM"]) await page.click(`[data-store="${s}"]`);
    await shot("m05-audit-pool", ["#storeList", ".pick"], { scrollTo: "#storeList", offset: -220 });
    await page.click('[data-store="GAP VCC BA TRIEU HAN"]');
    await shot("m06-audit-region", [".notice--warn, .notice--err"], { scrollTo: "#storeList", offset: -260 });
    await page.click('[data-unpick="GAP VCC BA TRIEU HAN"]');
    await page.click('[data-tab="list"]'); await page.waitForSelector(".req");
    await shot("m07-audit-list", [".req__store", ".hint"]);
  });

  // ======================= HRBP (desktop)
  await session(DESK, async (page, shot) => {
    await loginHR(page, "demo.hrbp@acfc.com.vn"); await page.waitForSelector(".req");
    await shot("h01-queue", ['[data-tatab="approve"]', ".req .urgtag", ".req .ftchip", ".req [data-approve]", ".req .userow"]);
    await page.locator(".req", { hasText: "NIKE AEM TAN PHU" }).locator(".ftchip").click(); await page.waitForSelector(".ftlist__item");
    await shot("h02-ft-list", [".ftlist__item.is-late", ".ftlist__meta"]);
    await page.click("#modalBody [data-close]");
    await page.locator(".req", { hasText: "TOMMY VCC DONG KHOI" }).locator("[data-approve]").click(); await page.fill("#apNote", "Duyệt – TA ưu tiên ngày gấp");
    await shot("h03-approve", ["#apNote", "#apOk"]);
    await page.click("#apOk"); await page.waitForTimeout(700);
    await page.locator(".req", { hasText: "LEVIS LOTTE MALL" }).locator("[data-reject]").click(); await page.fill("#rpText", "Đã có SA luân chuyển từ LEVIS LOTTE CENTER hỗ trợ.");
    await shot("h04-reject", ["#rpText", "#rpOk"]);
    await page.click("#modalBody [data-close]");
    await page.click('[data-tatab="requests"]'); await page.waitForSelector(".req");
    await shot("h05-all", ["#hrQ", "#hrType", "#hrStatus", ".req [data-edit]"]);
    await page.click('[data-tatab="backdate"]'); await page.waitForSelector("#bdCal");
    await page.selectOption("#bdStore", "MANGO CRESCENT MALL HCM"); await page.selectOption("#bdS", "09:00"); await page.selectOption("#bdE", "17:00");
    await page.click(`#bdCal [data-day="${D(-1)}"]`); await page.click(`#bdCal [data-day="${D(0)}"]`);
    await page.click('#bdReasons [data-reason="Bổ sung nhân sự"]'); await page.fill("#bdRef", "Email 16/12 – MANGO CSM xin bổ sung ca");
    await shot("h06-backdate", ["#bdStore", `#bdCal [data-day="${D(-1)}"]`, "#bdReasons", "#bdRef", "#bdGo"], { scrollTo: "#bdCal", offset: 120 });
    await page.click('[data-tatab="dash"]'); await page.waitForSelector(".kpi--ft");
    await page.selectOption("#dPreset", "last30").catch(() => {});
    await shot("h07-dash", ["#dPreset", ".kpi--main", ".kpi--ft"]);
    await page.click('[data-tatab="inbox"]'); await page.waitForSelector(".inbox__item");
    await shot("h08-inbox", [".inbox__item"]);
    // approve two more so the TA has open slots in several stores
    for (const st of ["NIKE AEM TAN PHU", "AUDIT POOL"]) {
      await page.click('[data-tatab="approve"]'); await page.waitForSelector(".req");
      await page.locator(".req", { hasText: st }).locator("[data-approve]").click(); await page.click("#apOk"); await page.waitForTimeout(800);
    }
  });

  // ======================= MANAGER (desktop)
  await session(DESK, async (page, shot) => {
    await loginHR(page, "demo.manager@acfc.com.vn"); await page.waitForSelector(".tabs");
    await page.waitForSelector(".req");
    await shot("g01-tabs", [".tabs", ".req [data-approve]", ".req .userow"]);
    await page.click('[data-tatab="shifts"]'); await page.waitForSelector("[data-ta-open]");
    await shot("g02-shifts", [".page-sub", "[data-ta-open]"]);
    await page.click('[data-tatab="dash"]'); await page.waitForSelector(".kpi--ft");
    await page.evaluate(() => { const s = [...document.querySelectorAll(".dcard")][1]; s && s.scrollIntoView({ block: "start" }); window.scrollBy(0, -10); });
    await shot("g03-dash-brand", [".dtable"]);
  });

  // ======================= TA LEAD & TA (desktop): Theo ca / Theo người
  await session(DESK, async (page, shot) => {
    await loginHR(page, "demo.ta.south@acfc.com.vn"); await page.waitForSelector("[data-slot]");
    await shot("t01-shifts", ['[data-mode="shift"]', '[data-mode="person"]', ".req [data-slot]", ".req .ftchip", "[data-ta-open]"]);
    const nike = page.locator(".req", { hasText: "NIKE AEM TAN PHU" }).locator("[data-slot]");
    await nike.nth(0).click(); await nike.nth(2).click();
    for (const st of ["AUDIT POOL", "OWNDAYS SAIGON CENTER"]) await page.locator(".req", { hasText: st }).locator("[data-slot]").first().click();
    await page.evaluate(() => { const el = document.querySelector(".req [data-slot].is-sel"); el && el.closest(".req").scrollIntoView({ block: "start" }); window.scrollBy(0, -20); });
    await shot("t08-selected", [".req [data-slot].is-sel", "#selBar", "#selGo"]);
    await page.click("#selGo"); await page.waitForSelector("#ppList [data-pp]"); await page.fill("#ppQ", "Mai Anh"); await page.waitForTimeout(200);
    await shot("t09-pick", ["#ppQ", "#ppList [data-pp] .tag"]);
    await page.click('#ppList [data-pp="800120"]'); await page.waitForSelector("#raSave");
    await shot("t10-review", [".hourscell", ".slotrow.is-on", ".slotrow.is-no", "#raSave"]);
    await page.click("#raSave"); await page.waitForSelector("#modalBody .notice--ok");
    await page.evaluate(() => document.querySelectorAll(".modal, .modal *").forEach(e => { if (e.scrollTop) e.scrollTop = 0; }));
    await shot("t11-saved", ["#modalBody .notice--ok", ".hourscell"]);
    await page.click("#modalBody [data-close]");
    await page.click('[data-mode="person"]'); await page.waitForSelector("#pmList [data-pp]");
    await page.fill("#pmQ", "Đức"); await page.click('#pmList [data-pp="800124"]'); await page.waitForSelector("#pmChange");
    const boxes = page.locator("[data-pick-slot]:not([disabled])"); const n = await boxes.count();
    for (let k = 0; k < 2; k++) { const free = page.locator("[data-pick-slot]:not([disabled]):not(:checked)"); if (!(await free.count())) break; await free.first().click({ force: true }); await page.waitForTimeout(400); }
    await page.waitForSelector("#pmSave");
    await page.evaluate(() => { const el = document.querySelector(".hourscell"); el && el.scrollIntoView({ block: "start" }); window.scrollBy(0, -200); });
    await shot("t12-person", ["#pmChange", ".hourscell", "[data-pick-slot]:checked", "#pmSave"]);
    await page.click('[data-mode="shift"]'); await page.waitForSelector("[data-scope]");
    await page.click('[data-scope="all"]'); await page.waitForTimeout(300);
    await page.evaluate(() => { const el = document.querySelector(".req.is-ro"); el && el.scrollIntoView({ block: "center" }); });
    await shot("t05-team-readonly", ['[data-scope="all"]', ".req.is-ro"]);
    await logout(page);
    await loginHR(page, "demo.lead.south@acfc.com.vn"); await page.waitForSelector("[data-ta-open]");
    await shot("t06-lead", [".page-sub", "[data-ta-open]"]);
  });

  // ======================= SALE PROJECT: HR sets up, Project Team requests (desktop)
  await session(DESK, async (page, shot) => {
    await loginHR(page, "demo.hrbp@acfc.com.vn"); await page.waitForSelector(".tabs");
    await page.click('[data-tatab="sp"]'); await page.waitForSelector("#spTable");
    await shot("h09-sp", ['[data-tatab="sp"]', '[data-spedit=""]', "#spTable tbody tr", "#spPos"]);
    await page.click('#spTable [data-spedit]:not([data-spedit=""])');
    await page.waitForSelector("#spC");
    await shot("h10-sp-edit", ["#spN", "#spC", "#spL", "#spOn"]);
    await logout(page);
    await page.click('[data-group="project"]'); await page.fill("#fAcc", "demo.project@acfc.com.vn"); await page.fill("#fPw", "Demo12345");
    await shot("p01-login", ["#fAcc", "#fPw", "#loginBtn"]);
    await page.click("#loginBtn"); await page.waitForSelector("#spCards");
    await page.click('#posChips [data-pos="Project Team"]'); await page.click('[data-shift="09:00-17:00"]');
    await shot("p02-project", ["#spCards [data-event]", "#posChips", '[data-shift="09:00-17:00"]'], { scrollTo: ".page-title", offset: -90 });
    for (const n of [6, 7]) { for (let i = 0; i < 3 && !(await page.locator(`#cal [data-day="${D(n)}"]`).count()); i++) await page.click('#cal [data-nav="1"]'); await page.click(`#cal [data-day="${D(n)}"]`); }
    await page.click('[data-reason="Sale Project (sự kiện bán hàng)"]'); await page.fill("#note", "Hỗ trợ setup quầy & điều phối khách").catch(() => {});
    await shot("p03-days", ["#cal", "#summary"], { scrollTo: "#cal", offset: -140 });
    await page.click("[data-submit2]"); await page.waitForSelector("#confirmSubmit"); await page.click("#confirmSubmit"); await page.waitForSelector(".success");
    await page.click("#toList"); await page.waitForSelector(".req");
    await shot("p04-list", [".req .req__store", ".req .req__code"]);
  });

  fs.writeFileSync(OUT + "/marks.json", JSON.stringify(marks, null, 1));
  // put the local test DB's store reasons back to the repo seed (e2e tests use those labels)
  require("child_process").execSync(`psql -h /tmp -p 5499 -U postgres -d ptr -qc "update public.reasons set active = (label not in ('Bổ sung nhân sự','Nhập hàng & Kiểm kê','Trưng bày hàng hóa','Khai trương/ Đóng Cửa hàng','Hỗ trợ vận hành khác')) where scope = 'store'"`);
  console.log("done", Object.keys(marks).length, "shots");
})().catch(e => { console.error(e); process.exit(1); });
