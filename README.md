# ACFC Part-time Request 2.0

Website for part-time staffing requests at ACFC: stores, Finance/Audit and Marketing request shifts, HRBP approves, TA assigns.

- **Live site:** https://acfc-vietnam.github.io/part-time-management/
- **Backend:** Supabase project `acfc-parttime` (Singapore). The database rules and functions are in `supabase/`.
- **Google sync:** `apps-script/` (stores + part-timers hourly, nightly mirror/backup, one-off RRT import).
- **Setup / runbook:** [SETUP.md](SETUP.md) · **Tests:** [test/README.md](test/README.md)

No secrets live in this repository. `config.js` holds only the public project URL and publishable key; every action is checked in the database.
