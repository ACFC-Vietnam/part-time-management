-- ACFC Part-time Request 2.0 — schema
-- Times are Vietnam local (Asia/Ho_Chi_Minh). Writes go through security-definer RPCs only (0002).

create schema if not exists private;
create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- types
create type public.user_role     as enum ('admin','manager','hrbp','ta_lead','ta','requester');
create type public.requester_kind as enum ('store','audit','marketing');
create type public.ticket_type   as enum ('store','audit','marketing','sale_project');
create type public.ticket_status as enum ('pending','approved','rejected','cancelled','expired');
create type public.slot_status   as enum ('open','filled','cancelled');

-- ---------------------------------------------------------------- reference data (synced from Google Sheets)
create table public.stores (
  id          bigint generated always as identity primary key,
  name        text not null unique,                 -- RRT store name, e.g. OWNDAYS SAIGON CENTER HCM
  brand_code  text not null,                        -- ODS, GAP …
  brand_name  text,
  city        text not null,
  region      text not null check (region in ('North','South')),
  mall_code   text,                                 -- shared machine fallback (E)
  mall_name   text,
  status      text not null default 'Open',         -- Store Info operating status
  login       text unique,                          -- auth username for the store PIN account
  synced_at   timestamptz not null default now()
);
create index stores_brand_idx on public.stores (brand_code);
create index stores_region_idx on public.stores (region);

