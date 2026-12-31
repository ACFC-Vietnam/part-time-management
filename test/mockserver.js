// Local stand-in for Supabase (Auth + PostgREST RPC + admin-users function) over the local Postgres test DB.
// Serves the site too, with a mock client injected. Test-only — never deployed.
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const { Pool } = require("pg");
const db = new Pool({ host: "/tmp", port: 5499, user: "postgres", database: "ptr" });
const SITE = process.env.PTR_SITE || path.join(__dirname, ".."), DOMAIN = "pt.acfc.internal";
let ARGS = null;
async function argInfo(fn) {
  if (!ARGS) {
    ARGS = {};
    const r = await db.query(`select p.proname, p.proargnames, p.provolatile, array(select format_type(t, null) from unnest(p.proargtypes) t) types
                                from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'pt\\_%'`);
    r.rows.forEach(x => { const a = (x.proargnames || []).map((n, i) => ({ n, t: x.types[i] })); a.readOnly = x.provolatile !== "v"; ARGS[x.proname] = a; });
  }
  return ARGS[fn];
}
const noPin = {}, tokens = {};   // sessions without a password sign-in; one-time tokens of store-enter
const sessions = {};   // token -> uid
async function rpc(fn, args, uid, open) {
  const info = await argInfo(fn); if (!info) return { error: { message: "no function " + fn } };
  const names = Object.keys(args || {}), vals = [], parts = [];
  names.forEach(k => { const a = info.find(x => x.n === k); if (!a) return; let v = args[k];
    if (a.t === "jsonb" && v !== null && v !== undefined) v = JSON.stringify(v);
    vals.push(v === undefined ? null : v); parts.push(`${k} => $${vals.length}::${a.t}`); });
  const c = await db.connect();
  try {
    await c.query("begin");
    if (info.readOnly) await c.query("set transaction read only");   // like PostgREST for STABLE / IMMUTABLE functions
    if (uid) { await c.query("set local role authenticated"); await c.query("select set_config('request.jwt.claim.sub', $1, true)", [uid]); await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid, amr: [{ method: open ? "otp" : "password" }] })]); }
    else await c.query("set local role anon");
    const r = await c.query(`select public.${fn}(${parts.join(",")}) as r`, vals);
    await c.query("commit"); return { data: r.rows[0].r };
  } catch (e) { await c.query("rollback"); return { error: { message: e.message, code: e.code === "42501" ? "42501" : undefined } }; }
  finally { c.release(); }
}
const hash = s => crypto.createHash("sha256").update(String(s)).digest("hex");
async function adminUsers(body, uid) {
  const me = (await db.query("select role, active from public.profiles where id=$1", [uid])).rows[0];
  if (!me || me.role !== "admin") return { ok: false, error: "Chỉ Admin mới làm được thao tác này." };
  const pinAcc = (role, kind) => role === "requester" && kind === "store";
  if (body.action === "create") {
    const u = String(body.username || "").toLowerCase();
    if (pinAcc(body.role, body.kind) ? !/^[a-z0-9][a-z0-9._-]{2,39}$/.test(u) : !/^[a-z0-9._%+-]+@acfc\.com\.vn$/.test(u)) return { ok: false, error: "Vui lòng nhập email công ty" };
    const email = u.indexOf("@") > 0 ? u : u + "@" + DOMAIN;
    if (pinAcc(body.role, body.kind) ? !/^\d{6}$/.test(body.password) : String(body.password).length < 8) return { ok: false, error: "Mật khẩu tạm không hợp lệ" };
    if ((await db.query("select 1 from auth.users where email=$1", [email])).rowCount) return { ok: false, error: "Tài khoản / email này đã tồn tại." };
    const id = (await db.query("insert into auth.users (email, pw) values ($1,$2) returning id", [email, hash(body.password)])).rows[0].id;
    const st = body.role === "requester" && body.kind === "store" ? (await db.query("select id from public.stores where name=$1", [body.store])).rows[0] : null;
    await db.query(`insert into public.profiles (id, username, display_name, role, requester_kind, store_id, dept_code, region, lead_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, u, body.name || u, body.role, body.role === "requester" ? body.kind : null, st ? st.id : null, body.kind === "marketing" ? body.dept || "MKT" : null, body.region || null, body.role === "ta" && body.leadId ? body.leadId : null]);
    if (st) await db.query("update public.stores set login=$1 where id=$2", [u, st.id]);
    return { ok: true, id };
  }
  if (body.action === "reset") { await db.query("update auth.users set pw=$1, encrypted_password=$1 where id=$2", [hash(body.password), body.id]); await db.query("update public.profiles set must_change_pw=true where id=$1", [body.id]); return { ok: true }; }
  if (body.action === "bulk_stores") {
    const rows = (await db.query("select id, name, region from public.stores where login is null and status not ilike 'closed%'")).rows, created = [];
    for (const s of rows) { const u = "st-" + String(s.id).padStart(4, "0"), pin = body.pin || String(100000 + crypto.randomInt(900000));
      const id = (await db.query("insert into auth.users (email, pw) values ($1,$2) returning id", [u + "@" + DOMAIN, hash(pin)])).rows[0].id;
      await db.query("insert into public.profiles (id, username, display_name, role, requester_kind, store_id, region) values ($1,$2,$3,'requester','store',$4,$5)", [id, u, s.name, s.id, s.region]);
      await db.query("update public.stores set login=$1 where id=$2", [u, s.id]); created.push({ store: s.name, username: u, pin }); }
    return { ok: true, created, failed: [] };
  }
  return { ok: false, error: "?" };
}
const MOCK_CLIENT = `window.PTR_SUPABASE_MOCK=(function(){const K="mock.token";let tok=localStorage.getItem(K);
const post=(u,b)=>fetch(u,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+(tok||"")},body:JSON.stringify(b||{})}).then(r=>r.json());
return{auth:{signInWithPassword:async b=>{const r=await post("/mock/login",b);if(r.error)return{error:r.error};tok=r.token;localStorage.setItem(K,tok);return{data:{session:{access_token:tok}},error:null}},
verifyOtp:async b=>{const r=await post("/mock/otp",b);if(r.error)return{error:r.error};tok=r.token;localStorage.setItem(K,tok);return{error:null}},
signOut:async()=>{tok=null;localStorage.removeItem(K);return{error:null}},getSession:async()=>({data:{session:tok?{access_token:tok}:null}}),
getUser:async()=>{const r=await post("/mock/user");return{data:{user:r.user||null}}},updateUser:async b=>{const r=await post("/mock/password",b);return{error:r.error||null}}},
rpc:async(fn,args)=>{const r=await post("/rpc/"+fn,args);return r.error?{data:null,error:r.error}:{data:r.data,error:null}},
functions:{invoke:async(name,o)=>{const r=await post("/fn/"+name,o.body);return{data:r,error:null}}}}})();`;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
http.createServer(async (req, res) => {
  const send = (o, code) => { res.writeHead(code || 200, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
  let body = ""; for await (const ch of req) body += ch; let b = {}; try { b = body ? JSON.parse(body) : {}; } catch (e) { /* text */ }
  const uid = sessions[(req.headers.authorization || "").replace("Bearer ", "")] || null;
  const url = req.url.split("?")[0];
  if (url === "/mock/login") { const r = (await db.query("select id from auth.users where email=$1 and pw=$2", [b.email, hash(b.password)])).rows[0];
    if (!r) return send({ error: { message: "Invalid login credentials" } }); const t = crypto.randomUUID(); sessions[t] = r.id; return send({ token: t }); }
  if (url === "/mock/user") { if (!uid) return send({ user: null }); const r = (await db.query("select email from auth.users where id=$1", [uid])).rows[0]; return send({ user: { id: uid, email: r.email } }); }
  if (url === "/mock/password") { if (!uid) return send({ error: { message: "not authenticated" } }); await db.query("update auth.users set pw=$1, encrypted_password=$1 where id=$2", [hash(b.password), uid]).then(() => send({}), e => send({ error: { message: e.message } })); return; }
  if (url === "/mock/otp") { const id = tokens[b.token_hash]; delete tokens[b.token_hash]; if (!id) return send({ error: { message: "expired" } }); const t = crypto.randomUUID(); sessions[t] = id; noPin[t] = true; return send({ token: t }); }
  if (url === "/fn/store-enter") { if (!(await db.query("select private.no_pin_on() x")).rows[0].x) return send({ ok: false, error: "Vui lòng tải lại trang và đăng nhập bằng mã PIN." });
    const p = (await db.query("select p.id from public.profiles p join public.stores s on s.id=p.store_id where s.name=$1 and p.requester_kind='store' and p.active", [b.store])).rows[0]; if (!p) return send({ ok: false, error: "Cửa hàng chưa có tài khoản. Vui lòng liên hệ HR." }); const t = crypto.randomUUID(); tokens[t] = p.id; return send({ ok: true, token: t }); }
  if (url.startsWith("/rpc/")) return send(await rpc(url.slice(5), b, uid, noPin[(req.headers.authorization || "").replace("Bearer ", "")]));
  if (url === "/fn/admin-users") return send(await adminUsers(b, uid));
  let f = url.endsWith("/") ? url + "index.html" : url, p = path.join(SITE, f);
  if (!p.startsWith(SITE) || !fs.existsSync(p)) { res.writeHead(404); return res.end("nf"); }
  let content = fs.readFileSync(p);
  if (f.endsWith("/index.html")) content = String(content).replace('<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js"></script>', `<script>${MOCK_CLIENT}</script>`);
  res.writeHead(200, { "Content-Type": MIME[path.extname(p)] || "application/octet-stream" }); res.end(content);
}).listen(8787, () => console.log("mock on :8787"));
