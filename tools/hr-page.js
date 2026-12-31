// Writes hr/index.html (e-mail login) from index.html: same page, same assets. Usage: node tools/hr-page.js [site folder]
const fs = require("fs"), path = require("path"), dir = path.resolve(process.argv[2] || "."); let s = fs.readFileSync(path.join(dir, "index.html"), "utf8");
const put = (a, b) => { if (s.split(a).length !== 2) throw new Error("not found once: " + a); s = s.replace(a, b); };
put('<meta charset="utf-8">', '<meta charset="utf-8">\n  <base href="../">');
put('<link rel="manifest" href="manifest.webmanifest', '<link rel="manifest" href="hr/manifest.webmanifest');
put('<a class="brand" href="./"', '<a class="brand" href="hr/"');
put('  <script src="config.js', '  <script>window.PTR_ENTRY = "hr";</script>\n  <script src="config.js');
fs.mkdirSync(path.join(dir, "hr"), { recursive: true }); fs.writeFileSync(path.join(dir, "hr", "index.html"), s);
const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.webmanifest"), "utf8")); m.id = m.id.replace(/\/$/, "") + "/hr/"; m.name += " HR"; m.short_name += " HR"; m.icons.forEach(i => { i.src = "../" + i.src; });
fs.writeFileSync(path.join(dir, "hr", "manifest.webmanifest"), JSON.stringify(m, null, 2) + "\n");
