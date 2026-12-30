// PtrSync.gs syncFullTime in a vm: what it sends to the database. node ftsync.test.js
const fs = require("fs"), vm = require("vm"); let pass = 0, fail = 0; const ok = (c, n, x) => { if (c) pass++; else { fail++; console.log("  ✗", n, JSON.stringify(x || "").slice(0, 400)); } };
const H = ["Req Date", "Req ID", "PIC", "Hiring's Status", "Store Name", "Brand", "Position Title", "Onboarding Date", "Onhold date", "Cancel time"], day = n => new Date(Date.now() + n * 864e5), dm = d => d.toISOString().slice(0, 10).split("-").reverse().join("/");
const row = (id, st, ob, hold, cancel) => [dm(day(-50)), id, "Someone Private", st, "STORE A", "ODS", "Cashier", ob || "", hold || "", cancel || ""];
const rows = [row("P", "Processing"), row("O", "Onboarded", dm(day(-3))), row("A", "Accept Offer"), row("C", "Cancel"), row("H", "On hold", "", dm(day(-2))), row("N", "No OB"), row("", "Cancel")], sent = {};
const sh = { getLastColumn: () => H.length, getLastRow: () => 3 + rows.length, getRange: (r, c, n) => ({ getValues: () => r === 3 ? [H] : rows.slice(0, n) }) };
const ctx = vm.createContext({ console, Utilities: { formatDate: d => d.toISOString().slice(0, 10) }, PropertiesService: { getScriptProperties: () => ({ getProperty: () => "https://x" }) }, SpreadsheetApp: { openById: () => ({ getSheetByName: () => sh }) } });
vm.runInContext(fs.readFileSync(__dirname + "/../apps-script/PtrSync.gs", "utf8") + ";sb_ = (m, p, b) => { __sent[p.split('/').pop()] = b.rows; return { rows: b.rows.length, matched: b.rows.length }; };", Object.assign(ctx, { __sent: sent }));
const msg = ctx.syncFullTime(), off = sent.pt_ft_status_replace;
ok(sent.pt_ft_replace.length === 1 && sent.pt_hc_hired_replace.length === 2, "recruiting, hired and accepted as before", sent);
ok(off.length === 2 && off[0].kind === "cancel" && off[0].on_date === null && off[1].kind === "hold" && off[1].on_date === day(-2).toISOString().slice(0, 10), "Cancel and On hold with their dates; a row without a request ID is left out", off);
ok(!JSON.stringify(off).includes("Private"), "no names"); ok(/1 FT/.test(msg), "same log line", msg);
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
