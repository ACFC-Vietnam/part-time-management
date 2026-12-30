-- 0031: full-time headcount per store: yearly plan + monthly actual (Excel, read in the browser; only counts are sent), new hires from NEW MASTER.
-- Needs 0010, 0014, 0020 (private.fold). Safe to re-run. Names, MSNV and sales figures are never stored.
create table if not exists public.hc_uploads (
  id          bigint generated always as identity primary key,
  kind        text not null check (kind in ('plan','actual')),
  year        int,                                  -- plan
  as_of       date,                                 -- actual: last day of the data
  file_name   text not null default '',
  stores      int not null default 0,
  total       int not null default 0,
  uploaded_by uuid references public.profiles(id),
  by_name     text,
  at          timestamptz not null default now(),
  check ((kind = 'plan') = (year is not null)), check ((kind = 'actual') = (as_of is not null))
);
create unique index if not exists hc_uploads_plan_uq on public.hc_uploads (year) where kind = 'plan';
create unique index if not exists hc_uploads_actual_uq on public.hc_uploads (as_of) where kind = 'actual';
create table if not exists public.hc_rows (
  upload_id  bigint not null references public.hc_uploads(id) on delete cascade,
  skey       text not null,                         -- private.hc_key(store name)
  store_name text not null,
  brand      text, status text, open_date date,     -- plan only
  position   text not null default '',              -- '' = store total only
  n          int not null check (n between 0 and 999),
  primary key (upload_id, skey, position)
);
create index if not exists hc_rows_skey_idx on public.hc_rows (skey, upload_id);
create table if not exists public.hc_map (           -- names that differ from Store Info
  skey     text primary key,
  store_id bigint references public.stores(id) on delete cascade,   -- null = not a store, ignore
  by_name  text, at timestamptz not null default now()
);
create table if not exists public.hc_hired (         -- NEW MASTER: Onboarded / Transfer (done), Accept Offer (accept); replaced at each sync
  id bigint generated always as identity primary key,
  skey text not null, store_name text not null, position text not null, kind text not null check (kind in ('done','accept')), on_date date
);
create index if not exists hc_hired_skey_idx on public.hc_hired (skey);
alter table public.hc_uploads enable row level security;
alter table public.hc_rows enable row level security;
alter table public.hc_map enable row level security;
alter table public.hc_hired enable row level security;
revoke all on public.hc_uploads, public.hc_rows, public.hc_map, public.hc_hired from anon, authenticated;
grant select, insert, update, delete on public.hc_uploads, public.hc_rows, public.hc_map, public.hc_hired to service_role;

-- store name → key: no accents, single spaces, without the " - CS" that marks cashiers in the C&B file
create or replace function private.hc_key(s text) returns text
language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(upper(private.fold(replace(normalize(coalesce(s, ''), NFC), chr(160), ' '))), '\s*-\s*CS$', '')) $$;

create or replace function private.hc_pos(s text) returns text
language sql immutable set search_path = '' as $$
  select case k when '' then '' when 'sales associate' then 'Sales Associate' when 'sales associate cum cashier' then 'Sales Associate' when 'sales supervisor' then 'Sales Supervisor'
    when 'assistant store manager' then 'Assistant Store Manager' when 'store manager' then 'Store Manager' when 'area store manager' then 'Store Manager'
    when 'district supervisor' then 'District Supervisor' when 'vm in-store' then 'VM In-Store' when 'vm instore' then 'VM In-Store' when 'area vm instore' then 'VM In-Store'
    when 'trainer in-store' then 'Trainer in store' when 'trainer in store' then 'Trainer in store' when 'area trainer' then 'Trainer in store' when 'trainer leader in store' then 'Trainer in store'
    when 'cashier' then 'Cashier' when 'stock room' then 'Stock Room' when 'optician' then 'Optician' when 'optician trainer' then 'Optician Trainer'
    else btrim(s) end
  from (select regexp_replace(private.fold(replace(normalize(coalesce(s, ''), NFC), chr(160), ' ')), '^[a-z]{2,3} - ', '') k) x $$;

create or replace function private.hc_viewer() returns boolean
language sql stable security definer set search_path = '' as $$ select private.is_role('admin','manager','hrbp','ta_lead') $$;

