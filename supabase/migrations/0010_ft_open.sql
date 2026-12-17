-- Full-time requests still being recruited (RRT Tracking – ACFC 2026 ▸ NEW MASTER, Hiring's Status = Processing),
-- shown on part-time tickets to HRBP / Manager / Admin / TA Lead / TA. Decisions: claude/parttime-v2-decisions.md § J (17/12/2026).
-- Safe to re-run. If 0002_logic.sql is re-run, re-run this file afterwards (it replaces ticket_json and pt_dash).

-- ---------------------------------------------------------------- data (replaced hourly by PtrSync.gs ▸ syncFullTime)
create table if not exists public.ft_open_requests (
  id             bigint generated always as identity primary key,
  store_id       bigint references public.stores(id) on delete set null,   -- null = store name not found in Store Info
  store_name     text not null,
  req_id         text,                -- not unique in NEW MASTER: one row = one headcount
  brand          text,
  region         text,
  position       text not null,
  job_level      text,
  hiring_type    text,
  req_date       date,
  open_date      date,
  std_close_date date,
  sla            text,
  pic            text,
  src_row        int,
  synced_at      timestamptz not null default now()
);
create index if not exists ft_open_store_idx on public.ft_open_requests (store_id);
alter table public.ft_open_requests enable row level security;
revoke all on public.ft_open_requests from anon, authenticated;
grant select, insert, update, delete on public.ft_open_requests to service_role;

-- count at the moment the part-time ticket was submitted (null = imported from RRT / created before this feature)
alter table public.tickets add column if not exists ft_at_submit int;

-- ---------------------------------------------------------------- helpers
create or replace function private.ft_viewer() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_role('admin','manager','hrbp','ta_lead','ta') $$;

-- stores a ticket covers: its own store, or every store of an audit pool
create or replace function private.ft_store_ids(t public.tickets) returns bigint[]
language sql stable security definer set search_path = '' as $$
  select case when t.store_id is not null then array[t.store_id]
              else coalesce((select array_agg(store_id) from public.ticket_stores where ticket_id = t.id), '{}') end $$;

create or replace function private.ft_is_late(f public.ft_open_requests) returns boolean
language sql stable set search_path = '' as $$
  select lower(coalesce(f.sla, '')) = 'late' or (f.std_close_date is not null and f.std_close_date < private.today()) $$;

-- live summary for one ticket: {n, late}
create or replace function private.ft_summary(t public.tickets) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('n', count(*), 'late', count(*) filter (where private.ft_is_late(f)))
    from public.ft_open_requests f where f.store_id = any(private.ft_store_ids(t)) $$;

-- ---------------------------------------------------------------- snapshot at submission
create or replace function private.ft_snapshot_ticket() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.legacy_code is null then
    new.ft_at_submit := case when new.store_id is not null
      then (select count(*) from public.ft_open_requests where store_id = new.store_id) else 0 end;   -- audit pool: summed per store below
  end if;
  return new;
end $$;
drop trigger if exists tickets_ft_snapshot on public.tickets;
create trigger tickets_ft_snapshot before insert on public.tickets for each row execute function private.ft_snapshot_ticket();

create or replace function private.ft_snapshot_pool() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.tickets t
     set ft_at_submit = coalesce(t.ft_at_submit, 0) + (select count(*) from public.ft_open_requests where store_id = new.store_id)
   where t.id = new.ticket_id and t.legacy_code is null and t.created_at = now();   -- same transaction as the ticket insert
  return null;
end $$;
drop trigger if exists ticket_stores_ft_snapshot on public.ticket_stores;
create trigger ticket_stores_ft_snapshot after insert on public.ticket_stores for each row execute function private.ft_snapshot_pool();

-- ---------------------------------------------------------------- sync entry point (service role only)
-- rows: [{store, src_row, req_id, brand, region, position, job_level, hiring_type, req_date, open_date, std_close_date, sla, pic}]
create or replace function public.pt_ft_replace(rows jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare n int; m int; miss jsonb;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'not allowed'; end if;
  if jsonb_typeof(rows) <> 'array' then raise exception 'rows must be an array'; end if;
  delete from public.ft_open_requests where true;
  insert into public.ft_open_requests (store_id, store_name, req_id, brand, region, position, job_level, hiring_type,
                                       req_date, open_date, std_close_date, sla, pic, src_row)
  select s.id, x.nm, nullif(btrim(r->>'req_id'),''), nullif(btrim(r->>'brand'),''), nullif(btrim(r->>'region'),''),
         coalesce(nullif(btrim(r->>'position'),''), '(không rõ vị trí)'), nullif(btrim(r->>'job_level'),''), nullif(btrim(r->>'hiring_type'),''),
         nullif(r->>'req_date','')::date, nullif(r->>'open_date','')::date, nullif(r->>'std_close_date','')::date,
         nullif(btrim(r->>'sla'),''), nullif(btrim(r->>'pic'),''), nullif(r->>'src_row','')::int
    from jsonb_array_elements(rows) r
    cross join lateral (select regexp_replace(upper(btrim(r->>'store')), '\s+', ' ', 'g') as nm) x
    left join public.stores s on s.name = x.nm
   where coalesce(btrim(r->>'store'), '') <> '';
  select count(*), count(store_id) into n, m from public.ft_open_requests;
  select coalesce(jsonb_agg(distinct store_name), '[]') into miss from public.ft_open_requests where store_id is null;
  return jsonb_build_object('ok', true, 'rows', n, 'matched', m, 'unmatched', miss);
end $$;
revoke all on function public.pt_ft_replace(jsonb) from public, anon, authenticated;
grant execute on function public.pt_ft_replace(jsonb) to service_role;

-- ---------------------------------------------------------------- the list behind the chip
create or replace function public.pt_ft_open(ticket_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_variable
declare me public.profiles := private.me(); t public.tickets; today date := private.today();
begin
  if not private.ft_viewer() then perform private.fail('Không có quyền xem tuyển dụng full-time.'); end if;
  select * into t from public.tickets where id = ticket_id;
  if t.id is null or not private.can_see(t) then perform private.fail('Không tìm thấy yêu cầu này.'); end if;
  return jsonb_build_object('ok', true, 'atSubmit', t.ft_at_submit,
    'synced', (select to_char(max(finished_at) at time zone 'Asia/Ho_Chi_Minh', 'DD/MM HH24:MI') from public.sync_runs where kind = 'fulltime' and ok),
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
        'store', s.name, 'position', f.position, 'level', f.job_level, 'type', f.hiring_type,
        'open', to_char(f.open_date, 'DD/MM/YYYY'), 'days', case when f.open_date is not null then today - f.open_date end,
        'close', to_char(f.std_close_date, 'DD/MM/YYYY'), 'sla', f.sla, 'late', private.ft_is_late(f), 'pic', f.pic)
        order by private.ft_is_late(f) desc, f.open_date nulls last, s.name, f.position)
      from public.ft_open_requests f join public.stores s on s.id = f.store_id
     where f.store_id = any(private.ft_store_ids(t))), '[]'));
