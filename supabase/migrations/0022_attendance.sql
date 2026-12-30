-- 0022: attendance engine (decisions § O, rules agreed 19/12/2026). Needs 0021. Safe to re-run.
--
-- PAIRING (per person, one timeline across days)
--   * scans ≤ att_merge_min apart are one scan
--   * each scan goes to the NEAREST shift (distance 0 inside the shift; tie → the earlier shift)
--   * it may be that shift's In/Out only if ≤ att_reach_before_min before its start or ≤ att_reach_after_min after its end;
--     otherwise it is a note on that shift ("outside"); a person with no shift within a day of the scan → "scan without shift" line
--   * per shift: In = first scan, Out = last, middle = extra; one scan = In if nearer the start, else Out; In→Out shorter than
--     att_min_pair_min counts as one scan
--   * back-to-back (gap ≤ att_b2b_gap_min): when both shifts have scans, the missing handover side takes the standard time;
--     flagged "Liền ca" and TA must confirm (or split, which removes the standard time)
--   * registration day: first scan ever, within att_reg_guard_days after people.verified_at; if it belongs to a shift, In = the
--     shift's standard start; otherwise a "Ngày đăng ký vân tay" line (0 h)
-- HOURS (per shift, two versions)
--   * actual  = max(In, std start) → Out           * official ("within shift") = max(In, std start) → min(Out, std end)
--     (a TA override "tính ngoài ca" makes the official version use the actual Out)
--   * split by clock into reg_day / reg_night (22–06) / hol_day / hol_night; converted = Σ hours × multiplier,
--     rounded ONCE per shift to 0.5 (half up); pay = converted × rate (rate by position group, area, date worked)

-- ---------------------------------------------------------------- tables
create table if not exists public.att_batches (
  id            bigint generated always as identity primary key,
  month         date not null check (extract(day from month) = 1),
  half          smallint not null check (half in (1,2)),
  unit_key      text not null,            -- S:<store id> | A:<audit requester id> | T:<ticket id> | E:<event id> | X:<machine id or 0>
  label         text not null,
  store_id      bigint references public.stores(id),
  event_id      bigint references public.events(id),
  requester_id  uuid references public.profiles(id),
  status        text not null default 'draft' check (status in ('draft','with_store','store_done','submitted','returned','confirmed')),
  sent_at       timestamptz, sent_by_name text, due_at timestamptz,
  store_at      timestamptz, store_by_name text,
  submitted_at  timestamptz, submitted_by_name text,
  decided_at    timestamptz, decided_by_name text,
  reopen_reason text,
  built_at      timestamptz,
  updated_at    timestamptz not null default now(),
  unique (month, half, unit_key)
);
create index if not exists att_batches_period_idx on public.att_batches (month, half, status);

create table if not exists public.att_lines (
  id            bigint generated always as identity primary key,
  batch_id      bigint not null references public.att_batches(id) on delete cascade,
  kind          text not null check (kind in ('shift','extra','registration')),
  assignment_id bigint references public.assignments(id) on delete set null,
  slot_id       bigint references public.slots(id) on delete set null,
  ticket_id     bigint references public.tickets(id) on delete set null,
  msnv          text not null,
  work_date     date not null,
  std_start     timestamp, std_end timestamp,
  rate_group    text, area text,
  scan_in       timestamp, scan_out timestamp,
  in_src        text, out_src text,         -- scan | b2b | reg
  extra_scans   timestamp[] not null default '{}',
  outside_scans timestamp[] not null default '{}',
  flags         text[] not null default '{}',
  b2b_state     text check (b2b_state in ('pending','confirmed','split')),
  -- TA adjustment (pending until HRBP confirms)
  adj_in        timestamp, adj_out timestamp, adj_reason text, adj_by_name text, adj_at timestamptz,
  override_actual boolean not null default false,
  -- results (hours exact, converted rounded per shift)
  w_reg_day numeric not null default 0, w_reg_night numeric not null default 0, w_hol_day numeric not null default 0, w_hol_night numeric not null default 0,
  w_conv    numeric not null default 0, w_pay int not null default 0,
  a_reg_day numeric not null default 0, a_reg_night numeric not null default 0, a_hol_day numeric not null default 0, a_hol_night numeric not null default 0,
  a_conv    numeric not null default 0, a_pay int not null default 0,
  planned_conv numeric not null default 0,
  rate_id   bigint, rate int,
  -- verification
  store_status  text not null default 'pending' check (store_status in ('pending','ok','disputed','no_answer')),
  store_note    text, store_by_name text, store_at timestamptz,
  store_late_used boolean not null default false,
  hrbp_status   text not null default 'pending' check (hrbp_status in ('pending','accepted','rejected')),
  hrbp_note     text, hrbp_by_name text, hrbp_at timestamptz,
  updated_at    timestamptz not null default now()
);
create unique index if not exists att_lines_assignment_uq on public.att_lines (assignment_id) where assignment_id is not null and kind = 'shift';
create unique index if not exists att_lines_extra_uq on public.att_lines (msnv, work_date, kind) where kind <> 'shift';
create index if not exists att_lines_batch_idx on public.att_lines (batch_id);
create index if not exists att_lines_msnv_idx on public.att_lines (msnv, work_date);
alter table public.att_batches enable row level security;
alter table public.att_lines enable row level security;

