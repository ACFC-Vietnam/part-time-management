/* ACFC Part-time Request 2.0 — API adapter.
   The screens call api(action, payload) exactly as in Phase 1.0; this file maps each action to Supabase
   (Auth + Postgres RPCs + one Edge Function) instead of the Apps Script Web App. No secrets live here:
   the publishable key is public by design and every RPC checks the caller's role in the database. */
(function () {
  "use strict";
  const CFG = window.PTR_CONFIG || {};
  const DOMAIN = CFG.LOGIN_DOMAIN || "pt.acfc.internal";
  let sb = null, publicMeta = null;

  // "Duy trì đăng nhập": ticked → the sign-in stays in this browser until someone signs out; not ticked → it ends when the browser is closed
  const KEEP = (CFG.STORAGE_PREFIX || "") + "ptr.keep";
  const box = (area, fn) => { try { return fn(window[area]); } catch (e) { return null; } };          // storage can be blocked
  const store = {
    get keep() { return box("localStorage", s => s.getItem(KEEP)) !== "0"; },
    set keep(v) { box("localStorage", s => s.setItem(KEEP, v ? "1" : "0")); },
    getItem: k => box("sessionStorage", s => s.getItem(k)) || box("localStorage", s => s.getItem(k)),
    setItem: (k, v) => { const on = store.keep; box(on ? "localStorage" : "sessionStorage", s => s.setItem(k, v)); box(on ? "sessionStorage" : "localStorage", s => s.removeItem(k)); },
    removeItem: k => { box("sessionStorage", s => s.removeItem(k)); box("localStorage", s => s.removeItem(k)); }
  };
  window.PTR_STORE = store;

  function client() {
    if (sb) return sb;
    const lib = window.PTR_SUPABASE_MOCK || (window.supabase && window.supabase.createClient);
    if (!lib) throw new Error("Không kết nối được. Vui lòng kiểm tra mạng và tải lại trang.");
    sb = window.PTR_SUPABASE_MOCK ? window.PTR_SUPABASE_MOCK : window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, storage: store, storageKey: (CFG.STORAGE_PREFIX || "") + "ptr2.auth" }
    });
    return sb;
  }
  // short usernames map to <name>@<LOGIN_DOMAIN>; a full email (e.g. the first Admin) is used as typed
  const emailOf = username => { const u = String(username || "").trim().toLowerCase(); return u.indexOf("@") > 0 ? u : u + "@" + DOMAIN; };

  const MSG = {
    "Invalid login credentials": "Sai tài khoản hoặc mật khẩu/ mã PIN.",
    "Email not confirmed": "Tài khoản chưa được kích hoạt. Vui lòng liên hệ Admin.",
    "Password should be at least 6 characters": "Mật khẩu/ mã PIN cần ít nhất 6 ký tự.",
    "New password should be different from the old password.": "Mật khẩu mới phải khác mật khẩu cũ."
  };
  const tr = m => MSG[m] || (/rate limit|too many/i.test(m) ? "Thử quá nhiều lần. Vui lòng đợi vài phút rồi thử lại." : m);
  const isAuthErr = e => e && (e.code === "PGRST301" || e.code === "PGRST303" || /JWT|jwt expired|not authenticated/i.test(e.message || "") || /hết hạn, vui lòng đăng nhập lại/.test(e.message || ""));

  async function rpc(fn, args) {
    const { data, error } = await client().rpc(fn, args || {});
    if (error) return { ok: false, error: tr(error.message || "Lỗi máy chủ."), relogin: isAuthErr(error) };
    return data && typeof data === "object" ? data : { ok: true, data };
  }

  async function loadPublicMeta() {
    if (publicMeta) return publicMeta;
    const r = await rpc("pt_public_meta");
    if (r.ok) publicMeta = r;
    return r;
  }

  // signing out is always for this device only: a store shares one account across its phones
  async function login(body) {
    const pm = await loadPublicMeta(); if (!pm.ok) return pm;
    let username = "", secret = "";
    if (body.role === "store") {
      const s = pm.stores.find(x => x[2] === body.store);
      if (!s || !s[3]) return { ok: false, error: "Cửa hàng chưa có tài khoản. Vui lòng liên hệ HR." };
      username = s[3]; secret = String(body.pin || "");
      if (body.noPin) return enterStore(body.store);
    } else { username = body.account; secret = String(body.password || ""); }
    const { error } = await client().auth.signInWithPassword({ email: emailOf(username), password: secret });
    if (error) return { ok: false, error: tr(error.message) };
    const s = await rpc("pt_session");
    if (!s.ok) { await client().auth.signOut({ scope: "local" }); return s; }
    if (body.role === "staff" && s.session.role === "store") {                 // one e-mail sign-in for every other role; stores use their PIN screen
      await client().auth.signOut({ scope: "local" }); return { ok: false, error: "Đây là tài khoản cửa hàng. Vui lòng quay lại và chọn “Cửa hàng”." };
    }
    return { ok: true, token: "sb", session: s.session, expiresInHours: 24 * 365 };
  }

  // temporary (0037): a store opened without its PIN. The database limits such a session to requests.
  async function enterStore(name) {
    let error = null;
    for (let i = 0; i < 2; i++) {                                              // two people opening the same store at once: the second token replaces the first
      const r = await edge("store-enter", { store: name }); if (!r || !r.ok) return r || { ok: false, error: "Không mở được cửa hàng, vui lòng thử lại." };
      error = (await client().auth.verifyOtp({ token_hash: r.token, type: "magiclink" })).error; if (!error) break;
    }
    if (error) return { ok: false, error: /rate limit|too many/i.test(error.message) ? tr(error.message) : "Không mở được cửa hàng, vui lòng thử lại." };
    const s = await rpc("pt_session");
    if (!s.ok) { await client().auth.signOut({ scope: "local" }); return s; }
    return { ok: true, token: "sb", session: s.session, expiresInHours: 24 * 365 };
  }

  async function changePassword(body) {
    const { data: u } = await client().auth.getUser();
    if (!u || !u.user) return { ok: false, error: "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.", relogin: true };
    if (!body.skipOld) {
      const chk = await client().auth.signInWithPassword({ email: u.user.email, password: String(body.old || "") });
      if (chk.error) return { ok: false, error: "Mật khẩu/ mã PIN hiện tại không đúng." };
    }
    const permit = await rpc("pt_pin_permit"); if (!permit.ok) return permit;
    const { error } = await client().auth.updateUser({ password: String(body.password || "") });
    if (error) return { ok: false, error: tr(error.message) };
    return rpc("pt_password_changed");
  }

  async function edge(name, payload) {
    const { data, error } = await client().functions.invoke(name, { body: payload });
    if (error) {
      let msg = error.message;
      try { const j = await error.context.json(); msg = j.error || msg; } catch (e) { /* not json */ }
      return { ok: false, error: tr(msg) };
    }
    return data;
  }

  async function forceSync(body) {
    const url = body.url;
    if (!url) return { ok: false, error: "Chưa cấu hình địa chỉ đồng bộ (Admin ▸ Cài đặt ▸ sync_url)." };
    const { data } = await client().auth.getSession();
    const token = data && data.session && data.session.access_token;
    try {
      const r = await fetch(url, { method: "POST", body: JSON.stringify({ action: "sync", kind: body.kind, token }), redirect: "follow" });
      return await r.json();
    } catch (e) { return { ok: false, error: "Không gọi được Apps Script đồng bộ: " + e.message }; }
  }

  const ROUTES = {
    meta: async b => {
      const pm = await loadPublicMeta(); if (!pm.ok) return pm;
      const { data } = await client().auth.getSession();
      if (!data || !data.session) return Object.assign({ public: true }, pm);
      const m = await rpc("pt_meta");
      return m.ok ? Object.assign({}, pm, m, { stores: m.stores }) : Object.assign({ public: true }, pm);
    },
    login,
    logout: async () => { await client().auth.signOut({ scope: "local" }); return { ok: true }; },
    session: () => rpc("pt_session"),
    change_password: changePassword,
    list: b => rpc("pt_list", { scope: b.scope || "mine", since: b.since || null }),
    submit: b => rpc("pt_submit", { p: b.payload }),
    backdate: b => rpc("pt_hr_backdate", { p: b.payload }),
    update: b => rpc("pt_change", { ticket_id: b.row, days: b.days, reason: b.reason }),
    cancel: b => rpc("pt_cancel", { ticket_id: b.row, reason: b.reason }),
    decide: b => rpc("pt_decide", { ticket_id: b.row, accept: !!b.accept, note: b.note || null }),
    ticket_log: b => rpc("pt_ticket_log", { ticket_id: b.row }),
    ft_open: b => rpc("pt_ft_open", { ticket_id: b.row }),
    hc_page: b => rpc("pt_hc_page", { y: b.year || null }),
    hc_store: b => rpc("pt_hc_store", { store: b.store, y: b.year || null }),
    hc_upload: b => rpc("pt_hc_upload", { p: b.payload }),
    hc_upload_delete: b => rpc("pt_hc_upload_delete", { upload: b.id }),
    hc_map: b => rpc("pt_hc_map", { p: b.payload }),
    forgot: b => rpc("pt_forgot", { p: b.payload }),
    admin_resets: () => rpc("pt_admin_resets"),
    admin_reset_done: b => rpc("pt_admin_reset_done", { profile_id: b.id, how: b.how }),
    ta_shifts: () => rpc("pt_ta_shifts"),
    ta_candidates: () => rpc("pt_ta_candidates"),
    ta_save: b => rpc("pt_ta_save", { ticket_id: b.id, msnv: b.msnv, add_dates: b.add || [], remove_dates: b.remove || [] }),
    ta_person: b => rpc("pt_ta_person", { msnv: b.msnv }),
    ta_assign_many: b => rpc("pt_ta_assign_many", { msnv: b.msnv, items: b.items }),
    dash_data: () => rpc("pt_dash"),
    inbox: b => rpc("pt_inbox", { lim: b.limit || 60 }),
    inbox_read: b => rpc("pt_inbox_read", { ids: b.ids || null }),
    counts: () => rpc("pt_counts"),
    admin_data: () => rpc("pt_admin_data"),
    admin_profile: b => rpc("pt_admin_profile_save", { p: b.payload }),
    admin_resp_save: b => rpc("pt_admin_resp_save", { p: b.payload }),
    admin_resp_delete: b => rpc("pt_admin_resp_delete", { rid: b.id }),
    admin_event: b => rpc("pt_admin_event_save", { p: b.payload }),
    sp_events: () => rpc("pt_sp_events"),
    sp_positions: b => rpc("pt_sp_positions_save", { list: b.list }),
    admin_reason: b => rpc("pt_admin_reason_save", { p: b.payload }),
    admin_setting: b => rpc("pt_admin_setting_save", { k: b.key, v: b.value }),
    admin_user: async b => {
      if ((b.payload || {}).action === "reset") { const p = await rpc("pt_pin_permit", { who: b.payload.id }); if (!p.ok) return p; }
      return edge("admin-users", b.payload);
    },
    force_sync: forceSync,
    // ---- Phase 2: timesheet (chấm công) + payroll
    att_periods: () => rpc("pt_att_periods"),
    att_batches: b => rpc("pt_att_batches", { month: b.month, half: b.half }),
    att_shifts: b => rpc("pt_att_shifts", { month: b.month, half: b.half }),
    att_batch: b => rpc("pt_att_batch", { batch: b.id }),
    att_line: b => rpc("pt_att_line_save", { p: b.payload }),
    att_send: b => rpc("pt_att_send", { month: b.month, half: b.half, batch: b.id || null }),
    att_return: b => rpc("pt_att_return", { batch: b.id, reason: b.reason || "", lines: b.lines || [] }),
    att_take: b => rpc("pt_att_take", { batch: b.id }),
    att_verify: b => rpc("pt_att_verify", { batch: b.id, disputes: b.disputes || [] }),
    att_late: b => rpc("pt_att_late", { line: b.line, agree: !!b.agree, note: b.note || "" }),
    att_submit: b => rpc("pt_att_submit", { batch: b.id }),
    att_preview: b => rpc("pt_att_preview", { batch: b.id }),
    att_decide: b => rpc("pt_att_decide", { batch: b.id, p: b.payload }),
    att_reopen: b => rpc("pt_att_reopen", { batch: b.id, reason: b.reason || "" }),
    att_people: b => rpc("pt_att_people", { month: b.month }),
    att_admin: () => rpc("pt_att_admin"),
    att_setting: b => rpc("pt_att_setting_save", { k: b.key, v: b.value }),
    att_machine: b => rpc("pt_att_machine_save", { machine: b.id, p: b.payload }),
    att_rebuild: b => rpc("pt_att_rebuild", { month: b.month, half: b.half }),
    att_upload_begin: b => rpc("pt_att_upload_begin", { p: b.payload }),
    att_upload_rows: b => rpc("pt_att_upload_rows", { upload: b.id, rows: b.rows }),
    att_upload_finish: b => rpc("pt_att_upload_finish", { upload: b.id }),
    pay_rate: b => rpc("pt_pay_rate_save", { p: b.payload }),
    pay_rate_delete: b => rpc("pt_pay_rate_delete", { rid: b.id }),
    pay_mult: b => rpc("pt_pay_mult_save", { bucket: b.bucket, factor: b.factor }),
    pay_holiday: b => rpc("pt_holiday_save", { p: b.payload }),
    pay_cycle: b => rpc("pt_pay_cycle_save", { p: b.payload }),
    pay_cycles: () => rpc("pt_pay_cycles"),
    export_check: b => rpc("pt_att_export_check", { cycle: b.id }),
    export_url_save: b => rpc("pt_att_export_url_save", { url: b.url || "" }),
    // the payroll Excel is built by an Apps Script web app (full CCCD / bank details never reach Supabase or this site's data)
    export_file: async b => {
      if (!b.url) return { ok: false, error: "Chưa cấu hình Apps Script xuất Excel (Chấm công ▸ Cài đặt lương ▸ Cài đặt)." };
      const { data } = await client().auth.getSession();
      const token = data && data.session && data.session.access_token;
      try {
        const r = await fetch(b.url, { method: "POST", body: JSON.stringify({ action: "export", token, cycle: b.id, version: b.version }), redirect: "follow" });
        return await r.json();
      } catch (e) { return { ok: false, error: "Không gọi được Apps Script xuất Excel: " + e.message }; }
    }
  };

  async function call(body) {
    const fn = ROUTES[body.action];
    if (!fn) return { ok: false, error: "Không rõ thao tác: " + body.action };
    try { return await fn(body); }
    catch (e) { return { ok: false, error: e && e.message ? tr(e.message) : "Không kết nối được máy chủ. Kiểm tra mạng và thử lại." }; }
  }
  window.PTR_API = { call };
})();
