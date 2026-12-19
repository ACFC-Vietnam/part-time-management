// Supabase loads pg-safeupdate for API requests: an UPDATE or DELETE without WHERE fails, even inside a function
// and even on a temp table. The local test database doesn't have it, so check the migrations statically.
const fs = require("fs"), path = require("path");
const dir = path.join(__dirname, "../supabase/migrations"); let bad = 0;
for (const f of fs.readdirSync(dir).filter(f => /\.sql$/.test(f)).sort()) {
  const s = fs.readFileSync(path.join(dir, f), "utf8").replace(/--[^\n]*/g, m => " ".repeat(m.length));
  const re = /\b(update|delete\s+from)\s+[^;]*?;/gis; let m;
  while ((m = re.exec(s))) {
    const st = m[0];
    if (/^update\s+(set|skip|of|on|nowait)\b/i.test(st) || /\bon\s+conflict\b[^;]*$/i.test(s.slice(Math.max(0, m.index - 300), m.index) + "update")) continue;
    if (!/\bwhere\b/i.test(st)) { bad++; console.log(`✗ ${f}:${s.slice(0, m.index).split("\n").length} ${st.replace(/\s+/g, " ").slice(0, 100)}`); }
  }
}
console.log(bad ? `${bad} UPDATE/DELETE without WHERE` : "lint-sql: every UPDATE/DELETE has a WHERE"); process.exit(bad ? 1 : 0);
