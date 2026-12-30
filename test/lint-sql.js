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
    if (/^update\s+(set|skip|of|on|nowait|loop)\b/i.test(st)) continue;        // ON CONFLICT DO UPDATE SET / FOR UPDATE ...
    if (!/\bwhere\b/i.test(top(st))) { bad++; console.log(`✗ ${f}:${s.slice(0, m.index).split("\n").length} ${st.replace(/\s+/g, " ").slice(0, 110)}`); }
  }
}
// 2. PostgREST runs STABLE / IMMUTABLE functions in a READ ONLY transaction: they must not write, even through another function.
const all = fs.readdirSync(dir).filter(f => /\.sql$/.test(f)).sort().map(f => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
const defs = {}; const fre = /create or replace function ([\w.]+)\([^]*?\)\s*returns[^]*?\n(language \w+[^\n]*?)as \$\$([^]*?)\$\$;/gi; let d;
while ((d = fre.exec(all))) defs[d[1]] = { head: d[2], body: d[3] };            // last definition wins
const writers = new Set(Object.keys(defs).filter(n => /\b(insert\s+into|update\s+\w|delete\s+from)\b/i.test(defs[n].body)));
for (let grew = true; grew;) { grew = false;
  for (const n of Object.keys(defs)) if (!writers.has(n) && [...writers].some(w => new RegExp("\\b" + w.replace(".", "\\.") + "\\s*\\(").test(defs[n].body))) { writers.add(n); grew = true; } }
for (const n of Object.keys(defs)) if (/\b(stable|immutable)\b/i.test(defs[n].head) && writers.has(n)) { bad++; console.log(`✗ ${n} is ${/immutable/i.test(defs[n].head) ? "immutable" : "stable"} but writes (read-only on Supabase)`); }
console.log(bad ? `${bad} problem(s) Supabase would reject` : "lint-sql: every UPDATE/DELETE has a WHERE; no read-only function writes"); process.exit(bad ? 1 : 0);
