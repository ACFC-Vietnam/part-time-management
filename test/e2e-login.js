// Temporary login set-up (0037): split pages, stores without PIN, timesheets behind the PIN, switching back. node e2e-login.js desktop|phone (after e2e-seed.js)
const { chromium } = require("playwright"), { Client } = require("pg"); const phone = process.argv[2] === "phone", dev = phone ? "phone" : "desktop", B = "http://localhost:8787/", S = "OWNDAYS SAIGON CENTER HCM", PIN = "111111";
let pass = 0, fail = 0; const ok = (c, n, x) => { if (c) pass++; else { fail++; console.log("  ✗", n, String(typeof x === "string" ? x : JSON.stringify(x)).slice(0, 400)); } };
(async () => {
  const db = new Client({ host: "/tmp", port: 5499, user: "postgres", database: "ptr" }); await db.connect(); const q = async (s, a) => (await db.query(s, a)).rows, set = (k, v) => db.query("update public.settings set value=$2::jsonb where key=$1", [k, String(v)]);
  const uid = (await q("select p.id from public.profiles p join public.stores s on s.id=p.store_id where s.name=$1", [S]))[0].id, pin0 = (await q("select pw from auth.users where id=$1", [uid]))[0].pw;
  const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] }), errs = [], snap = (p, n) => p.screenshot({ path: `${__dirname}/shots/login-${dev}-${n}.png` });
  const ctx = async () => { const c = await b.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 }, deviceScaleFactor: 2, locale: "vi-VN" }); await c.route("https://fonts.googleapis.com/**", r => r.fulfill({ body: "", contentType: "text/css" })); return c; };
  const page = async (u, c) => { const p = await (c || await ctx()).newPage(); p.on("pageerror", e => errs.push(e.message)); await p.goto(B + (u || "")); return p; };
  const pick = async p => { await p.selectOption("#fBrand", "ODS"); await p.selectOption("#fCity", "Hồ Chí Minh"); await p.selectOption("#fStore", S); };
  const tab = async (p, k) => { await p.locator(`[data-tab="${k}"]`).filter({ visible: true }).first().click(); await p.waitForTimeout(500); };
  // both off = as before
  let p = await page(); await p.waitForSelector(".login"); ok(await p.locator("[data-group]").count() === 2, "switches off: both choices as before");
  await set("split_login", true); await set("store_no_pin", true);
  p = await page(); await p.waitForSelector("#fStore"); const t = await p.locator(".login").innerText(); ok(!/email công ty|\/hr|PIN/i.test(t) && await p.locator("[data-group],#fPin,#backGroup,#forgotBtn,#fKeep").count() === 0, "main: store only, no PIN, no trace of the e-mail login", t); ok((await p.locator("#loginBtn").innerText()) === "Go to Request", "button text");
  await p.click("#loginBtn"); ok(await p.locator("#loginErr").isVisible(), "a store must be chosen"); await pick(p); await snap(p, "1-store"); await p.click("#loginBtn"); await p.waitForSelector("body.has-nav #view .page-title"); ok(/Tạo yêu cầu/.test(await p.locator("#view").innerText()), "lands on the request form"); await p.waitForTimeout(500); await snap(p, "2-request");
  await tab(p, "list"); ok(await p.locator("#view .page-title").count() === 1, "own requests open"); await tab(p, "att"); ok(await p.locator("#pgPin").isVisible(), "timesheets ask for the PIN"); await snap(p, "3-pin-gate");
  await p.click("#menuBtn"); ok(await p.locator("#pwBtn").isHidden(), "no PIN change without the PIN"); await p.keyboard.press("Escape"); await p.mouse.click(5, 400);
  // straight at the server, as someone with the browser tools would
  const srv = await p.evaluate(async () => { const c = window.PTR_SUPABASE_MOCK, r = async (f, a) => { const x = await c.rpc(f, a); return x.error ? x.error.message : x.data; }; return { per: await r("pt_att_periods", {}), sh: await r("pt_att_shifts", { month: "2026-12", half: 1 }), batch: await r("pt_att_batch", { batch: 1 }), permit: await r("pt_pin_permit", {}), pw: (await c.auth.updateUser({ password: "999999" })).error }; });
  ok(!/"msnv"|"batches":\[\{/.test(JSON.stringify(srv)) && typeof srv.permit === "string" && srv.pw, "server refuses timesheets, permit and a PIN change", srv); ok((await q("select pw from auth.users where id=$1", [uid]))[0].pw === pin0, "PIN untouched");
  await p.reload(); await p.waitForSelector("body.has-nav #view .page-title"); await tab(p, "att"); await p.fill("#pgPin", "000000"); await p.click("#pgGo"); await p.waitForTimeout(500); ok(await p.locator("#pgErr").isVisible(), "wrong PIN refused");
  await p.fill("#pgPin", PIN); await p.click("#pgGo"); await p.waitForTimeout(1200); ok(await p.locator("#pgPin").count() === 0 && /Bảng công/.test(await p.locator("#view").innerText()), "right PIN opens the timesheets"); await p.click("#menuBtn"); ok(await p.locator("#pwBtn").isVisible(), "with the PIN it can be changed again");
  // HR page
  const c = await ctx(); let h = await page("hr/", c); await h.waitForSelector("#fAcc"); ok(await h.locator("#fKeep").count() === 1, "HR keeps the checkbox"); ok(await h.locator("[data-group],#fStore,#backGroup").count() === 0, "/hr/: e-mail login only"); ok(await h.evaluate(() => [...document.images].every(i => i.naturalWidth > 0)), "pictures load on /hr/"); await snap(h, "4-hr");
  await h.fill("#fAcc", "hrbp.trang"); await h.fill("#fPw", "hrbp12345"); await h.click("#loginBtn"); await h.waitForSelector("body.has-nav #view > *"); ok(/\/hr\/$/.test(h.url()), "stays on /hr/", h.url());
  let h2 = await page("", c); await h2.waitForURL("**/hr/"); await h2.waitForSelector("body.has-nav #view > *"); ok(true, "signed-in HR on the store address goes to /hr/");
  await h2.click("#menuBtn"); await h2.click("#logoutBtn"); await h2.waitForSelector("#fAcc"); ok(/\/hr\/$/.test(h2.url()), "sign-out returns to the HR login");
  h2 = await page("hr/", p.context()); await h2.waitForURL(B); ok(true, "a store on /hr/ goes back to the store page");
  // Admin can still reset a PIN while the guard is on
  const adm = (await q("select id from public.profiles where role='admin' and active limit 1"))[0]; if (adm) { await db.query("begin"); await db.query("select set_config('request.jwt.claim.sub',$1,true)", [adm.id]); const r = await q("select public.pt_pin_permit($1) r", [uid]); await db.query("update auth.users set encrypted_password='x' where id=$1", [uid]); ok(r[0].r.ok, "Admin reset"); await db.query("rollback"); }
  // back to normal
  const open = await page(); await open.waitForSelector("#fStore"); await pick(open); await open.click("#loginBtn"); await open.waitForSelector("body.has-nav"); await set("split_login", false); await set("store_no_pin", false); await open.reload(); await open.waitForSelector(".login"); ok(await open.locator("[data-group]").count() === 2, "switched back: no-PIN session ended, old login returns");
  await open.click('[data-group="store"]'); await pick(open); await open.fill("#fPin", PIN); await open.click("#loginBtn"); await open.waitForSelector("body.has-nav"); ok(true, "the old PIN works again");
  ok(!errs.length, "no page errors", errs); console.log(`${dev}: ${pass} passed, ${fail} failed`); await db.end(); await b.close(); process.exit(fail ? 1 : 0);
})().catch(async e => { console.error(e); process.exit(1); });
