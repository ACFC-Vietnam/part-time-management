-- 0020: punch machines → store / mall / Sale Project (decisions § O). Needs 0019. Safe to re-run.
-- Mall = stores.mall_name (every store has one; mall_code is filled on one store per mall only, checked live 19/12).
-- Corrections to malls belong in Master ▸ Store Info (the hourly sync overwrites stores).

alter table public.events add column if not exists machine_name text;          -- Sale Project machine (P5c)
alter table public.people add column if not exists verified_at timestamptz;    -- PT DB ▸ Processed Data AE "First verification time"

-- lower case, no Vietnamese accents, single spaces
create or replace function private.fold(s text) returns text
language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(translate(lower(coalesce(s, '')),
    'àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ',
    'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd'), '\s+', ' ', 'g')) $$;

create or replace function private.mall_key(s text) returns text
language sql immutable set search_path = '' as $$ select nullif(private.fold(s), '') $$;

create table if not exists public.machines (
  id          bigint generated always as identity primary key,
  name        text not null unique,                 -- as in the export, trimmed
  store_id    bigint references public.stores(id) on delete set null,
  mall_key    text,                                  -- private.mall_key(stores.mall_name)
  event_id    bigint references public.events(id) on delete set null,
  auto        boolean not null default true,         -- matched by name; false = set by hand in Admin
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  check (num_nonnulls(store_id, mall_key, event_id) <= 1)
);
alter table public.machines enable row level security;

-- Machine name "[City] [Brand] [Store part]", e.g. "HAN SWA VCC Ba Trieu" (old builder: MACHINE_PREFIX_TOKENS = 2).
-- Every word of the store part must appear in the store name (accents ignored). One store → store; several stores in
-- one mall → that mall; a Sale Project whose machine_name matches → the project. Otherwise left for Admin.
create or replace function private.machine_guess(nm text, out store_id bigint, out mall_key text, out event_id bigint)
language plpgsql stable security definer set search_path = '' as $$
declare toks text[] := regexp_split_to_array(private.fold(nm), ' '); part text[]; brand text; ids bigint[]; malls text[];
begin
  select e.id into event_id from public.events e where private.fold(e.machine_name) = private.fold(nm) order by e.starts_on desc limit 1;
  if event_id is not null then return; end if;
  if array_length(toks, 1) < 3 then return; end if;
  brand := toks[2]; part := toks[3:];
  select array_agg(s.id), array_agg(distinct private.mall_key(s.mall_name)) into ids, malls
    from public.stores s
   where (select bool_and((' ' || private.fold(s.name) || ' ') like ('% ' || w || ' %')) from unnest(part) w)
     and (private.fold(s.brand_code) = brand or not exists (
           select 1 from public.stores s2 where private.fold(s2.brand_code) = brand
              and (select bool_and((' ' || private.fold(s2.name) || ' ') like ('% ' || w || ' %')) from unnest(part) w)));
  if array_length(ids, 1) = 1 then store_id := ids[1];
  elsif array_length(ids, 1) > 1 and array_length(malls, 1) = 1 and malls[1] is not null then mall_key := malls[1];
  end if;
end $$;

-- Find or create the machine row for a name; refreshes an automatic match.
create or replace function private.machine_id(nm text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare n text := btrim(coalesce(nm, '')); mid bigint; g record;
begin
  if n = '' then return null; end if;
  select id into mid from public.machines where name = n;
  if mid is null then
    select * into g from private.machine_guess(n);
    insert into public.machines (name, store_id, mall_key, event_id) values (n, g.store_id, g.mall_key, g.event_id)
    on conflict (name) do update set last_seen = now() returning id into mid;
  else
    update public.machines set last_seen = now() where id = mid;
  end if;
  return mid;
end $$;

-- Does a machine count as "this shift's place"? Store / same mall / any store of an audit pool (or its mall) / the project.
create or replace function private.machine_fits(mid bigint, t public.tickets) returns boolean
language sql stable security definer set search_path = '' as $$
  with m as (select * from public.machines where id = mid),
  places as (
    select s.id, private.mall_key(s.mall_name) mk from public.stores s
     where s.id = t.store_id or s.id in (select ts.store_id from public.ticket_stores ts where ts.ticket_id = t.id))
  select case
    when (select count(*) from m) = 0 then true                                      -- no machine name: can't judge
    when (select num_nonnulls(store_id, mall_key, event_id) from m) = 0 then true    -- unknown machine: Admin maps it; no ⚠
    when t.type = 'sale_project' then (select event_id from m) = t.event_id
    else exists (select 1 from m, places p
                  where m.store_id = p.id or m.mall_key = p.mk
                     or (m.store_id is not null and private.mall_key((select mall_name from public.stores where id = m.store_id)) = p.mk))
  end $$;
