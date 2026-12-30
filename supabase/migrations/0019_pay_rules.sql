-- 0019: pay rules for Phase 2 (decisions § O, 19/12/2026). Tables, seeds and pure helpers only;
-- the Admin RPCs that edit them live in 0023 (they check confirmed timesheet lines). Needs 0018. Safe to re-run.

-- ---------------------------------------------------------------- settings (all editable in Admin; who may edit is in 0023)
insert into public.settings (key, value) values
  ('att_reach_before_min', '30'),    -- a scan up to 30 min before a shift's start can be its In
  ('att_reach_after_min',  '240'),   -- a scan up to 4 h after a shift's end can be its Out (not back-to-back)
  ('att_b2b_gap_min',      '30'),    -- shifts this close need no handover scan ("Liền ca")
  ('att_reg_guard_days',   '14'),    -- registration day = first scan within N days after TA verification
  ('att_merge_min',        '3'),     -- scans this close are one scan
  ('att_min_pair_min',     '30'),    -- an In/Out pair shorter than this is treated as one scan
  ('att_over_end_min',     '30'),    -- scanning out this long after the shift end is flagged "Ra sau giờ ca"
  ('att_store_days',       '2'),     -- days the store has after TA sends
  ('pay_threshold',        '0')      -- monthly pay threshold (VND); 0 = not set yet (C&B decides)
on conflict (key) do nothing;
-- 94 h raw → 90 h projected converted (R7, 19/12). Only moves the old default; a value set by hand stays.
update public.settings set value = '90' where key = 'max_hours_month' and value = '94';

-- ---------------------------------------------------------------- rates: positions × areas × dates (empty array = all)
-- Position keys = rate groups: 'store', 'audit', 'marketing' (Event Staff), 'sp:<position>' (Sale Project).
create table if not exists public.pay_rates (
  id          bigint generated always as identity primary key,
  positions   text[] not null default '{}',
  areas       text[] not null default '{}',      -- store/ticket city, e.g. {'Quảng Ninh'}
  rate        int not null check (rate > 0 and rate < 10000000),
  valid_from  date,
  valid_to    date check (valid_to is null or valid_from is null or valid_to >= valid_from),
  note        text not null default '',
  updated_by  uuid references public.profiles(id),
  updated_at  timestamptz not null default now()
);
alter table public.pay_rates enable row level security;

insert into public.pay_rates (positions, areas, rate, valid_from, valid_to, note)
select * from (values
  ('{}'::text[], '{}'::text[], 26000, null::date, date '2026-12-31', 'Mặc định'),
  ('{}',         '{}',         28000, date '2027-01-01', null,       'Mặc định từ 01/01/2027'),
  ('{store,audit}', '{"Quảng Ninh"}', 30000, date '2027-01-01', null, 'Hạ Long / Quảng Ninh'),
  ('{audit}',    '{}',         30000, null, null,                    'Audit')) v
where not exists (select 1 from public.pay_rates);

-- ---------------------------------------------------------------- hour types × multiplier
create table if not exists public.hour_multipliers (
  bucket     text primary key check (bucket in ('reg_day','reg_night','hol_day','hol_night')),
  factor     numeric check (factor is null or (factor > 0 and factor <= 10)),   -- null = not set yet
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);
alter table public.hour_multipliers enable row level security;
insert into public.hour_multipliers (bucket, factor) values ('reg_day', 1), ('reg_night', 1.5), ('hol_day', 3), ('hol_night', null)
on conflict (bucket) do nothing;

