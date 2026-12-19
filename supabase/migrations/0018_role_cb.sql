-- 0018: C&B roles for Phase 2 (timesheet + payroll export, decisions § O).
--   cb_lead: View 1 (hours + pay), rates / multipliers / pay threshold / pay calendar, monthly cap, export.
--   cb     : export + read-only views of CONFIRMED periods only.
-- On its own because a new enum value cannot be used in the same transaction that adds it (same as 0016).
alter type public.user_role add value if not exists 'cb_lead';
alter type public.user_role add value if not exists 'cb';
