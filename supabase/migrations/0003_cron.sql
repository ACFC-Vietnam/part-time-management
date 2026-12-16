-- Daily expiry of pending tickets at 00:05 Vietnam time (17:05 UTC). Supabase only (pg_cron).
create extension if not exists pg_cron;
select cron.schedule('ptr-expire-pending', '5 17 * * *', $$select private.expire_pending()$$);
