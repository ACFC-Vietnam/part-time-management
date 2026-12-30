-- 0021: scan uploads (decisions § O). Admin / TA Lead upload the machine export twice a month (1–15, 16–end).
-- The browser reads the xlsx and sends rows in chunks: [code, "YYYY-MM-DD", "HH:MM[:SS]", machine].
-- Uploading a period again replaces that period's scans and rebuilds every store-period that is not confirmed.
-- Needs 0020 (and 0022/0023 at run time for the build). Safe to re-run.

create table if not exists public.scan_uploads (
  id          bigint generated always as identity primary key,
  month       date not null check (extract(day from month) = 1),
  half        smallint not null check (half in (1,2)),
  file_name   text not null default '',
  status      text not null default 'loading' check (status in ('loading','ready','replaced','error')),
  rows_in     int not null default 0,
  rows_bad    int not null default 0,
  people      int not null default 0,
  unknown_codes jsonb not null default '[]',
  message     text,
  uploaded_by uuid references public.profiles(id),
  uploaded_by_name text,
  uploaded_at timestamptz not null default now(),
  built_at    timestamptz
);
create index if not exists scan_uploads_period_idx on public.scan_uploads (month, half, status);

create table if not exists public.scans (
  id         bigint generated always as identity primary key,
  upload_id  bigint not null references public.scan_uploads(id) on delete cascade,
  msnv       text not null,
  ts         timestamp not null,                    -- local time from the machine
  machine_id bigint references public.machines(id) on delete set null
);
create index if not exists scans_msnv_ts_idx on public.scans (msnv, ts);
create index if not exists scans_upload_idx on public.scans (upload_id);
alter table public.scan_uploads enable row level security;
alter table public.scans enable row level security;

create or replace function private.require_uploader() returns public.profiles
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin if me.role::text not in ('admin','ta_lead') then perform private.fail('Chỉ Admin hoặc TA Lead mới tải dữ liệu chấm công.'); end if; return me; end $$;

-- p = {month: "YYYY-MM", half: 1|2, file: "…"}
create or replace function public.pt_att_upload_begin(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_uploader(); m date; h smallint; uid bigint;
begin
  begin m := to_date(p->>'month', 'YYYY-MM'); exception when others then m := null; end;
  h := nullif(p->>'half','')::smallint;
  if m is null or h not in (1,2) then perform private.fail('Chọn tháng và kỳ (1–15 hoặc 16–cuối tháng).'); end if;
  if m > date_trunc('month', private.today())::date or m < (date_trunc('month', private.today()) - interval '12 months')::date then
    perform private.fail('Tháng không hợp lệ.'); end if;
  -- an upload left half-way (closed tab) is dropped
  delete from public.scan_uploads where status = 'loading' and uploaded_at < now() - interval '1 hour';
  insert into public.scan_uploads (month, half, file_name, uploaded_by, uploaded_by_name)
  values (m, h, left(coalesce(p->>'file',''), 200), me.id, me.display_name) returning id into uid;
  return jsonb_build_object('ok', true, 'upload', uid);
end $$;

-- rows = [[code, date, time, machine], …] (≤ 3000 per call)
create or replace function public.pt_att_upload_rows(upload bigint, rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_uploader(); u public.scan_uploads; n_ok int := 0; n_bad int := 0; r jsonb;
  code text; ts timestamp; mname text; mids jsonb := '{}'; mid bigint; lo date; hi date;
begin
  select * into u from public.scan_uploads where id = upload for update;
  if u.id is null or u.status <> 'loading' or u.uploaded_by <> me.id then perform private.fail('Phiên tải dữ liệu không còn hiệu lực. Vui lòng tải lại.'); end if;
  if jsonb_typeof(rows) <> 'array' or jsonb_array_length(rows) > 3000 then perform private.fail('Mỗi lần gửi tối đa 3000 dòng.'); end if;
  lo := u.month + case when u.half = 1 then 0 else 15 end - 1;                   -- one day of slack each side (overnight shifts)
  hi := case when u.half = 1 then u.month + 15 else (u.month + interval '1 month')::date end + 1;
  for r in select value from jsonb_array_elements(rows) loop
    begin
      code := regexp_replace(coalesce(r->>0, ''), '\D', '', 'g');
      if code = '' or length(code) > 6 then n_bad := n_bad + 1; continue; end if;
      code := lpad(code, 6, '0');
      ts := (r->>1)::date + (r->>2)::time;
      if ts::date < lo or ts::date > hi then n_bad := n_bad + 1; continue; end if;
      mname := btrim(coalesce(r->>3, ''));
      if mname = '' then mid := null;
      elsif mids ? mname then mid := (mids->>mname)::bigint;
      else mid := private.machine_id(mname); mids := mids || jsonb_build_object(mname, mid); end if;
      insert into public.scans (upload_id, msnv, ts, machine_id) values (u.id, code, ts, mid);
      n_ok := n_ok + 1;
    exception when others then n_bad := n_bad + 1;
    end;
  end loop;
  update public.scan_uploads set rows_in = rows_in + n_ok, rows_bad = rows_bad + n_bad where id = u.id;
  return jsonb_build_object('ok', true, 'rows', n_ok, 'bad', n_bad);
end $$;

-- Close the upload: replace the older upload of the same period, then build.
create or replace function public.pt_att_upload_finish(upload bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_uploader(); u public.scan_uploads; unknown jsonb; stats jsonb; n_people int;
begin
  select * into u from public.scan_uploads where id = upload for update;
  if u.id is null or u.status <> 'loading' or u.uploaded_by <> me.id then perform private.fail('Phiên tải dữ liệu không còn hiệu lực. Vui lòng tải lại.'); end if;
  if u.rows_in = 0 then delete from public.scan_uploads where id = u.id; perform private.fail('File không có dòng chấm công hợp lệ.'); end if;
  perform pg_advisory_xact_lock(hashtext('att_build'));
  select coalesce(jsonb_agg(distinct s.msnv), '[]'), count(distinct s.msnv) into unknown, n_people
    from public.scans s where s.upload_id = u.id and not exists (select 1 from public.people p where p.msnv = s.msnv);
  select count(distinct msnv) into n_people from public.scans where upload_id = u.id;
  delete from public.scan_uploads where month = u.month and half = u.half and id <> u.id
    and (status in ('ready','replaced','error') or (status = 'loading' and id < u.id));   -- older unfinished tries go too
  update public.scan_uploads set status = 'ready', people = n_people, unknown_codes = unknown where id = u.id;
  stats := private.att_build(u.month, u.half);
  update public.scan_uploads set built_at = now(), message = stats->>'message' where id = u.id;
  perform private.log(null, 'att_uploaded',
    format('%s tải chấm công %s · %s dòng · %s người', me.display_name, private.att_period_label(u.month, u.half), u.rows_in, n_people),
    jsonb_build_object('month', u.month, 'half', u.half, 'upload', u.id),
    private.users_with(array['admin','ta_lead']::public.user_role[]));
  return jsonb_build_object('ok', true, 'upload', u.id, 'rows', u.rows_in, 'bad', u.rows_bad, 'people', n_people,
    'unknownCodes', unknown, 'build', stats);
end $$;

create or replace function private.att_period_label(m date, h smallint) returns text
language sql immutable set search_path = '' as $$
  select case when h = 1 then '01–15/' else '16–' || to_char((m + interval '1 month' - interval '1 day')::date, 'DD') || '/' end || to_char(m, 'MM/YYYY') $$;
