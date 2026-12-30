// Lists every text a person can read on the site, for the "UX content" Google Sheet. Usage: node tools/ux-copy.js > ux.json (needs acorn; run from /test's node_modules)
// key = sha1(type|text): the same text in the same role is one row, whatever the number of places. {…} = a value the site fills in.
const fs = require("fs"), path = require("path"), crypto = require("crypto"), R = path.join(__dirname, "..");
const req = m => require(require.resolve(m, { paths: [path.join(R, "test")] })), acorn = req("acorn"), walk = req("acorn-walk");
const rows = [];
const VI = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i;
const INLINE = /^\/?(b|br|i|strong|em)\b/i;
const TYPE = { h1: "Page title", h2: "Heading", h3: "Heading", button: "Button", option: "Dropdown option", th: "Table header", label: "Field label", a: "Link" };
const CLS = [[/page-sub/, "Page description"], [/page-title|modal__title|login__title/, "Page title"], [/section__title|summary__title|dcard__title/, "Heading"], [/field__label/, "Field label"], [/kpi__label/, "Number label"], [/hint|field__hint/, "Hint"], [/notice/, "Notice"], [/badge|tag\b|urgtag/, "Status label"], [/group__title/, "Button"], [/group__sub/, "Hint"], [/linkbtn|btn|chip/, "Button"], [/empty/, "Empty state"]];
const clean = s => s.replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const words = s => clean(s.replace(/\{[^}]*\}/g, " ").replace(/<[^>]*>/g, " ").replace(/&\w+;/g, " "));
const ok = s => { const w = words(s); return /\p{L}{2,}/u.test(w); };
function add(file, fn, type, text) { text = clean(text); text = text.replace(/^(<br>|[·,:;.)\s])+(?=\s|$)/, "").trim(); if (ok(text)) rows.push({ file, fn, type, text }); }