-- ---------------------------------------------------------------- holidays: every year (MM-DD) + added each year
create table if not exists public.holidays_fixed (
  md     text primary key check (md ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'),
  name   text not null,
  active boolean not null default true
);
create table if not exists public.holidays_dated (
  d    date primary key,
  name text not null
);
alter table public.holidays_fixed enable row level security;
alter table public.holidays_dated enable row level security;
insert into public.holidays_fixed (md, name) values
  ('01-01', 'Tết Dương lịch'), ('04-30', 'Ngày Giải phóng miền Nam'), ('05-01', 'Quốc tế Lao động'),
  ('09-02', 'Quốc khánh'), ('11-24', 'Ngày lễ 24/11')
on conflict (md) do nothing;

-- ---------------------------------------------------------------- pay calendar ("Lịch kỳ lương")
-- One row per pay cycle. kind: normal = whole month paid on the 15th of M+1;
-- split = one half of a month paid on its own (January 2027); early = chosen people, one half, decided case by case.
create table if not exists public.pay_cycles (
  id             bigint generated always as identity primary key,
  code           text not null unique,             -- 2027-01-P1, 2027-02, 2027-03-E1 …
  kind           text not null check (kind in ('normal','split','early')),
  month          date not null check (extract(day from month) = 1),
  half           smallint check (half in (1,2)),   -- null = whole month
  msnv           text[],                            -- early only: the chosen part-timers
  store_deadline timestamp not null,                -- local time
  cb_deadline    date not null,                     -- HRBP → C&B
  pay_date       date not null,
  note           text not null default '',
  updated_by     uuid references public.profiles(id),
  updated_at     timestamptz not null default now(),
  check ((kind = 'normal') = (half is null)),
  check ((kind = 'early') = (msnv is not null))
);
alter table public.pay_cycles enable row level security;

-- Pay dates move to the Friday before when they fall on a weekend (R5 d).
create or replace function private.pay_day(d date) returns date
language sql immutable set search_path = '' as $$
  select case extract(isodow from d) when 6 then d - 1 when 7 then d - 2 else d end $$;

-- A normal cycle for month m, unless that month is already split.
create or replace function private.ensure_cycle(m date) returns void
language plpgsql security definer set search_path = '' as $$
declare mm date := date_trunc('month', m)::date; nx date := (date_trunc('month', m) + interval '1 month')::date;
begin
  if exists (select 1 from public.pay_cycles where month = mm and kind in ('normal','split')) then return; end if;
  insert into public.pay_cycles (code, kind, month, store_deadline, cb_deadline, pay_date, note)
  values (to_char(mm, 'YYYY-MM'), 'normal', mm, (nx + 6) + time '14:00', nx + 7, private.pay_day(nx + 14), 'Tự tạo')
  on conflict (code) do nothing;
end $$;

insert into public.pay_cycles (code, kind, month, half, store_deadline, cb_deadline, pay_date, note) values
  ('2027-01-P1', 'split', date '2027-01-01', 1, timestamp '2027-01-18 14:00', date '2027-01-19', date '2027-01-29', 'Tháng 1/2027 chia 2 kỳ – kỳ 1'),
  ('2027-01-P2', 'split', date '2027-01-01', 2, timestamp '2027-02-16 14:00', date '2027-02-19', date '2027-02-26', 'Tháng 1/2027 chia 2 kỳ – kỳ 2 (Tết)')
on conflict (code) do nothing;
do $$ begin perform private.ensure_cycle(date '2026-12-01'); perform private.ensure_cycle(date '2027-02-01'); end $$;

-- ---------------------------------------------------------------- pure helpers
create or replace function private.is_holiday(d date) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.holidays_fixed where active and md = to_char(d, 'MM-DD'))
      or exists (select 1 from public.holidays_dated where holidays_dated.d = is_holiday.d) $$;

-- Rate group of a ticket: store / audit / marketing / sp:<position>.
create or replace function private.rate_group(t public.tickets) returns text
language sql immutable set search_path = '' as $$
  select case when t.type = 'sale_project' then 'sp:' || t.position else t.type::text end $$;

-- Hourly rate row for a group, area and date: a row naming positions beats one for all positions; one naming areas
-- beats one for all areas; then the latest start date. Returns the row id (for locking) and the rate.
create or replace function private.rate_row(grp text, area text, d date, out id bigint, out rate int)
language sql stable security definer set search_path = '' as $$
  select r.id, r.rate from public.pay_rates r
   where (cardinality(r.positions) = 0 or grp = any(r.positions))
     and (cardinality(r.areas) = 0 or area = any(r.areas))
     and (r.valid_from is null or r.valid_from <= d) and (r.valid_to is null or r.valid_to >= d)
   order by (cardinality(r.positions) > 0) desc, (cardinality(r.areas) > 0) desc, r.valid_from desc nulls last, r.id desc
   limit 1 $$;

-- Round half up to a step (0.5 h): 5.25 → 5.5, 5.24 → 5.0.
create or replace function private.round_step(x numeric, step numeric default 0.5) returns numeric
language sql immutable set search_path = '' as $$ select floor(x / step + 0.5) * step $$;

-- Split a worked interval by clock into the four hour types, per date (for rates).
-- Night = 22:00–06:00. Holiday = the calendar date of each minute.
create or replace function private.split_minutes(a timestamp, b timestamp)
returns table (d date, holiday boolean, night boolean, minutes numeric)
language sql stable security definer set search_path = '' as $$
  with pts as (
    select a as t union select b
    union select x from generate_series(date_trunc('day', a), date_trunc('day', b) + interval '1 day', interval '1 day') g(day),
                 lateral (values (g.day), (g.day + interval '6 hours'), (g.day + interval '22 hours')) v(x)
     where x > a and x < b),
  seg as (select t s, lead(t) over (order by t) e from pts)
  select s::date, private.is_holiday(s::date), (extract(hour from s) < 6 or extract(hour from s) >= 22),
         sum(extract(epoch from e - s) / 60)::numeric
    from seg where e is not null and b > a
   group by 1, 2, 3 $$;