create table public.people (                        -- part-timers; full CCCD / bank stay in Google
  msnv        text primary key check (msnv ~ '^[0-9]{6}$'),
  full_name   text not null,
  city        text,
  region      text check (region in ('North','South')),
  phone       text,
  cccd_last4  text check (cccd_last4 ~ '^[0-9]{4}$'),
  verified    boolean not null default true,
  active      boolean not null default true,
  synced_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------- accounts
create table public.profiles (
  id              uuid primary key references auth.users(id) on delete cascade,
  username        text not null unique check (username = lower(username)),
  display_name    text not null,
  role            public.user_role not null,
  requester_kind  public.requester_kind,           -- requesters only
  store_id        bigint references public.stores(id),
  dept_code       text,                             -- MKT for marketing requesters
  region          text check (region in ('North','South')),
  lead_id         uuid references public.profiles(id),  -- TA → their TA Lead
  active          boolean not null default true,
  must_change_pw  boolean not null default true,
  last_login_at   timestamptz,
  created_at      timestamptz not null default now(),
  check ((role = 'requester') = (requester_kind is not null)),
  check (requester_kind <> 'store' or store_id is not null)
);
create index profiles_lead_idx on public.profiles (lead_id);
create index profiles_store_idx on public.profiles (store_id);

-- "Ai phụ trách gì": ticket type × brand × region → TA
create table public.responsibilities (
  id          bigint generated always as identity primary key,
  ta_id       uuid not null references public.profiles(id) on delete cascade,
  ticket_type public.ticket_type not null,
  brand_code  text not null default '*',            -- '*' = every brand
  region      text not null default '*' check (region in ('North','South','*')),
  unique (ta_id, ticket_type, brand_code, region)
);
create index responsibilities_match_idx on public.responsibilities (ticket_type, brand_code, region);

create table public.events (                         -- Sale Project events, e.g. Super Sale 2026
  id        bigint generated always as identity primary key,
  name      text not null,
  starts_on date not null,
  ends_on   date not null check (ends_on >= starts_on),
  position  text not null default 'Sale Project Staff',
  enabled   boolean not null default false
);

create table public.reasons (
  id            bigint generated always as identity primary key,
  label         text not null,
  scope         text not null check (scope in ('store','audit','marketing','sale_project','all')),
  note_required boolean not null default false,
  sort          int not null default 100,
  active        boolean not null default true
);

create table public.settings (
  key   text primary key,
  value jsonb not null
);

-- ---------------------------------------------------------------- tickets
create table public.tickets (
  id             bigint generated always as identity primary key,
  code           text unique,
  type           public.ticket_type not null,
  event_id       bigint references public.events(id),
  requester_id   uuid references public.profiles(id),    -- null for imported RRT rows
  created_by     uuid references public.profiles(id),
  requester_label text,                                  -- "Cửa hàng …", "Audit: …", "Nhập từ RRT"
  region         text not null check (region in ('North','South')),
  city           text not null,
  store_id       bigint references public.stores(id),    -- null for an audit pool
  brand_code     text not null,                          -- store brand, or AUD for audit pools
  position       text not null,
  shift_start    time not null,
  shift_end      time not null check (shift_end <> shift_start),
  reason         text not null,
  note           text not null default '',
  urgent         boolean not null default false,
  urgent_reason  text,
  backdate       boolean not null default false,
  backdate_ref   text,
  status         public.ticket_status not null default 'pending',
  decided_by     uuid references public.profiles(id),
  decided_at     timestamptz,
  decision_note  text,
  cancel_reason  text,
  legacy_code    text,                                   -- RRT Request Code for imported rows
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check (type <> 'audit' or store_id is null),
  check (type = 'audit' or store_id is not null),
  check (type <> 'sale_project' or event_id is not null),
  check (not backdate or backdate_ref is not null)
);
create index tickets_requester_idx on public.tickets (requester_id);
create index tickets_status_idx on public.tickets (status);
create index tickets_match_idx on public.tickets (type, brand_code, region);
create index tickets_store_idx on public.tickets (store_id);
create index tickets_event_idx on public.tickets (event_id);
create index tickets_legacy_idx on public.tickets (legacy_code);

create table public.ticket_stores (                  -- audit pool store list
  ticket_id bigint not null references public.tickets(id) on delete cascade,
  store_id  bigint not null references public.stores(id),
  primary key (ticket_id, store_id)
);
create index ticket_stores_store_idx on public.ticket_stores (store_id);

create table public.ticket_days (
  ticket_id  bigint not null references public.tickets(id) on delete cascade,
  work_date  date not null,
  requested  int not null check (requested between 0 and 99),   -- as first asked
  headcount  int not null check (headcount between 0 and 99),   -- after reductions
  urgent     boolean not null default false,
  expired    boolean not null default false,
  primary key (ticket_id, work_date)
);
create index ticket_days_date_idx on public.ticket_days (work_date);

create table public.slots (                          -- one per person-day, created on approval
  id            bigint generated always as identity primary key,
  ticket_id     bigint not null references public.tickets(id) on delete cascade,
  work_date     date not null,
  seq           int not null,
  status        public.slot_status not null default 'open',
  cancelled_by  uuid references public.profiles(id),
  cancelled_at  timestamptz,
  cancel_reason text,
  legacy_id     text,                                -- RRT Request ID (Code_yyyyMMdd_NN)
  unique (ticket_id, work_date, seq)
);
create index slots_date_idx on public.slots (work_date);
create index slots_status_idx on public.slots (ticket_id, work_date, status);

create table public.assignments (
  id            bigint generated always as identity primary key,
  slot_id       bigint not null references public.slots(id) on delete cascade,
  msnv          text not null references public.people(msnv),
  assigned_by   uuid references public.profiles(id),
  assigned_by_name text not null,
  assigned_at   timestamptz not null default now(),
  released_at   timestamptz,
  released_by   uuid references public.profiles(id),
  release_reason text
);
create unique index assignments_one_active_per_slot on public.assignments (slot_id) where released_at is null;
create index assignments_msnv_active_idx on public.assignments (msnv) where released_at is null;
create index assignments_slot_idx on public.assignments (slot_id);
create index assignments_assigned_by_idx on public.assignments (assigned_by);

-- ---------------------------------------------------------------- log + inbox
create table public.ticket_log (
  id         bigint generated always as identity primary key,
  ticket_id  bigint references public.tickets(id) on delete cascade,
  actor_id   uuid references public.profiles(id),
  actor_name text,
  action     text not null,      -- submitted, approved, rejected, reduced, cancelled, assigned, released, expired, backdated, imported
  message    text not null,
  detail     jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index ticket_log_ticket_idx on public.ticket_log (ticket_id, created_at desc);

create table public.inbox (
  user_id  uuid not null references public.profiles(id) on delete cascade,
  log_id   bigint not null references public.ticket_log(id) on delete cascade,
  read_at  timestamptz,
  primary key (user_id, log_id)
);
create index inbox_unread_idx on public.inbox (user_id) where read_at is null;
create index inbox_log_idx on public.inbox (log_id);

create table public.sync_runs (
  id           bigint generated always as identity primary key,
  kind         text not null,    -- people, stores, mirror, import
  requested_by text,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  ok           boolean,
  message      text
);

-- ---------------------------------------------------------------- RLS: on everywhere; direct table access is read-only and narrow.
alter table public.stores           enable row level security;
alter table public.people           enable row level security;
alter table public.profiles         enable row level security;
alter table public.responsibilities enable row level security;
alter table public.events           enable row level security;
alter table public.reasons          enable row level security;
alter table public.settings         enable row level security;
alter table public.tickets          enable row level security;
alter table public.ticket_stores    enable row level security;
alter table public.ticket_days      enable row level security;
alter table public.slots            enable row level security;
alter table public.assignments      enable row level security;
alter table public.ticket_log       enable row level security;
alter table public.inbox            enable row level security;
alter table public.sync_runs        enable row level security;

-- Nothing for anon. The app reads through RPCs; these policies only let a signed-in user read their own profile.
revoke all on all tables in schema public from anon, authenticated;
grant select on public.profiles to authenticated;
create policy profiles_self on public.profiles for select to authenticated using (id = (select auth.uid()));