-- every name in the files that means this store
create or replace function private.hc_keys(sid bigint) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(k), '{}') from (
    select private.hc_key(name) k from public.stores where id = sid and not exists (select 1 from public.hc_map m where m.skey = private.hc_key(name) and m.store_id is distinct from sid)
    union select skey from public.hc_map where store_id = sid) x $$;

create or replace function private.hc_plan_id(y int) returns bigint
language sql stable security definer set search_path = '' as $$ select id from public.hc_uploads where kind = 'plan' and year = y $$;
create or replace function private.hc_actual_id() returns bigint
language sql stable security definer set search_path = '' as $$ select id from public.hc_uploads where kind = 'actual' and as_of <= private.today() order by as_of desc limit 1 $$;

-- plan / actual / hired after the actual file / accepted offers / still recruiting, for one store. null = no figure in the file
create or replace function private.hc_store_json(sid bigint, y int) returns jsonb
language sql stable security definer set search_path = '' as $$
  with k as (select private.hc_keys(sid) ks), a as (select id, as_of from public.hc_uploads where id = private.hc_actual_id())
  select jsonb_build_object('year', y, 'asOf', (select to_char(as_of, 'DD/MM/YYYY') from a),
    'plan', (select sum(r.n) from public.hc_rows r, k where r.upload_id = private.hc_plan_id(y) and r.skey = any(k.ks)),
    'actual', (select sum(r.n) from public.hc_rows r, k where r.upload_id = (select id from a) and r.skey = any(k.ks)),
    'done', (select count(*) from public.hc_hired h, k where h.kind = 'done' and h.skey = any(k.ks) and h.on_date > (select as_of from a) and h.on_date <= private.today()),
    'accept', (select count(*) from public.hc_hired h, k where h.skey = any(k.ks) and (h.kind = 'accept' or h.on_date > private.today())),
    'open', (select count(*) from public.ft_open_requests f where f.store_id = sid)) $$;

create or replace function private.hc_uploader() returns public.profiles
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin
  if me.role::text not in ('admin','manager','hrbp','ta_lead','cb_lead','cb') then perform private.fail('Bạn không có quyền tải headcount.'); end if;
  return me;
end $$;

