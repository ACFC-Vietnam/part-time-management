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

-- Words for matching: accents off, punctuation to spaces, common spellings unified (centre = center, aeon = aem).
create or replace function private.norm_words(s text) returns text
language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(private.fold(s), '[^a-z0-9]+', ' ', 'g'),
         '\mcentre\M', 'center', 'g'), '\maeon( mall)?\M', 'aem', 'g'), '\s+', ' ', 'g')) $$;

-- Machine name "[City] [Brand] [Store part]", e.g. "HAN Nike VCC Ba Trieu" (old builder: MACHINE_PREFIX_TOKENS = 2).
-- Brand-strict: the brand word must name a brand ("Nike" → NIK, "Levis" → LEV); then every store-part word must be in the
-- store name. One store → that store; several stores in one mall → the mall. If the brand word is not a brand, or no store
-- of that brand fits, the words may still point to ONE mall (→ mall), never to a single store. A Sale Project whose
-- machine_name matches → the project. Anything else is left for Admin ▸ Máy chấm công.
create or replace function private.machine_guess(nm text, out store_id bigint, out mall_key text, out event_id bigint)
language plpgsql stable security definer set search_path = '' as $$
declare toks text[] := regexp_split_to_array(private.norm_words(nm), ' '); tok text; brands text[]; part text[]; ids bigint[]; malls text[];
begin
  select e.id into event_id from public.events e where private.norm_words(e.machine_name) = private.norm_words(nm) order by e.starts_on desc limit 1;
  if event_id is not null then return; end if;
  if coalesce(array_length(toks, 1), 0) < 2 then return; end if;
  tok := toks[2];
  select array_agg(distinct s.brand_code) into brands from public.stores s
   where length(tok) >= 2 and (lower(s.brand_code) = tok or tok like lower(s.brand_code) || '%'
      or replace(private.norm_words(s.brand_name), ' ', '') like tok || '%');
  part := case when brands is not null then toks[3:] else toks[2:] end;
  if coalesce(array_length(part, 1), 0) = 0 then return; end if;
  if brands is not null then
    select array_agg(s.id), array_agg(distinct private.mall_key(s.mall_name)) into ids, malls
      from public.stores s
     where s.brand_code = any(brands)
       and (select bool_and((' ' || private.norm_words(s.name) || ' ') like ('% ' || w || ' %')) from unnest(part) w);
    if array_length(ids, 1) = 1 then store_id := ids[1]; return; end if;
    if array_length(ids, 1) > 1 then
      if array_length(malls, 1) = 1 and malls[1] is not null then mall_key := malls[1]; end if;
      return;
    end if;
  end if;
  -- no store of that brand fits: the place words may still name one mall
  select array_agg(distinct private.mall_key(s.mall_name)) into malls from public.stores s
   where (select bool_and((' ' || private.norm_words(s.name) || ' ') like ('% ' || w || ' %')) from unnest(part) w);
  if array_length(malls, 1) = 1 and malls[1] is not null then mall_key := malls[1]; end if;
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