-- ---------------------------------------------------------------- helpers
create or replace function private.num_setting(k text, fallback numeric) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value #>> '{}')::numeric from public.settings where key = k), fallback) $$;

create or replace function private.period_bounds(m date, h smallint, out d_from date, out d_to date)
language sql immutable set search_path = '' as $$
  select case when h = 1 then m else m + 15 end,
         case when h = 1 then m + 14 else (m + interval '1 month' - interval '1 day')::date end $$;

-- Hours of [a, b) by type, converted (rounded once) and pay. hol_night falls back to hol_day until it is set.
create or replace function private.att_hours(a timestamp, b timestamp, grp text, area text,
  out reg_day numeric, out reg_night numeric, out hol_day numeric, out hol_night numeric, out conv numeric, out pay int)
language plpgsql stable security definer set search_path = '' as $$
declare f_rd numeric; f_rn numeric; f_hd numeric; f_hn numeric; seg record; c numeric := 0; money numeric := 0; f numeric; r int;
begin
  reg_day := 0; reg_night := 0; hol_day := 0; hol_night := 0; conv := 0; pay := 0;
  if a is null or b is null or b <= a then return; end if;
  select max(factor) filter (where bucket = 'reg_day'), max(factor) filter (where bucket = 'reg_night'),
         max(factor) filter (where bucket = 'hol_day'), max(factor) filter (where bucket = 'hol_night')
    into f_rd, f_rn, f_hd, f_hn from public.hour_multipliers;
  f_rd := coalesce(f_rd, 1); f_rn := coalesce(f_rn, 1.5); f_hd := coalesce(f_hd, 3); f_hn := coalesce(f_hn, f_hd);
  for seg in select * from private.split_minutes(a, b) loop
    f := case when seg.holiday and seg.night then f_hn when seg.holiday then f_hd when seg.night then f_rn else f_rd end;
    if seg.holiday and seg.night then hol_night := hol_night + seg.minutes / 60;
    elsif seg.holiday then hol_day := hol_day + seg.minutes / 60;
    elsif seg.night then reg_night := reg_night + seg.minutes / 60;
    else reg_day := reg_day + seg.minutes / 60; end if;
    r := coalesce((private.rate_row(grp, area, seg.d)).rate, 0);
    c := c + seg.minutes / 60 * f;
    money := money + seg.minutes / 60 * f * r;
  end loop;
  conv := private.round_step(c);
  pay := case when c > 0 then round(conv * money / c) else 0 end;       -- rounded converted hours × (weighted) rate
  reg_day := round(reg_day, 2); reg_night := round(reg_night, 2); hol_day := round(hol_day, 2); hol_night := round(hol_night, 2);
end $$;

