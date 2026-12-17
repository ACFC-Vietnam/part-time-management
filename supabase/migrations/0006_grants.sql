-- Final permission pass (safe to re-run). Works whether or not "Automatically expose new tables" was on.
-- Website users (anon/authenticated) reach data only through the pt_* functions; the sync uses service_role.
revoke all on all tables in schema public from anon, authenticated;
grant select on public.profiles to authenticated;

grant usage on schema public to service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated, service_role;
grant execute on function public.pt_public_meta() to anon;
revoke execute on function public.pt_import_rrt(jsonb, boolean) from authenticated;
revoke execute on function public.pt_sync_whoami(uuid) from authenticated;

revoke all on schema private from public, anon, authenticated;

-- future objects created by postgres in public start closed
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;

-- 0010: the full-time sync entry point stays service-role only (no-op before 0010 is applied)
do $$ begin
  if to_regprocedure('public.pt_ft_replace(jsonb)') is not null then
    revoke execute on function public.pt_ft_replace(jsonb) from authenticated;
  end if;
end $$;

-- 0012: the sign-in screen's "Quên mã PIN / mật khẩu" must stay callable before login (no-op before 0012 is applied)
do $$ begin
  if to_regprocedure('public.pt_forgot(jsonb)') is not null then
    grant execute on function public.pt_forgot(jsonb) to anon;
  end if;
end $$;