end $$;
revoke all on function public.pt_ft_open(bigint) from public, anon;
grant execute on function public.pt_ft_open(bigint) to authenticated;

-- ---------------------------------------------------------------- ticket_json (0002) + ft / ftAt for HR roles only
create or replace function private.ticket_json(t public.tickets, today date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'row', t.id, 'id', t.id, 'code', t.code, 'type', t.type, 'state', t.status, 'valid', 'OK',
    'brand', t.brand_code, 'city', t.city, 'region', t.region, 'store', private.store_label(t),
    'stores', case when t.type = 'audit' then (select coalesce(jsonb_agg(s.name order by s.name), '[]') from public.ticket_stores ts join public.stores s on s.id = ts.store_id where ts.ticket_id = t.id) else '[]'::jsonb end,
    'start', private.hhmm(t.shift_start), 'end', private.hhmm(t.shift_end), 'position', t.position,
    'event', (select name from public.events where id = t.event_id),
    'reason', t.reason, 'note', t.note, 'by', t.requester_label, 'urgent', t.urgent, 'urgentReason', t.urgent_reason,
    'backdate', t.backdate, 'backdateRef', t.backdate_ref,
    'decisionNote', t.decision_note, 'cancelReason', t.cancel_reason,
    'decidedBy', (select display_name from public.profiles where id = t.decided_by),
    'firstRequest', to_char(t.created_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI'),
    'lastUpdate', to_char(t.updated_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI'),
    'days', coalesce((select jsonb_object_agg(work_date::text, headcount) from public.ticket_days where ticket_id = t.id and headcount > 0), '{}'),
    'requested', coalesce((select jsonb_object_agg(work_date::text, requested) from public.ticket_days where ticket_id = t.id), '{}'),
    'urgentDays', coalesce((select jsonb_agg(work_date order by work_date) from public.ticket_days where ticket_id = t.id and urgent), '[]'),
    'upcoming', (select count(*) from public.ticket_days where ticket_id = t.id and headcount > 0 and work_date >= today and t.status in ('pending','approved')),
    'mine', private.can_assign(t), 'owner', private.owner_names(t))
  || case when private.ft_viewer() then jsonb_build_object('ft', private.ft_summary(t), 'ftAt', t.ft_at_submit) else '{}'::jsonb end $$;

-- ---------------------------------------------------------------- pt_dash (0002) + full-time figures for the tile
create or replace function public.pt_dash() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin
  if me.role not in ('admin','manager','hrbp','ta_lead','ta') then perform private.fail('Không có quyền xem Dashboard.'); end if;
  return (
    with base as (
      select s.work_date, t.id, t.code, t.type::text ttype, d.urgent,
             coalesce(st.brand_code, 'AUD') brand, t.city, private.store_label(t) store,
             private.hhmm(t.shift_start) || '-' || private.hhmm(t.shift_end) shift,
             count(*) filter (where s.status = 'filled') f, count(*) filter (where s.status = 'open') o, count(*) filter (where s.status = 'cancelled') c
        from public.slots s join public.tickets t on t.id = s.ticket_id
        join public.ticket_days d on d.ticket_id = s.ticket_id and d.work_date = s.work_date
        left join public.stores st on st.id = t.store_id
       where private.can_see(t)
       group by 1,2,3,4,5,6,7,8,9),
    dims as (select array_agg(distinct brand) b, array_agg(distinct city) ci, array_agg(distinct store) st, array_agg(distinct shift) sh, array_agg(distinct code) co, array_agg(distinct ttype) ty from base),
    ftc as (select t.code, (private.ft_summary(t)->>'n')::int n
              from public.tickets t where t.id in (select distinct id from base))
    select jsonb_build_object('ok', true, 'generated', to_char(now() at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI'), 'today', private.today(),
      'brands', to_jsonb(coalesce(dims.b,'{}')), 'cities', to_jsonb(coalesce(dims.ci,'{}')), 'stores', to_jsonb(coalesce(dims.st,'{}')),
      'shifts', to_jsonb(coalesce(dims.sh,'{}')), 'codes', to_jsonb(coalesce(dims.co,'{}')), 'types', to_jsonb(coalesce(dims.ty,'{}')),
      'rows', coalesce((select jsonb_agg(jsonb_build_array(b.work_date, array_position(dims.b, b.brand) - 1, array_position(dims.ci, b.city) - 1,
                         array_position(dims.st, b.store) - 1, array_position(dims.sh, b.shift) - 1, array_position(dims.co, b.code) - 1,
                         b.f, b.o, b.c, array_position(dims.ty, b.ttype) - 1, case when b.urgent then 1 else 0 end) order by b.work_date) from base b), '[]'),
      'pending', (select count(*) from public.tickets t where t.status = 'pending' and private.can_see(t)),
      'ftCodes', coalesce((select jsonb_object_agg(code, n) from ftc where n > 0), '{}'),
      'ftTotal', (select count(*) from public.ft_open_requests),
      'ftLate', (select count(*) from public.ft_open_requests f where private.ft_is_late(f)),
      'ftStores', (select count(distinct store_id) from public.ft_open_requests),
      'ftSynced', (select to_char(max(finished_at) at time zone 'Asia/Ho_Chi_Minh', 'DD/MM HH24:MI') from public.sync_runs where kind = 'fulltime' and ok))
    from dims);
end $$;

-- ---------------------------------------------------------------- mirror: count at submission (new last column)
create or replace view public.mirror_slots with (security_invoker = true) as
select t.code as ticket_code, t.id as ticket_id, t.type::text as ticket_type, t.status::text as ticket_status,
       to_char(t.created_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') as request_date,
       to_char(t.updated_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') as last_update,
       coalesce(t.legacy_code, t.code) as request_code,
       coalesce(s.legacy_id, t.code || '_' || to_char(s.work_date, 'YYYYMMDD') || '_' || lpad(s.seq::text, 2, '0')) as request_id,
       t.brand_code as brand, st.brand_code as store_brand, t.city, t.region,
       coalesce(st.name, 'AUDIT POOL ' || t.city) as store,
       (select string_agg(x.name, '; ' order by x.name) from public.ticket_stores ts join public.stores x on x.id = ts.store_id where ts.ticket_id = t.id) as pool_stores,
       to_char(t.shift_start, 'HH24:MI') as std_start, to_char(t.shift_end, 'HH24:MI') as std_end,
       s.work_date, s.seq, s.status::text as slot_status, t.position, ev.name as event_name,
       t.reason, t.note, d.urgent, t.urgent_reason, t.backdate, t.backdate_ref, t.requester_label,
       a.msnv, p.full_name, p.phone,
       to_char(a.assigned_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') as assigned_time, a.assigned_by_name as ta_incharge,
       s.cancel_reason, t.ft_at_submit
  from public.slots s
  join public.tickets t on t.id = s.ticket_id
  join public.ticket_days d on d.ticket_id = s.ticket_id and d.work_date = s.work_date
  left join public.stores st on st.id = t.store_id
  left join public.events ev on ev.id = t.event_id
  left join public.assignments a on a.slot_id = s.id and a.released_at is null
  left join public.people p on p.msnv = a.msnv;
revoke all on public.mirror_slots from anon, authenticated;
grant select on public.mirror_slots to service_role;

revoke all on schema private from public, anon, authenticated;
