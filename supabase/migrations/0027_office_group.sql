-- OFFICE: Audit, Marketing (Event Staff) and Sale Project ▸ Project Team are assigned to TAs like one brand.
-- STORE: the other Sale Project positions (Cashier …), which belong to the store side but to no single brand.
-- A responsibilities row can now use brand_code 'OFFICE' or 'STORE' for these request types; '*' and brand codes work as before.
-- Nothing stored on a ticket changes: the group is worked out from its type and position. Safe to re-run.

create or replace function private.ticket_group(t public.tickets) returns text
language sql immutable set search_path = '' as $$
  select case when t.type::text in ('audit', 'marketing') then 'OFFICE'
              when t.type::text = 'sale_project' then case when lower(btrim(coalesce(t.position, ''))) = 'project team' then 'OFFICE' else 'STORE' end
              else t.brand_code end $$;

create or replace function private.covers(r public.responsibilities, t public.tickets) returns boolean
language sql immutable set search_path = '' as $$
  select r.ticket_type = t.type and (r.brand_code = '*' or r.brand_code = t.brand_code or r.brand_code = private.ticket_group(t)) and (r.region = '*' or r.region = t.region) $$;
