// Walkthrough: headcount page + new dashboard figures. node e2e-hc.js desktop|phone [plan.xlsx actual.xlsx]  (own files are optional; made-up ones are built here)
const { chromium } = require("playwright"), { Client } = require("pg"), fs = require("fs"), X = require("xlsx");
const phone = process.argv[2] === "phone", dev = phone ? "phone" : "desktop", REAL = process.argv.slice(3);
let pass = 0, fail = 0, shot = 0; const ok = (c, n, x) => { if (c) pass++; else { fail++; console.log("  ✗", n, String(x === undefined ? "" : typeof x === "string" ? x : JSON.stringify(x)).slice(0, 400)); } };
const S = "OWNDAYS SAIGON CENTER HCM";
function files() {
  if (REAL.length) return REAL;
  const save = (rows, name) => { const wb = X.utils.book_new(); X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(rows), "Store"); const f = `${__dirname}/shots/${name}`; X.writeFile(wb, f); return f; };
  const h = ["Brand Code", "Store code", "Store name", "Store Status", "Expected Opening/\nClosure Date", "Approved Headcount Plan 2026", "HEADCOUNT PLAN 2027", "", "Total Headcount Plan 2027\nBrand's Proposal"];
  return [save([["WORKFORCE PLANNING 2027"], h, ["", "", "", "", "", "", "SA - Sales Associate", "CS - Cashier", ""], [" ", " ", "TOTAL ALL BRAND", "", "", 13, 12, 2, 14],
    ["ODS", "A", S, "Active", "", 8, 7, 1, 8], ["ODS", "B", "OWNDAYS SGN CENTER 2 HCM", "Active", "", 5, 3, 1, 4], ["ODS", "C", "OWNDAYS FUTURE HCM", "New Store", "", "", 2, "\u00a0", 2]], "hc-plan.xlsx"),
  save([["Au Chau"], [], ["STT", "MSNV", "Tên", "Bộ Phận", "Chức vụ"], ...Array.from({ length: 9 }, (_, i) => [i, "9" + i, "TEST PERSON", S, "Sales Associate"]), [10, "99", "TEST PERSON", S + " - CS", "Cashier"]], "hc-actual.xlsx")];
}
(async () => {
  fs.mkdirSync(__dirname + "/shots", { recursive: true });
  const db = new Client({ host: "/tmp", port: 5499, user: "postgres", database: "ptr" }); await db.connect(); const F = files();
  for (const t of ["hc_uploads", "hc_map", "hc_hired"]) await db.query(`delete from public.${t} where true`);
  // shifts in the past (filled, expired) and to come, for the dashboard
  const day = n => new Date(Date.now() + 7 * 36e5 + n * 864e5).toISOString().slice(0, 10), slot = (seq, m) => ({ seq, status: m ? "filled" : "open", msnv: m });
  await db.query("delete from public.tickets where legacy_code like 'HCT%'");
  for (const [i, d] of [-12, -9, -6, -3, 0, 2, 5].entries()) await db.query("select public.pt_import_rrt($1::jsonb)", [JSON.stringify({ tickets: [{ legacy_code: "HCT" + i, month: day(d).slice(0, 7).replace("-", ""), type: "store", store: S, start: "09:00", end: "17:00", days: [{ date: day(d), slots: [slot(1, "800101"), slot(2, i % 2 ? "800102" : ""), slot(3, "")] }] }] })]);
  const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] }), ctx = await b.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, locale: "vi-VN" });
  ctx.on("dialog", d => d.accept()); const errs = [];
  await ctx.route("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/**", r => r.fulfill({ path: __dirname + "/node_modules/xlsx/dist/xlsx.full.min.js", contentType: "text/javascript" }));
  await ctx.route("https://fonts.googleapis.com/**", r => r.fulfill({ body: "", contentType: "text/css" }));
  const p = await ctx.newPage(); p.on("pageerror", e => errs.push(e.message));
  let sent = ""; p.on("request", r => { if (r.method() === "POST") sent += r.postData() || ""; });
  const snap = n => p.screenshot({ path: `${__dirname}/shots/hc-${dev}-${++shot}-${n}.png`, fullPage: true }), txt = s => p.locator(s || "#view").innerText();
  await p.goto("http://localhost:8787/"); await p.click('[data-group="mail"]'); await p.fill("#fAcc", "hrbp.trang"); await p.fill("#fPw", "hrbp12345"); await p.click("#loginBtn"); await p.waitForSelector("body.has-nav:not(.is-typing) #view > *");
  const tab = async k => { const at = () => p.locator(`[data-tatab="${k}"]`).filter({ visible: true }); if (!(await at().count())) await p.locator('[data-navgroup="dash"]').filter({ visible: true }).click(); await at().first().click(); await p.waitForTimeout(500); };
  await tab("dash"); await p.waitForSelector("#kOverall");
  ok((await p.locator("#dPreset option").allInnerTexts()).join("|") === "Tháng này|Tháng trước|30 ngày qua|30 ngày tới|±15 ngày|Toàn bộ|Tùy chọn", "7 date ranges");
  ok(!(await p.locator("#dFrom").isDisabled()) && !(await p.locator("#dTo").isDisabled()), "dates always open");
  await p.selectOption("#dPreset", "pm15"); const [t0, t1] = [await p.inputValue("#dFrom"), await p.inputValue("#dTo")]; ok((new Date(t1) - new Date(t0)) / 864e5 === 30, "±15 days", [t0, t1]);
  const past = new Date(Date.now() - 20 * 864e5).toISOString().slice(0, 10); await p.fill("#dFrom", past); await p.waitForTimeout(200);
  ok(await p.inputValue("#dPreset") === "custom" && await p.inputValue("#dFrom") === past, "picking a date switches to Tùy chọn");
  await p.selectOption("#dPreset", "all"); const e = (await db.query("select count(*) filter (where s.status='filled')::int f, count(*) filter (where s.status='open' and s.work_date<private.today())::int e, count(*) filter (where s.status='open')::int o from public.slots s join public.tickets t on t.id=s.ticket_id")).rows[0];
  const pc = (a, c) => c ? (Math.round(a / c * 1000) / 10).toLocaleString("vi-VN") + "%" : "–";
  ok((await txt("#kOverall")).includes(pc(e.f, e.f + e.o)), "overall fulfilment", [e, await txt("#kOverall")]); ok((await txt("#kActive")).includes(pc(e.f, e.f + e.o - e.e)), "active fulfilment", [e, await txt("#kActive")]);
  ok(await p.locator(".bar__e").count() > 0 === e.e > 0 && e.e === 6, "expired shifts are grey bars", e); await snap("dash");
  await tab("headcount"); await p.waitForSelector("[data-hup]");
  await p.click('[data-hup="plan"]'); await p.setInputFiles("#huF", F[0]); await p.waitForSelector("#huBox .notice", { timeout: 60000 }); const pv = await txt("#huBox"); console.log("  plan:", pv.replace(/\s+/g, " ").slice(0, 420)); await snap("plan-preview");
  await p.click("#huGo"); await p.waitForSelector("#modal", { state: "hidden", timeout: 30000 }); await p.waitForTimeout(500);
  await p.click('[data-hup="actual"]'); await p.setInputFiles("#huF", F[1]); await p.waitForSelector("#huBox .notice", { timeout: 60000 }); console.log("  actual:", (await txt("#huBox")).replace(/\s+/g, " ").slice(0, 300), "|", await txt("#huP")); await snap("actual-preview");
  if (process.env.HC_DATE) { await p.fill("#huD", process.env.HC_DATE); }
  await p.click("#huGo"); await p.waitForSelector("#modal", { state: "hidden", timeout: 30000 }); await p.waitForTimeout(700); await snap("page");
  ok(await p.evaluate(() => { const t = document.querySelector(".hctable tfoot td"), c = getComputedStyle(t); if (c.position !== "sticky") return true;
    const card = t.closest(".tablecard"); card.style.maxHeight = "150px"; card.style.overflow = "auto"; const m = /rgba?\(([^)]+)\)/.exec(c.backgroundColor)[1].split(",").map(Number); return m.length < 4 || m[3] === 1; }), "total row covers the rows behind it");
  await snap("page-scrolled"); await p.evaluate(() => { const c = document.querySelector(".tablecard"); c.style.maxHeight = c.style.overflow = ""; });
  ok(!/TEST PERSON|"9[0-9]"/.test(sent), "no name or MSNV leaves the browser");
  if (!REAL.length) {
    ok(/Kế hoạch 2026/.test(pv) && /Kế hoạch 2027 \(theo vị trí\)/.test(pv) && /13 người/.test(pv) && /14 người/.test(pv), "one file fills both years", pv);
    const y = (await db.query("select extract(year from private.today())::int y")).rows[0].y; if (y !== 2026) await p.selectOption("#hcY", "2026"); await p.waitForTimeout(400);
    const row = () => p.locator("tr[data-hs]", { hasText: S }); ok(/Vượt 2/.test(await row().innerText()), "8 planned, 10 working: over by 2", await row().innerText());
    ok(await p.locator("[data-hm]").count() === 1 && /SGN CENTER 2/.test(await txt("[data-hm]")), "one name to match; the new store is not asked"); ok(/1 cửa hàng mới/.test(await txt()), "new store is mentioned");
    const other = (await db.query("select name from public.stores where name<>$1 order by id limit 1", [S])).rows[0].name; await p.fill("[data-hm] input", other); await p.click("[data-hok]"); await p.waitForTimeout(600);
    ok(await p.locator("[data-hm]").count() === 0 && await p.locator("tr[data-hs]", { hasText: other }).count() === 1, "matched");
    await p.selectOption("#hcS", "over"); ok(await p.locator("tr[data-hs]").count() === 1, "filter: over plan"); await row().click(); await p.waitForSelector("#modalBody .daytable"); ok(/Cashier/.test(await txt("#modalBody")), "by position"); await snap("store");
  } else console.log("  unmatched", await p.locator("[data-hm]").count());
  ok(!errs.length, "no page errors", errs); console.log(`${dev}: ${pass} passed, ${fail} failed`);
  if (!process.env.HC_KEEP) for (const t of ["hc_uploads", "hc_map", "hc_hired"]) await db.query(`delete from public.${t} where true`);
  await db.query("delete from public.tickets where legacy_code like 'HCT%'");
  await db.end(); await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