-- p = {kind: "plan", year} | {kind: "actual", asOf: "YYYY-MM-DD"}, file, rows: [[store, brand, status, openDate, position, n], …]
create or replace function public.pt_hc_upload(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.hc_uploader(); k text := p->>'kind'; y int; d date; uid bigint; ns int; tot int;
begin
  if k not in ('plan','actual') or jsonb_typeof(p->'rows') is distinct from 'array' then perform private.fail('Dữ liệu không hợp lệ.'); end if;
  if jsonb_array_length(p->'rows') = 0 then perform private.fail('File không có dòng headcount nào.'); end if;
  if jsonb_array_length(p->'rows') > 8000 then perform private.fail('File quá lớn (tối đa 8000 dòng cửa hàng × vị trí).'); end if;
  if k = 'plan' then
    y := nullif(p->>'year', '')::int;
    if y is null or y not between 2025 and 2040 then perform private.fail('Năm kế hoạch không hợp lệ.'); end if;
    delete from public.hc_uploads where kind = 'plan' and year = y;
  else
    d := nullif(p->>'asOf', '')::date;
    if d is null or d > private.today() or d < private.today() - 400 then perform private.fail('Ngày chốt số liệu không hợp lệ.'); end if;
    delete from public.hc_uploads where kind = 'actual' and as_of = d;
  end if;
  insert into public.hc_uploads (kind, year, as_of, file_name, uploaded_by, by_name)
  values (k, y, d, left(coalesce(p->>'file', ''), 200), me.id, me.display_name) returning id into uid;
  insert into public.hc_rows (upload_id, skey, store_name, brand, status, open_date, position, n)
  select uid, private.hc_key(r->>0), min(btrim(regexp_replace(replace(r->>0, chr(160), ' '), '\s*-\s*CS\s*$', '', 'i'))), max(nullif(btrim(r->>1), '')), max(nullif(btrim(r->>2), '')), max(nullif(r->>3, '')::date),
         private.hc_pos(r->>4), sum((r->>5)::int)
    from jsonb_array_elements(p->'rows') r where private.hc_key(r->>0) <> '' group by private.hc_key(r->>0), private.hc_pos(r->>4);
  select count(distinct skey), sum(n) into ns, tot from public.hc_rows where upload_id = uid;
  if coalesce(ns, 0) = 0 then perform private.fail('File không có cửa hàng nào.'); end if;
  update public.hc_uploads set stores = ns, total = tot where id = uid;
  return jsonb_build_object('ok', true, 'id', uid, 'stores', ns, 'total', tot);
end $$;

create or replace function public.pt_hc_upload_delete(upload bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.hc_uploader();
begin
  delete from public.hc_uploads where id = upload and (uploaded_by = me.id or me.role = 'admin');
  if not found then perform private.fail('Chỉ người tải hoặc Admin mới xóa được.'); end if;
  return jsonb_build_object('ok', true);
end $$;

-- p = {key, store: "<store name>"} | {key, skip: true} (not a store) | {key, clear: true}
create or replace function public.pt_hc_map(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); sid bigint; k text := p->>'key';
begin
  if me.role::text not in ('admin','manager','hrbp','ta_lead') then perform private.fail('Bạn không có quyền ghép cửa hàng.'); end if;
  if coalesce(k, '') = '' then perform private.fail('Thiếu tên cửa hàng.'); end if;
  if coalesce((p->>'clear')::boolean, false) then delete from public.hc_map where skey = k; return jsonb_build_object('ok', true); end if;
  if not coalesce((p->>'skip')::boolean, false) then
    select id into sid from public.stores where name = p->>'store';
    if sid is null then perform private.fail('Chọn cửa hàng trong danh sách.'); end if;
  end if;
  insert into public.hc_map (skey, store_id, by_name) values (k, sid, me.display_name)
  on conflict (skey) do update set store_id = excluded.store_id, by_name = excluded.by_name, at = now();
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.pt_hc_page(y int default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.hc_uploader(); yy int := coalesce(y, extract(year from private.today())::int); v boolean := private.hc_viewer();
begin
  return jsonb_build_object('ok', true, 'view', v, 'year', yy, 'today', private.today(), 'canMap', v,
    'uploads', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'year', year, 'asOf', as_of, 'file', file_name, 'stores', stores, 'total', total, 'by', by_name, 'at', at,
                 'mine', uploaded_by = me.id or me.role = 'admin') order by kind, coalesce(year, 0) desc, as_of desc) from public.hc_uploads), '[]'),
    'storeNames', (select coalesce(jsonb_agg(name order by name), '[]') from public.stores),
    'maps', coalesce((select jsonb_agg(jsonb_build_object('key', m.skey, 'store', s.name, 'by', m.by_name) order by m.skey) from public.hc_map m left join public.stores s on s.id = m.store_id), '[]'),
    -- names nobody has matched yet; planned new stores wait until the store exists in Store Info
    'unmatched', coalesce((
      select jsonb_agg(jsonb_build_object('key', x.skey, 'name', x.nm, 'src', x.src, 'n', x.n, 'isNew', x.is_new, 'openDate', x.od) order by x.is_new, x.nm) from (
        select q.skey, min(q.nm) nm, jsonb_agg(distinct q.src) src, max(q.n) n, min(q.od) od, bool_and(q.is_new) is_new from (
          select r.skey, min(r.store_name) nm, case when u.kind = 'plan' then 'plan' else 'actual' end src, sum(r.n)::int n, min(r.open_date) od,
                 bool_or(u.kind = 'plan' and private.fold(r.status) = 'new store') is_new
            from public.hc_rows r join public.hc_uploads u on u.id = r.upload_id
           where u.id = private.hc_actual_id() or (u.kind = 'plan' and u.year >= extract(year from private.today())) group by r.skey, u.id, u.kind
          union all select h.skey, min(h.store_name), 'hired', count(*)::int, null, false from public.hc_hired h group by h.skey) q
         group by q.skey) x
       where not exists (select 1 from public.hc_map m where m.skey = x.skey) and x.skey <> all (array(select private.hc_key(s.name) from public.stores s))), '[]'),
    'rows', case when v then coalesce((
      select jsonb_agg(j order by j->>'store') from (
        select jsonb_build_object('id', s.id, 'store', s.name, 'brand', s.brand_code, 'city', s.city, 'region', s.region) || private.hc_store_json(s.id, yy) j
          from public.stores s where coalesce(s.status, '') !~* '^closed') z
       where j->>'plan' is not null or j->>'actual' is not null or (j->>'done')::int + (j->>'accept')::int + (j->>'open')::int > 0), '[]') else '[]'::jsonb end);
