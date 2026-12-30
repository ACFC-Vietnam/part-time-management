// ACFC Part-time Request 2.0 — account admin (create user, reset password, bulk store accounts).
// Only active Admin profiles may call it. Uses the service-role key that Supabase injects into Edge Functions.
import { createClient } from "jsr:@supabase/supabase-js@2";

const URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const DOMAIN = Deno.env.get("PTR_LOGIN_DOMAIN") ?? "pt.acfc.internal";
const ROLES = ["admin", "manager", "hrbp", "ta_lead", "ta", "cb_lead", "cb", "requester"];
const KINDS = ["store", "audit", "marketing", "project"];
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const fail = (error: string, status = 400) => json({ ok: false, error }, status);

function pin6(): string {
  const a = new Uint32Array(1); crypto.getRandomValues(a);
  return String(100000 + (a[0] % 900000));
}
const isPinAccount = (role: string, kind?: string | null) => role === "requester" && kind === "store";   // everyone else signs in with a company email

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail("Method not allowed", 405);
  const admin = createClient(URL, SERVICE, { auth: { persistSession: false } });

  // --- caller must be an active Admin
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: who, error: whoErr } = await admin.auth.getUser(jwt);
  if (whoErr || !who?.user) return fail("Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.", 401);
  const { data: me } = await admin.from("profiles").select("id, role, active").eq("id", who.user.id).maybeSingle();
  if (!me || me.role !== "admin" || !me.active) return fail("Chỉ Admin mới làm được thao tác này.", 403);

  let b: Record<string, any>;
  try { b = await req.json(); } catch { return fail("Dữ liệu không hợp lệ."); }

  if (b.action === "create") {
    const username = String(b.username ?? "").trim().toLowerCase();
    if (!ROLES.includes(b.role)) return fail("Vai trò không hợp lệ.");
    const kind = b.role === "requester" ? b.kind : null;
    if (b.role === "requester" && !KINDS.includes(kind)) return fail("Chọn loại người yêu cầu.");
    let email = "";
    if (isPinAccount(b.role, kind)) {                       // shared store / department account → short username
      if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username)) return fail("Tên đăng nhập 3–40 ký tự: chữ thường không dấu, số, dấu . _ -");
      email = `${username}@${DOMAIN}`;
    } else {                                                 // personal account → company email
      const { data: setting } = await admin.from("settings").select("value").eq("key", "login_domains").maybeSingle();
      const domains: string[] = Array.isArray(setting?.value) && setting.value.length ? setting.value.map((d: string) => String(d).toLowerCase()) : ["acfc.com.vn"];
      const m = /^[a-z0-9._%+-]+@([a-z0-9.-]+\.[a-z]{2,})$/.exec(username);
      if (!m) return fail("Vui lòng nhập email công ty, vd. ten.ho@acfc.com.vn");
      if (!domains.includes(m[1])) return fail("Chỉ dùng email công ty: @" + domains.join(", @"));
      email = username;
    }
    const password = String(b.password ?? "");
    if (isPinAccount(b.role, kind) ? !/^\d{6}$/.test(password) : password.length < 8) return fail(isPinAccount(b.role, kind) ? "Mã PIN gồm đúng 6 chữ số." : "Mật khẩu tạm cần ít nhất 8 ký tự.");
    let storeId: number | null = null;
    if (kind === "store") {
      const { data: st } = await admin.from("stores").select("id, login").eq("name", b.store ?? "").maybeSingle();
      if (!st) return fail("Chọn cửa hàng.");
      if (st.login) return fail(`Cửa hàng đã có tài khoản ${st.login}. Dùng “Đặt lại MK” thay vì tạo mới.`);
      storeId = st.id;
    }
    const { data: created, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { username } });
    if (error) return fail(/already/i.test(error.message) ? "Tài khoản / email này đã tồn tại." : error.message);
    const { error: pErr } = await admin.from("profiles").insert({
      id: created.user.id, username, display_name: String(b.name || username).trim(), role: b.role, requester_kind: kind,
      store_id: storeId, dept_code: kind === "marketing" ? (b.dept || "MKT") : null, region: b.region || null,
      lead_id: b.role === "ta" && b.leadId ? b.leadId : null, active: true, must_change_pw: true,
    });
    if (pErr) { await admin.auth.admin.deleteUser(created.user.id); return fail("Không tạo được hồ sơ: " + pErr.message); }
    if (storeId) await admin.from("stores").update({ login: username }).eq("id", storeId);
    return json({ ok: true, id: created.user.id });
  }

  if (b.action === "reset") {
    const { data: p } = await admin.from("profiles").select("id, username, role, requester_kind").eq("id", b.id).maybeSingle();
    if (!p) return fail("Không tìm thấy tài khoản.");
    const password = String(b.password ?? "");
    const pinned = isPinAccount(p.role, p.requester_kind) || (p.requester_kind === "marketing" && !String(p.username).includes("@"));   // old shared Marketing accounts keep a PIN
    if (pinned ? !/^\d{6}$/.test(password) : password.length < 8) return fail("Mã tạm không hợp lệ.");
    const { error } = await admin.auth.admin.updateUserById(p.id, { password });
    if (error) return fail(error.message);
    await admin.from("profiles").update({ must_change_pw: true }).eq("id", p.id);
    return json({ ok: true });
  }

  if (b.action === "bulk_stores") {
    const { data: stores, error } = await admin.from("stores").select("id, name, region, login, status").is("login", null);
    if (error) return fail(error.message);
    const created: { store: string; username: string; pin: string }[] = [], failed: { store: string; error: string }[] = [];
    const todo = (stores ?? []).filter((s) => !/^closed/i.test(s.status ?? "")).sort((x, y) => x.id - y.id);
    const batch = todo.slice(0, Math.min(Number(b.limit) || 60, 60));        // stay well inside the free plan's time limit
    const shared = b.pin ? String(b.pin) : "";                                 // optional one default PIN for every store
    if (shared && !/^\d{6}$/.test(shared)) return fail("Mã PIN mặc định gồm đúng 6 chữ số.");
    for (const st of batch) {
      const username = `st-${String(st.id).padStart(4, "0")}`, pin = shared || pin6();
      const { data: u, error: e1 } = await admin.auth.admin.createUser({ email: `${username}@${DOMAIN}`, password: pin, email_confirm: true, user_metadata: { username } });
      if (e1) { failed.push({ store: st.name, error: e1.message }); continue; }
      const { error: e2 } = await admin.from("profiles").insert({ id: u.user.id, username, display_name: st.name, role: "requester", requester_kind: "store", store_id: st.id, region: st.region, must_change_pw: true });
      if (e2) { await admin.auth.admin.deleteUser(u.user.id); failed.push({ store: st.name, error: e2.message }); continue; }
      await admin.from("stores").update({ login: username }).eq("id", st.id);
      created.push({ store: st.name, username, pin });
    }
    return json({ ok: true, created, failed, remaining: todo.length - batch.length });
  }

  return fail("Không rõ thao tác.");
});
