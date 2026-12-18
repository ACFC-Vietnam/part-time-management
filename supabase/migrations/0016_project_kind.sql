-- 0016: requester kind for the Operations Project Team (Sale Project requests, personal company email).
-- On its own because a new enum value cannot be used in the same transaction that adds it.
alter type public.requester_kind add value if not exists 'project';