-- Recompute one line's two versions from scans / standard times / TA adjustment.
create or replace function private.att_calc(lid bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare l public.att_lines; ein timestamp; eout timestamp; ai timestamp; ao timestamp; wo timestamp; w record; ac record; rr record; planned numeric := 0;
begin
  select * into l from public.att_lines where id = lid;
  if l.id is null then return; end if;
  ein := coalesce(l.adj_in, l.scan_in); eout := coalesce(l.adj_out, l.scan_out);
  if l.kind = 'shift' then
    planned := (private.att_hours(l.std_start, l.std_end, l.rate_group, l.area)).conv;
    ai := greatest(ein, l.std_start); ao := eout;
    wo := case when l.override_actual then eout else least(eout, l.std_end) end;
  elsif l.kind = 'extra' then
    ai := ein; ao := eout; wo := case when l.override_actual then eout end;
  end if;
  -- greatest()/least() skip NULLs: without both In and Out nothing is paid until TA resolves it
  if ein is null or eout is null then ai := null; ao := null; wo := null; end if;
  select * into ac from private.att_hours(ai, ao, l.rate_group, l.area);
  select * into w  from private.att_hours(ai, wo, l.rate_group, l.area);
  select * into rr from private.rate_row(l.rate_group, l.area, l.work_date);
  update public.att_lines set
    w_reg_day = w.reg_day, w_reg_night = w.reg_night, w_hol_day = w.hol_day, w_hol_night = w.hol_night, w_conv = w.conv, w_pay = w.pay,
    a_reg_day = ac.reg_day, a_reg_night = ac.reg_night, a_hol_day = ac.hol_day, a_hol_night = ac.hol_night, a_conv = ac.conv, a_pay = ac.pay,
    planned_conv = coalesce(planned, 0), rate_id = rr.id, rate = rr.rate, updated_at = now()
  where id = lid;
end $$;

-- Planned converted hours of one assigned shift (for the monthly cap before scans exist).
create or replace function private.slot_planned_conv(t public.tickets, d date) returns numeric
language sql stable security definer set search_path = '' as $$
  select (private.att_hours(r.a, r.b, private.rate_group(t), t.city)).conv
    from (select lower(x) a, upper(x) b from private.shift_range(d, t.shift_start, t.shift_end) x) r $$;

-- Batch unit for a ticket's shifts: store (store + marketing) / audit requester / Sale Project / imported audit pool.
create or replace function private.att_unit(t public.tickets, out unit_key text, out label text, out store_id bigint, out event_id bigint, out requester_id uuid)
language sql stable security definer set search_path = '' as $$
  select case when t.type = 'sale_project' then 'E:' || t.event_id
              when t.type = 'audit' and t.requester_id is not null then 'A:' || t.requester_id
              when t.type = 'audit' then 'T:' || t.id
              else 'S:' || t.store_id end,
         case when t.type = 'audit' and t.requester_id is not null then coalesce((select 'AUDIT · ' || display_name from public.profiles where id = t.requester_id), private.store_label(t))
              else private.store_label(t) end,
         case when t.type in ('store','marketing') then t.store_id end,
         case when t.type = 'sale_project' then t.event_id end,
         case when t.type = 'audit' then t.requester_id end $$;

-- Batch unit for a scan without a shift: the machine's store, else the first store of its mall, else the project.
create or replace function private.att_unit_machine(mid bigint, out unit_key text, out label text, out store_id bigint, out event_id bigint)
language sql stable security definer set search_path = '' as $$
  with m as (select * from public.machines where id = mid),
  st as (select s.id, s.name from public.stores s, m
          where s.id = m.store_id or (m.store_id is null and m.mall_key is not null and private.mall_key(s.mall_name) = m.mall_key)
          order by (s.id = m.store_id) desc nulls last, s.name limit 1),
  ev as (select e.id, e.name from public.events e, m where e.id = m.event_id)
  select coalesce('S:' || (select id from st), 'E:' || (select id from ev), 'X:' || coalesce(mid::text, '0')),
         coalesce((select name from st), (select name from ev), 'Chưa rõ cửa hàng · ' || coalesce((select name from m), 'không tên máy')),
         (select id from st), (select id from ev) $$;

create or replace function private.att_batch_id(m date, h smallint, uk text, lbl text, sid bigint, eid bigint, rid uuid) returns bigint
language plpgsql security definer set search_path = '' as $$
declare bid bigint;
begin
  insert into public.att_batches (month, half, unit_key, label, store_id, event_id, requester_id)
  values (m, h, uk, lbl, sid, eid, rid)
  on conflict (month, half, unit_key) do update set label = excluded.label returning id into bid;
  return bid;
end $$;

-- ---------------------------------------------------------------- the build
create or replace function private.att_build(m date, h smallint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  pb record; lo date; hi date;
  merge_min numeric := private.num_setting('att_merge_min', 3);
  before_min numeric := private.num_setting('att_reach_before_min', 30);
  after_min numeric := private.num_setting('att_reach_after_min', 240);
  gap_min numeric := private.num_setting('att_b2b_gap_min', 30);
  pair_min numeric := private.num_setting('att_min_pair_min', 30);
  guard_days numeric := private.num_setting('att_reg_guard_days', 14);
  over_min numeric := private.num_setting('att_over_end_min', 30);
  r record; n_lines int := 0; n_extra int := 0; n_issue int := 0; n_locked int := 0;
begin
  select * into pb from private.period_bounds(m, h);
  lo := pb.d_from; hi := pb.d_to;
  perform private.ensure_cycle(m);

  -- shifts of the period (+1 day each side for neighbours), active assignments on approved tickets
  drop table if exists pg_temp.sh;
  create temp table sh on commit drop as
  select a.id aid, s.id slot_id, t.id ticket_id, a.msnv, s.work_date, lower(x) s_at, upper(x) e_at,
         (s.work_date between lo and hi) in_period, private.rate_group(t) grp, t.city area
    from public.assignments a join public.slots s on s.id = a.slot_id join public.tickets t on t.id = s.ticket_id,
         lateral private.shift_range(s.work_date, t.shift_start, t.shift_end) x
   where a.released_at is null and s.status = 'filled' and t.status = 'approved' and s.work_date between lo - 1 and hi + 1;
  create index on sh (msnv, s_at);

  -- scans of all uploads in range, merged (a scan within merge_min of the previous one is dropped)
  drop table if exists pg_temp.sc;
  create temp table sc on commit drop as
  select msnv, ts, machine_id from (
    select msnv, ts, machine_id, lag(ts) over (partition by msnv order by ts) prev
      from (select distinct on (msnv, ts) msnv, ts, machine_id from public.scans
             where ts >= (lo - 1)::timestamp and ts < (hi + 2)::timestamp order by msnv, ts, machine_id nulls last) d) z
   where prev is null or ts - prev > make_interval(mins => merge_min::int);
  create index on sc (msnv, ts);

  -- nearest shift per scan, then is it within reach?
  drop table if exists pg_temp.sx;
  create temp table sx on commit drop as
  select sc.msnv, sc.ts, sc.machine_id, n.aid,
         case when n.aid is null then 'noshift'
              when sc.ts between n.s_at and n.e_at then 'use'
              when sc.ts < n.s_at and n.s_at - sc.ts <= make_interval(mins => before_min::int) then 'use'
              when sc.ts > n.e_at and sc.ts - n.e_at <= make_interval(mins => after_min::int) then 'use'
              -- beyond reach: a note on that shift only on the shift's own day(s); another day = scan without shift
              when sc.ts::date between n.s_at::date and n.e_at::date then 'outside'
              else 'noshift' end role
    from sc left join lateral (
      select sh.aid, sh.s_at, sh.e_at from sh
       where sh.msnv = sc.msnv and sh.s_at < sc.ts + interval '1 day' and sh.e_at > sc.ts - interval '1 day'
       order by case when sc.ts between sh.s_at and sh.e_at then interval '0'
                     when sc.ts < sh.s_at then sh.s_at - sc.ts else sc.ts - sh.e_at end, sh.s_at
       limit 1) n on true;

  -- per shift (in period): In / Out / extras / outside notes
  drop table if exists pg_temp.res;
  create temp table res on commit drop as
  select sh.*, u.used, u.outside, u.mids
    from sh left join lateral (
      select array_agg(sx.ts order by sx.ts) filter (where sx.role = 'use') used,
             array_agg(sx.ts order by sx.ts) filter (where sx.role = 'outside') outside,
             array_agg(sx.machine_id) filter (where sx.role = 'use') mids
        from sx where sx.aid = sh.aid) u on true
   where sh.in_period;
  alter table res add column scan_in timestamp, add column scan_out timestamp, add column extras timestamp[] default '{}',
                  add column in_src text, add column out_src text, add column flags text[] default '{}', add column b2b boolean default false,
                  add column reg boolean default false;
  update res set
    scan_in  = case when cardinality(used) >= 2 and used[cardinality(used)] - used[1] >= make_interval(mins => pair_min::int) then used[1]
                    when cardinality(used) >= 1 and used[1] - s_at <= e_at - used[1] then used[1] end,
    scan_out = case when cardinality(used) >= 2 and used[cardinality(used)] - used[1] >= make_interval(mins => pair_min::int) then used[cardinality(used)]
                    when cardinality(used) >= 1 and used[1] - s_at > e_at - used[1] then used[1] end,
    extras   = case when cardinality(used) > 2 and used[cardinality(used)] - used[1] >= make_interval(mins => pair_min::int) then used[2:cardinality(used)-1]
                    when cardinality(used) >= 2 and used[cardinality(used)] - used[1] < make_interval(mins => pair_min::int) then used[2:] else '{}' end
    where true;   -- Supabase's safeupdate guard rejects an UPDATE without WHERE, even on a temp table
  update res set in_src = case when scan_in is not null then 'scan' end, out_src = case when scan_out is not null then 'scan' end where true;

  -- back-to-back pairs (consecutive shifts of a person, gap ≤ gap_min)
  for r in
    select a.aid a1, b.aid a2, a.e_at e1, b.s_at s2
      from sh a join lateral (select * from sh b where b.msnv = a.msnv and b.s_at >= a.e_at order by b.s_at limit 1) b on true
     where b.s_at - a.e_at <= make_interval(mins => gap_min::int)
  loop
    update res set b2b = true where aid in (r.a1, r.a2);
    -- fill the handover only when both shifts have scans of their own (someone who skipped both stays "no scan")
    if exists (select 1 from sx where aid = r.a1 and role = 'use') and exists (select 1 from sx where aid = r.a2 and role = 'use')
       and not exists (select 1 from public.att_lines l where l.assignment_id in (r.a1, r.a2) and l.b2b_state = 'split') then
      update res set scan_out = r.e1, out_src = 'b2b' where aid = r.a1 and scan_out is null;
      update res set scan_in = r.s2, in_src = 'b2b' where aid = r.a2 and scan_in is null;
    end if;
  end loop;

  -- registration day: first scan ever, within guard_days after TA verification
  drop table if exists pg_temp.reg;
  create temp table reg on commit drop as
  select f.msnv, f.ts from (select msnv, min(ts) ts from public.scans group by msnv) f
    join public.people p on p.msnv = f.msnv
   where p.verified_at is not null and f.ts >= (p.verified_at at time zone 'Asia/Ho_Chi_Minh')
     and f.ts < (p.verified_at at time zone 'Asia/Ho_Chi_Minh') + make_interval(days => guard_days::int)
     and f.ts::date between lo and hi + 1;
  update res set reg = true, scan_in = s_at, in_src = 'reg',
                 scan_out = coalesce(res.scan_out, case when cardinality(res.used) >= 1 and res.used[cardinality(res.used)] <> reg.ts then res.used[cardinality(res.used)]
                                                        when cardinality(res.used) = 1 and res.used[1] - res.s_at > res.e_at - res.used[1] then res.used[1] end),
                 out_src = coalesce(res.out_src, 'scan')
    from reg where reg.msnv = res.msnv and reg.ts = any(res.used);
  update res set out_src = null where scan_out is null;

  -- flags
  update res set flags = array_remove(array[
      case when scan_in is null and scan_out is null then 'no_scan' end,
      case when scan_in is null and scan_out is not null then 'missing_in' end,
      case when scan_out is null and scan_in is not null then 'missing_out' end,
      case when b2b then 'b2b' end,
      case when reg then 'registration' end,
      case when cardinality(outside) > 0 then 'outside_scans' end,
      case when cardinality(extras) > 0 then 'extra_scans' end,
      case when scan_out is not null and scan_out >= e_at + make_interval(mins => over_min::int) then 'over_end' end,
      case when scan_in is not null and in_src = 'scan' and scan_in > s_at then 'late_in' end,
      case when scan_out is not null and out_src = 'scan' and scan_out < e_at then 'early_out' end,
      case when exists (select 1 from unnest(coalesce(mids, '{}')) mid, public.tickets t
                         where t.id = res.ticket_id and mid is not null and not private.machine_fits(mid, t)) then 'wrong_location' end
    ], null)
    where true;   -- safeupdate: the WHERE above is inside a sub-query and does not count

  -- write shift lines (confirmed batches are locked; adjustments and answers of existing lines are kept)
  for r in select res.*, res.ticket_id tid from res order by res.s_at loop
    declare t public.tickets; un record; bid bigint; st text; lid bigint;
    begin
      select * into t from public.tickets where id = r.tid;
      select * into un from private.att_unit(t);
      bid := private.att_batch_id(m, h, un.unit_key, un.label, un.store_id, un.event_id, un.requester_id);
      select status into st from public.att_batches where id = bid;
      if st = 'confirmed' then n_locked := n_locked + 1; continue; end if;
      insert into public.att_lines (batch_id, kind, assignment_id, slot_id, ticket_id, msnv, work_date, std_start, std_end, rate_group, area,
                                    scan_in, scan_out, in_src, out_src, extra_scans, outside_scans, flags, b2b_state)
      values (bid, 'shift', r.aid, r.slot_id, r.tid, r.msnv, r.work_date, r.s_at, r.e_at, r.grp, r.area,
              r.scan_in, r.scan_out, r.in_src, r.out_src, coalesce(r.extras, '{}'), coalesce(r.outside, '{}'), r.flags,
              case when r.b2b then 'pending' end)
      on conflict (assignment_id) where assignment_id is not null and kind = 'shift' do update set
        batch_id = excluded.batch_id, slot_id = excluded.slot_id, ticket_id = excluded.ticket_id, work_date = excluded.work_date,
        std_start = excluded.std_start, std_end = excluded.std_end, rate_group = excluded.rate_group, area = excluded.area,
        scan_in = excluded.scan_in, scan_out = excluded.scan_out, in_src = excluded.in_src, out_src = excluded.out_src,
        extra_scans = excluded.extra_scans, outside_scans = excluded.outside_scans, flags = excluded.flags,
        b2b_state = case when excluded.b2b_state is null then null else coalesce(public.att_lines.b2b_state, 'pending') end
      returning id into lid;
      perform private.att_calc(lid);
      n_lines := n_lines + 1;
      if r.flags && array['no_scan','missing_in','missing_out','b2b','wrong_location','over_end'] then n_issue := n_issue + 1; end if;
    end;
  end loop;

  -- lines of this period whose assignment is gone (released / ticket cancelled) leave unconfirmed batches
  delete from public.att_lines l using public.att_batches b
   where l.batch_id = b.id and b.month = m and b.half = h and b.status <> 'confirmed' and l.kind = 'shift'
     and (l.assignment_id is null or not exists (select 1 from res where res.aid = l.assignment_id));

  -- scans without any shift that day: one line per person per day; registration-day scans get their own line
  for r in
    select sx.msnv, sx.ts::date d, min(sx.ts) t_in, max(sx.ts) t_out, (array_agg(sx.machine_id order by sx.ts))[1] mid,
           array_agg(sx.ts order by sx.ts) all_ts, bool_or(reg.ts is not null) is_reg
      from sx left join reg on reg.msnv = sx.msnv and reg.ts = sx.ts
     where sx.role = 'noshift' and sx.ts::date between lo and hi
     group by 1, 2
  loop
    declare un record; bid bigint; st text; lid bigint; k text := case when r.is_reg then 'registration' else 'extra' end;
    begin
      select * into un from private.att_unit_machine(r.mid);
      bid := private.att_batch_id(m, h, un.unit_key, un.label, un.store_id, un.event_id, null);
      select status into st from public.att_batches where id = bid;
      if st = 'confirmed' then continue; end if;
      insert into public.att_lines (batch_id, kind, msnv, work_date, rate_group, area, scan_in, scan_out, in_src, out_src, extra_scans, flags)
      values (bid, k, r.msnv, r.d, 'store', (select city from public.stores where id = un.store_id),
              r.t_in, case when r.t_out - r.t_in >= make_interval(mins => pair_min::int) then r.t_out end, 'scan',
              case when r.t_out - r.t_in >= make_interval(mins => pair_min::int) then 'scan' end,
              coalesce(r.all_ts[2:cardinality(r.all_ts)-1], '{}'),
              case when k = 'registration' then array['registration'] else array['no_shift'] end
                || case when not exists (select 1 from public.people where msnv = r.msnv) then array['unknown_person'] else '{}' end)
      on conflict (msnv, work_date, kind) where kind <> 'shift' do update set
        batch_id = excluded.batch_id, area = excluded.area, scan_in = excluded.scan_in, scan_out = excluded.scan_out,
        extra_scans = excluded.extra_scans, flags = excluded.flags
      returning id into lid;
      perform private.att_calc(lid);
      n_extra := n_extra + 1;
    end;
  end loop;
  -- extra lines that a new upload no longer supports
  delete from public.att_lines l using public.att_batches b
   where l.batch_id = b.id and b.month = m and b.half = h and b.status <> 'confirmed' and l.kind <> 'shift'
     and not exists (select 1 from sx where sx.msnv = l.msnv and sx.ts::date = l.work_date and sx.role = 'noshift');
  delete from public.att_batches b where b.month = m and b.half = h and b.status = 'draft'
     and not exists (select 1 from public.att_lines l where l.batch_id = b.id);
  update public.att_batches set built_at = now(), updated_at = now() where month = m and half = h and status <> 'confirmed';

  return jsonb_build_object('ok', true, 'lines', n_lines, 'issues', n_issue, 'extra', n_extra, 'locked', n_locked,
    'batches', (select count(*) from public.att_batches where month = m and half = h),
    'message', format('%s ca · %s cần xem · %s dòng quẹt ngoài ca', n_lines, n_issue, n_extra));
end $$;