// one HTML template (with {…} for values) → texts between block-level tags, and readable attributes
function html(file, fn, src) {
  for (const m of src.matchAll(/\b(placeholder|aria-label|title|alt)="([^"]*)"/g)) add(file, fn, m[1] === "placeholder" ? "Placeholder" : "Screen-reader label", m[2]);
  const stack = []; let buf = "", last = 0;
  const flush = () => { if (ok(buf)) { let t = null; for (let i = stack.length - 1; i >= 0 && !t; i--) { const c = CLS.find(x => x[0].test(stack[i].cls)); t = c ? c[1] : TYPE[stack[i].tag] || null; } add(file, fn, t || "Text", buf); } buf = ""; };
  for (const m of src.matchAll(/<(\/?[a-z][a-z0-9]*)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi)) {
    buf += src.slice(last, m.index); last = m.index + m[0].length; const tag = m[1].toLowerCase();
    if (INLINE.test(tag)) { buf += "<" + tag + ">"; continue; }
    flush();
    if (tag[0] === "/") { for (let i = stack.length - 1; i >= 0; i--) if (stack[i].tag === tag.slice(1)) { stack.length = i; break; } }
    else if (!/^(input|img|br|hr|path|rect|circle|meta|link)$/.test(tag) && !/\/\s*$/.test(m[2])) stack.push({ tag, cls: (/class="([^"]*)"/.exec(m[2]) || [])[1] || "" });
  }
  buf += src.slice(last); flush();
}
const nameOf = (code, e) => { let s = code.slice(e.start, e.end).replace(/\s+/g, " "); s = s.replace(/^(?:esc|fmtN|num|dm|dowDm|fmtH|String|Number|tsLocal)\((.*?)(?:, ?\d)?\)$/, "$1").replace(/^esc\((.*)\)$/, "$1"); return /^[\w.$[\]()+-]{1,28}$/.test(s) ? "{" + s + "}" : "{…}"; };
const SKIPCALL = /querySelector|addEventListener|getElementById|classList|closest|test|match|matches|indexOf|replace|split|createElement|setAttribute|getItem|setItem|rpc|hasRole|normalize|startsWith|toLocale|join|has|localeCompare/;
function js(f) {
  const code = fs.readFileSync(path.join(R, "assets", f), "utf8"), ast = acorn.parse(code, { ecmaVersion: 2022 });
  walk.fullAncestor(ast, (n, anc) => {
    if (n.type !== "TemplateLiteral" && !(n.type === "Literal" && typeof n.value === "string")) return;
    let fn = "", call = "", prop = "";
    for (let i = anc.length - 2; i >= 0; i--) { const a = anc[i];
      if (!call && i === anc.length - 2 && a.type === "CallExpression") call = a.callee.name || (a.callee.property || {}).name || "";
      if (i === anc.length - 2 && a.type === "Property") { if (a.key === n) { prop = "KEY"; } else prop = a.key.name || a.key.value; }
      if (a.type === "FunctionDeclaration") { fn = a.id.name; break; }
      if (!fn && a.type === "VariableDeclarator" && a.id.name && i < 8) fn = a.id.name; }
    if (prop === "KEY" && !VI.test(String(n.value))) return;
    const p = anc[anc.length - 2];
    if (p.type === "BinaryExpression" && /[=!<>]/.test(p.operator)) return;
    if (p.type === "SwitchCase" || p.type === "ImportDeclaration" || (p.type === "MemberExpression")) return;
    const text = n.type === "Literal" ? n.value : n.quasis.map((q, i) => q.value.cooked + (i < n.expressions.length ? nameOf(code, n.expressions[i]) : "")).join("");
    if (n.type === "Literal" && !VI.test(text) && !/^[A-Z][\w&/ .–-]*[a-z ][\w&/ .–-]*$/.test(text)) return;
    if (/^(Content-Type|Escape|Enter|Bearer|North|South|Meta|Hồ Chí Minh$)/.test(text) || (call && SKIPCALL.test(call) && !VI.test(text))) return;
    if (/<\w/.test(text)) html(f, fn, text);
    else { if (!VI.test(text) && n.type === "TemplateLiteral" && !/[a-z]{3,} /i.test(words(text))) return;
      if (n.type === "TemplateLiteral" && /^[\w\s#.[\]="{}…()>:*-]+$/.test(text) && !VI.test(text)) return;
      const t = /toast/.test(call) ? "Pop-up message" : call === "confirm" ? "Confirm question" : call === "busy" ? "Button while working" : prop === "error" || p.type === "ReturnStatement" && f === "api.js" ? "Error message" : p.type === "AssignmentExpression" && /[eE]rr|^e\.|msg/.test(code.slice(p.left.start, p.left.end)) ? "Error message" : "Text";
      add(f, fn, t, text); }
  });
}
["app.js", "nav.js", "notif.js", "api.js", "att.js"].filter(f => fs.existsSync(path.join(R, "assets", f))).forEach(js);
html("index.html", "index", fs.readFileSync(path.join(R, "index.html"), "utf8").replace(/<script[\s\S]*?<\/script>|<!--[\s\S]*?-->|<head>[\s\S]*?<\/head>/g, ""));
// messages written by the database: refusals (private.fail) and notifications (private.log)
const seen = {}; fs.readdirSync(path.join(R, "supabase/migrations")).sort().forEach(f => { const s = fs.readFileSync(path.join(R, "supabase/migrations", f), "utf8");
  for (const m of s.matchAll(/create or replace function (?:public|private)\.(\w+)\s*\([\s\S]*?\bas (\$\w*\$)([\s\S]*?)\2/gi)) seen[m[1]] = m[3]; });
Object.keys(seen).forEach(fn => { const body = seen[fn].replace(/--[^\n]*/g, "");
  for (const m of body.matchAll(/'((?:[^']|'')*)'/g)) { const t = m[1].replace(/''/g, "'"); if (!VI.test(t) || !/ /.test(t.trim())) continue;
    const before = body.slice(Math.max(0, m.index - 260), m.index), i = before.lastIndexOf("private.fail("), j = before.lastIndexOf("private.log("); 
    let k = 0; add("database", fn, i > j && !/;/.test(before.slice(i)) ? "Error message" : j >= 0 && !/;/.test(before.slice(j)) ? "Notification" : "Text", t.replace(/%s/g, () => `{${++k}}`)); } });
if (require.main === module) process.stdout.write(JSON.stringify(rows));