end $$;

-- by position, for one store
create or replace function public.pt_hc_store(store bigint, y int default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); yy int := coalesce(y, extract(year from private.today())::int); ks text[] := private.hc_keys(store); aid bigint := private.hc_actual_id(); d date;
begin
  if not private.hc_viewer() then perform private.fail('Không có quyền xem headcount.'); end if;
  select as_of into d from public.hc_uploads where id = aid;
  return jsonb_build_object('ok', true, 'store', (select name from public.stores where id = pt_hc_store.store), 'sum', private.hc_store_json(store, yy),
    'positions', coalesce((select jsonb_agg(jsonb_build_object('pos', pos, 'plan', pl, 'actual', ac, 'done', dn, 'accept', ap, 'open', op) order by pl desc nulls last, ac desc nulls last, pos) from (
      select pos, sum(pl) pl, sum(ac) ac, coalesce(sum(dn), 0) dn, coalesce(sum(ap), 0) ap, coalesce(sum(op), 0) op from (
        select position pos, n pl, null::int ac, null::int dn, null::int ap, null::int op from public.hc_rows where upload_id = private.hc_plan_id(yy) and skey = any(ks)
        union all select position, null, n, null, null, null from public.hc_rows where upload_id = aid and skey = any(ks)
        union all select position, null, null, 1, null, null from public.hc_hired where kind = 'done' and skey = any(ks) and on_date > d and on_date <= private.today()
        union all select position, null, null, null, 1, null from public.hc_hired where skey = any(ks) and (kind = 'accept' or on_date > private.today())
        union all select private.hc_pos(position), null, null, null, null, 1 from public.ft_open_requests f where f.store_id = pt_hc_store.store) u group by pos) t), '[]'));
end $$;

-- service role (Apps Script, with the full-time sync): rows = [{store, position, kind, on_date}]
create or replace function public.pt_hc_hired_replace(rows jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare n int;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'not allowed'; end if;
  if jsonb_typeof(rows) <> 'array' then raise exception 'rows must be an array'; end if;
  delete from public.hc_hired where true;
  insert into public.hc_hired (skey, store_name, position, kind, on_date)
  select private.hc_key(r->>'store'), btrim(r->>'store'), private.hc_pos(r->>'position'), r->>'kind', nullif(r->>'on_date', '')::date
    from jsonb_array_elements(rows) r where private.hc_key(r->>'store') <> '';
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'rows', n);
end $$;
grant execute on function private.hc_key(text), private.hc_pos(text) to service_role;
revoke all on function public.pt_hc_hired_replace(jsonb) from public, anon, authenticated;
grant execute on function public.pt_hc_hired_replace(jsonb) to service_role;
revoke all on function public.pt_hc_upload(jsonb), public.pt_hc_upload_delete(bigint), public.pt_hc_map(jsonb), public.pt_hc_page(int), public.pt_hc_store(bigint, int) from public, anon;
grant execute on function public.pt_hc_upload(jsonb), public.pt_hc_upload_delete(bigint), public.pt_hc_map(jsonb), public.pt_hc_page(int), public.pt_hc_store(bigint, int) to authenticated;

-- ---------------------------------------------------------------- ticket_json (0014) + hc for HRBP, Manager, Admin, TA Lead; store requests only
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
  || case when private.ft_viewer() then jsonb_build_object('ft', private.ft_summary(t), 'ftAt', t.ft_at_submit) else '{}'::jsonb end
  || case when private.usage_viewer() then jsonb_build_object('use', private.store_month_usage(t)) else '{}'::jsonb end
  || case when t.type = 'store' and private.hc_viewer() then jsonb_build_object('storeId', t.store_id, 'hc', private.hc_store_json(t.store_id, extract(year from today)::int)) else '{}'::jsonb end $$;
revoke all on schema private from public, anon, authenticated;
