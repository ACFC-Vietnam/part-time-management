// ACFC Part-time Request 2.0 — opens a store without its PIN while the setting store_no_pin is true (temporary, Luan 31/12/2026).
// Public on purpose (deploy with verify_jwt = false). It only ever answers for an active store account, and returns a one-time
// token for that account; what such a session may do is limited in the database (0037: requests yes, timesheets and PIN change no).
import { createClient } from "jsr:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const fail = (error: string, status = 400) => json({ ok: false, error }, status);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail("Method not allowed", 405);
  const { data: on } = await admin.from("settings").select("value").eq("key", "store_no_pin").maybeSingle();
  if (on?.value !== true) return fail("Vui lòng tải lại trang và đăng nhập bằng mã PIN.", 403);
  let name = "";
  try { name = String((await req.json()).store ?? ""); } catch { /* empty */ }
  if (!name || name.length > 120) return fail("Vui lòng chọn cửa hàng.");
  const { data: st } = await admin.from("stores").select("id, status").eq("name", name).maybeSingle();
  if (!st || /^closed/i.test(st.status ?? "")) return fail("Cửa hàng chưa có tài khoản. Vui lòng liên hệ HR.");
  const { data: p } = await admin.from("profiles").select("id").eq("store_id", st.id).eq("role", "requester").eq("requester_kind", "store").eq("active", true).limit(1).maybeSingle();
  if (!p) return fail("Cửa hàng chưa có tài khoản. Vui lòng liên hệ HR.");
  const { data: u, error: uErr } = await admin.auth.admin.getUserById(p.id);
  if (uErr || !u?.user?.email) return fail("Không mở được cửa hàng, vui lòng thử lại.", 500);
  const { data: link, error } = await admin.auth.admin.generateLink({ type: "magiclink", email: u.user.email });   // creates the token only, sends no e-mail
  if (error || !link?.properties?.hashed_token) return fail("Không mở được cửa hàng, vui lòng thử lại.", 500);
  return json({ ok: true, token: link.properties.hashed_token });
});
