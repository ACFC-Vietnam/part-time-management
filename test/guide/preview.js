const { chromium } = require("/opt/npm-tools/node_modules/playwright");
const fs = require("fs"), path = require("path");
const R = process.env.DECK || (__dirname + "/deck/project"), deck = JSON.parse(fs.readFileSync(R + "/deck.json"));
const map = {}; const AM = process.env.ASSETMAP || (__dirname + "/assetmap.json");   // { "<blob id>": "/path/to/shot.png" }
if (fs.existsSync(AM)) Object.assign(map, JSON.parse(fs.readFileSync(AM, "utf8")));
const only = process.argv.slice(2);
(async () => {
  const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox", "--allow-file-access-from-files"] });
  const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
  fs.mkdirSync(__dirname + "/prev", { recursive: true });
  for (const id of deck.order) {
    if (only.length && !only.includes(id)) continue;
    let h = fs.readFileSync(`${R}/slides/${id}.html`, "utf8").replace(/\/_blob\/([0-9a-f]+)/g, (m, x) => "file://" + map[x]);
    const page = `<!doctype html><html><head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@400;600;700;800&display=swap"><style>
      html,body{margin:0} section{position:relative;width:1920px;height:1080px;box-sizing:border-box;overflow:hidden;display:block} *{box-sizing:border-box} aside{display:none}
      x-shape{display:block;background:#89182C;clip-path:polygon(0 30%,60% 30%,60% 0,100% 50%,60% 100%,60% 70%,0 70%)} h1,h2,h3,p{margin-top:0}
      ${fs.readFileSync(R + "/deck.css", "utf8")}</style></head><body>${h}</body></html>`;
    fs.writeFileSync("/tmp/prev.html", page);
    await p.goto("file:///tmp/prev.html"); await p.waitForTimeout(150);
    const over = await p.evaluate(() => { const out = []; const s = document.querySelector("section").getBoundingClientRect();
      document.querySelectorAll("section *").forEach(el => { if (el.tagName === "ASIDE" || el.closest("aside")) return; const r = el.getBoundingClientRect(); if (r.width && (r.right > 1920 - 100 || r.bottom > 1080 - 40)) out.push(el.tagName + "." + el.className + " " + Math.round(r.right) + "x" + Math.round(r.bottom)); }); return out.slice(0, 4); });
    if (over.length) console.log(id, "OVERFLOW?", over.join(" | "));
    await p.screenshot({ path: `${__dirname}/prev/${String(deck.order.indexOf(id) + 1).padStart(2, "0")}-${id}.png` });
  }
  await b.close();
})();
