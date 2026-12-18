-- 0015: day-cap message, as agreed 18/12: one sentence, no suggestion to split the request.
-- Safe to re-run. Replaces private.check_days_cap from 0011 (re-run this after 0011).
create or replace function private.check_days_cap(p jsonb) returns void
language plpgsql stable security definer set search_path = '' as $$
declare cap int := coalesce((private.setting('max_days_per_ticket','15'))::int, 15); n int;
begin
  if jsonb_typeof(p->'days') <> 'object' then return; end if;
  select count(*) into n from jsonb_each_text(p->'days') where value ~ '^\d+$' and value::int > 0;
  if n > cap then
    perform private.fail(format('Cửa hàng chỉ được chọn tối đa %s ngày cho mỗi yêu cầu.', cap));
  end if;
end $$;
