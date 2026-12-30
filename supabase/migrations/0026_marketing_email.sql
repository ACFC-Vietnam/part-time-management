-- Marketing signs in with personal company e-mails (two logins only: Store, E-mail).
-- A person belongs to the Marketing group whose CODE equals profiles.dept_code; the old shared accounts keep matching by username.
-- Works on top of 0017 with or without 0018–0025. Run again after any re-run of 0017. Safe to re-run.

create or replace function private.mkt_group(p public.profiles) returns jsonb
language sql stable security definer set search_path = '' as $$
  select g from jsonb_array_elements(coalesce(private.setting('depts'), '[]'::jsonb)) g
   where p.requester_kind::text = 'marketing' and (g->>2 = p.username or (p.dept_code is not null and g->>1 = p.dept_code))
   order by (g->>2 = p.username) desc nulls last limit 1 $$;
revoke all on function private.mkt_group(public.profiles) from public;

do $mig$
declare
  c record; def text; n int;
begin
  for c in select * from (values
    ('public.pt_session()',
     $a$(select g->>0 from jsonb_array_elements(coalesce(private.setting('depts'), '[]'::jsonb)) g where g->>2 = me.username limit 1)$a$,
     $b$(private.mkt_group(me)->>0)$b$),
    ('public.pt_session()',
     $a$coalesce((select g->3 from jsonb_array_elements(coalesce(private.setting('depts'), '[]'::jsonb)) g where g->>2 = me.username and jsonb_typeof(g->3) = 'array' limit 1), '[]'::jsonb)$a$,
     $b$coalesce(case when jsonb_typeof(private.mkt_group(me)->3) = 'array' then private.mkt_group(me)->3 end, '[]'::jsonb)$b$),
    ('create_ticket',
     $a$select g->3 into grp_brands from jsonb_array_elements(coalesce(private.setting('depts'), '[]'::jsonb)) g where g->>2 = req.username limit 1;$a$,
     $b$grp_brands := private.mkt_group(req)->3;$b$),
    ('pt_forgot',
     $a$pr.requester_kind::text not in ('audit','project') then$a$,
     $b$pr.requester_kind::text not in ('audit','project') and pr.username not like '%@%' then$b$)
  ) v(fn, old, new) loop
    select count(*), max(pg_get_functiondef(p.oid)) into n, def from pg_proc p join pg_namespace s on s.oid = p.pronamespace
     where s.nspname in ('public','private') and p.proname = replace(replace(c.fn, 'public.', ''), '()', '');
    if n <> 1 then raise exception '0026: % functions named %', n, c.fn; end if;
    if position(c.new in def) > 0 then continue; end if;
    if position(c.old in def) = 0 then raise exception '0026: text to replace not found in %', c.fn; end if;
    execute replace(def, c.old, c.new);
  end loop;
end $mig$;
