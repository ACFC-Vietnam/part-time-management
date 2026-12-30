-- 0025: View 2 "by shift" — outstanding shifts and hours per store × shift for one period. Needs 0023. Safe to re-run.
-- Read-only (stable): it only selects, so Supabase may run it in a read-only transaction.
--
-- A shift line is "complete" when it has an In and an Out after TA adjustments (scan, Liền ca / registration standard time,
-- or adj_in / adj_out). Planned hours = standard shift length; counted hours = within-shift hours (all 4 types, not converted).
-- Outstanding hours = Σ max(0, planned − counted) per line.

create or replace function public.pt_att_shifts(month text, half int) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); m date := to_date(month, 'YYYY-MM');
begin
  return jsonb_build_object('ok', true, 'rows', coalesce((
    select jsonb_agg(r order by r->>'label', r->>'shift')
      from (select jsonb_build_object(
                'batch', b.id, 'label', b.label, 'status', b.status,
                'shift', to_char(l.std_start, 'HH24:MI') || '–' || to_char(l.std_end, 'HH24:MI'),
                'shifts', count(*),
                'done', count(*) filter (where coalesce(l.adj_in, l.scan_in) is not null and coalesce(l.adj_out, l.scan_out) is not null),
                'open', count(*) filter (where coalesce(l.adj_in, l.scan_in) is null or coalesce(l.adj_out, l.scan_out) is null),
                'noScan', count(*) filter (where 'no_scan' = any(l.flags) and l.adj_in is null and l.adj_out is null),
                'days', count(distinct l.work_date),
                'people', count(distinct l.msnv),
                'planned', round(sum(extract(epoch from (l.std_end - l.std_start)) / 3600)::numeric, 2),
                'counted', round(sum(l.w_reg_day + l.w_reg_night + l.w_hol_day + l.w_hol_night), 2),
                'missing', round(sum(greatest(0, extract(epoch from (l.std_end - l.std_start)) / 3600
                                                  - (l.w_reg_day + l.w_reg_night + l.w_hol_day + l.w_hol_night))), 2),
                'plannedConv', sum(l.planned_conv), 'conv', sum(l.w_conv)) r
              from public.att_batches b join public.att_lines l on l.batch_id = b.id
             where b.month = m and b.half = pt_att_shifts.half and l.kind = 'shift' and l.std_start is not null
               and private.att_can_see(b)
             group by b.id, b.label, b.status, to_char(l.std_start, 'HH24:MI'), to_char(l.std_end, 'HH24:MI')) x), '[]'));
end $$;

revoke all on function public.pt_att_shifts(text, int) from public, anon;
grant execute on function public.pt_att_shifts(text, int) to authenticated;
