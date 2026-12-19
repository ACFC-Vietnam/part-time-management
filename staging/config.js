// STAGING — test site for Part-time Request 2.0 Phase 2. Points at the TEST Supabase project (acfc-parttime-test),
// never at live data. Public values only; never put a secret key here.
window.PTR_CONFIG = {
  SUPABASE_URL: "https://zjxgbfxdfngtgwckauoj.supabase.co",
  SUPABASE_KEY: "sb_publishable_SE0IHRR5TVsHAVFA7BKA2w_1zv8l8Jr",   // publishable key: safe to be public
  LOGIN_DOMAIN: "pt.acfc.internal",
  HR_CONTACT: "HR Communication · hrcommunication@acfc.com.vn",
  POLL_SECONDS: 60,
  STAGING: true,
  STORAGE_PREFIX: "stg."   // own browser storage names, so the live site's sign-in on the same domain is never read here
};
