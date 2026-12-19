// Supabase loads pg-safeupdate for API requests: an UPDATE or DELETE without a top-level WHERE fails, even inside a
// function and even on a temp table. The local test database doesn't have it, so check the migrations statically.
// A WHERE inside a sub-query (parentheses) does not count.
const fs = require("fs"), path = require("path");
const dir = path.join(__dirname, "../supabase/migrations"); let bad = 0;
const top = st => { let d = 0, o = ""; for (const ch of st) { if (ch === "(") d++; else if (ch === ")") d--; else if (d === 0) o += ch; } return o; };
for (const f of fs.readdirSync(dir).filter(f => /\.sql$/.test(f)).sort()) {
  const s = fs.readFileSync(path.join(dir, f), "utf8").replace(/--[^\n]*/g, m => " ".repeat(m.length)).replace(/'(?:[^']|'')*'/g, m => "'" + " ".repeat(m.length - 2) + "'");
  const re = /\b(update|delete\s+from)\s+[^;]*;/gis; let m;
  while ((m = re.exec(s))) {
    const st = m[0];
    if (/^update\s+(set|skip|of|on|nowait)\b/i.test(st)) continue;        // ON CONFLICT DO UPDATE SET / FOR UPDATE ...
    if (!/\bwhere\b/i.test(top(st))) { bad++; console.log(`✗ ${f}:${s.slice(0, m.index).split("\n").length} ${st.replace(/\s+/g, " ").slice(0, 110)}`); }
  }
}
console.log(bad ? `${bad} UPDATE/DELETE without a top-level WHERE` : "lint-sql: every UPDATE/DELETE has a WHERE"); process.exit(bad ? 1 : 0);
