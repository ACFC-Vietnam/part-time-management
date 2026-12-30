// Walkthrough: Ca cần xếp with past days folded + full-time headcount line. node e2e-hcline.js desktop|phone (after e2e-seed.js)
const { chromium } = require("playwright"), { Client } = require("pg");
const phone = process.argv[2] === "phone", dev = phone ? "phone" : "desktop", S = "OWNDAYS SAIGON CENTER HCM";
let pass = 0, fail = 0; const ok = (c, n, x) => { if (c) pass++; else { fail++; console.log("  ✗", n, String(typeof x === "string" ? x : JSON.stringify(x)).slice(0, 400)); } };
(async () => {
  const db = new Client({ host: "/tmp", port: 5499, user: "postgres", database: "ptr" }); await db.connect(); const q = async (s, a) => (await db.query(s, a)).rows;
  const wipe = async () => { for (const t of ["hc_uploads", "hc_map", "hc_hired", "ft_open_requests", "ft_status", "ft_left"]) await db.query(`delete from public.${t} where true`); await db.query("delete from public.tickets where legacy_code like 'HCL%'"); };
  await wipe(); const day = n => new Date(Date.now() + 7 * 36e5 + n * 864e5).toISOString().slice(0, 10), slot = (seq, m) => ({ seq, status: m ? "filled" : "open", msnv: m }), id = (await q("select id from public.stores where name=$1", [S]))[0].id;
  const days = [-9, -8, -6, -5, -3, -1, 1, 2, 4, 6].map(n => ({ date: day(n), slots: [slot(1, n % 2 ? "800101" : ""), slot(2, "")] }));
  await db.query("select public.pt_import_rrt($1::jsonb)", [JSON.stringify({ tickets: [{ legacy_code: "HCL1", month: day(0).slice(0, 7).replace("-", ""), type: "store", store: S, start: "09:00", end: "17:00", days }] })]);
  const up = async (kind, year, asof, rows) => { const u = (await q("insert into public.hc_uploads (kind, year, as_of, file_name) values ($1,$2,$3,'test.xlsx') returning id", [kind, year, asof]))[0].id; for (const [pos, n] of rows) await db.query("insert into public.hc_rows (upload_id, skey, store_name, position, n) values ($1,(select (private.hc_keys($2))[1]),$3,$4,$5)", [u, id, S, pos, n]); };
  await up("plan", Number(day(0).slice(0, 4)), null, [["Sales Associate", 6], ["Cashier", 2]]); await up("actual", null, day(-11), [["Sales Associate", 5], ["Cashier", 1]]);
  await db.query("select public.pt_hc_hired_replace($1::jsonb)", [JSON.stringify([{ store: S, position: "Sales Associate", kind: "done", on_date: day(-4) }, { store: S, position: "Cashier", kind: "accept", on_date: null }])]);
  for (const [pos, n] of [["Sales Associate", -7], ["Cashier", -2], ["Cashier", -40]]) await db.query("insert into public.ft_open_requests (store_id, store_name, position, req_date, hiring_type) values ($1,$2,$3,$4,'Replacement')", [id, S, pos, day(n)]);
  await db.query("select public.pt_ft_status_replace($1::jsonb)", [JSON.stringify([["X1", "cancel", -4, "Sales Associate"], ["X2", "hold", -1, "Cashier"], ["X3", "cancel", -30, "Cashier"]].map(([req_id, kind, n, position]) => ({ req_id, kind, position, store: S, req_date: day(-60), on_date: day(n) })))]);
  const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] }), errs = [];
  const open = async (acc, pw) => { const c = await b.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: "vi-VN" }); await c.route("https://fonts.googleapis.com/**", r => r.fulfill({ body: "", contentType: "text/css" }));
    const p = await c.newPage(); p.on("pageerror", e => errs.push(e.message)); await p.goto("http://localhost:8787/"); await p.click('[data-group="mail"]'); await p.fill("#fAcc", acc); await p.fill("#fPw", pw); await p.click("#loginBtn"); await p.waitForSelector("body.has-nav:not(.is-typing) #view > *"); return p; };
  const tab = async (p, k) => { const at = () => p.locator(`[data-tatab="${k}"]`).filter({ visible: true }); if (!(await at().count())) await p.locator("[data-navgroup]").filter({ visible: true }).first().click(); await at().first().click(); await p.waitForTimeout(600); };
  const p = await open("chi.lead", "lead12345"); await tab(p, "shifts"); await p.waitForSelector("[data-ta-open]"); await p.fill("#taQ", "SAIGON CENTER"); await p.waitForTimeout(600);
  const card = p.locator(".req", { has: p.locator("[data-past]") }).first(), seen = () => card.locator("[data-slot]").filter({ visible: true }).count(), snap = n => p.screenshot({ path: `${__dirname}/shots/hcl-${dev}-${n}.png` });
  ok(await seen() === 4, "only coming days show", await seen()); ok(/6 ngày đã qua/.test(await card.locator("[data-past]").innerText()), "pill counts the past days");
  await card.scrollIntoViewIfNeeded(); await snap("1-folded");
  await card.locator("[data-past]").click(); ok(await seen() === 10, "tap shows every day", await seen()); await snap("2-open");
  await card.locator("[data-slot]").first().click(); await card.locator("[data-past]").click(); ok(await seen() === 5, "a ticked past day stays visible when folded", await seen()); await card.locator("[data-slot].is-sel").click();
  const line = (await card.locator(".hcrow").innerText()).replace(/\s+/g, " "); ok(/6\/8/.test(line) && /2 yêu cầu mới mở · 1 Cancel · 1 On hold → dự kiến 8\/8/.test(line) && !/Onboarded/.test(line), "headcount line", line); console.log("  ", line);
  const chips = (await card.locator(".ftrow").innerText()).replace(/\s+/g, " "); ok(/FT đang tuyển 3.*Onboarded \+1.*Accept Offer 1/.test(chips), "Onboarded and Accept Offer next to FT đang tuyển", chips);
  await card.locator(".ftchip--ob").click(); await p.waitForSelector("#modalBody .hcpos"); await p.locator("#modalBody [data-close]").last().click();
  await card.locator(".hcrow").click(); await p.waitForSelector("#modalBody .hcpos"); ok(await p.locator("#modalBody .hcchg tr").count() === 6, "6 changes listed"); await p.waitForTimeout(300); await snap("3-detail");
  await p.locator("#modalBody [data-close]").last().click(); await p.click('[data-mode="person"]'); await p.fill("#pmQ", "800102"); await p.locator("[data-pp]").first().click(); await p.waitForSelector("#pmPast");
  const n0 = await p.locator("[data-pick-slot]").count(); ok(/ngày đã qua/.test(await p.locator("#pmPast").innerText()), "by person: past shifts folded"); await snap("4-person"); await p.click("#pmPast"); ok(await p.locator("[data-pick-slot]").count() > n0, "by person: tap shows them");
  const t = await open("loan.mai", "ta123456").catch(() => null); if (t) { await tab(t, "shifts"); ok(await t.locator(".hcrow, .ftchip--ob, .ftchip--ao").count() === 0 && await t.locator(".req").count() > 0, "TA sees no headcount"); }
  ok(!errs.length, "no page errors", errs); console.log(`${dev}: ${pass} passed, ${fail} failed`);
  await wipe(); await db.end(); await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
