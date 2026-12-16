# Local test kit

Needs Postgres 16 and Node 20+.

```bash
# start a throwaway Postgres on /tmp:5499 and load the schema
PG=/usr/lib/postgresql/16/bin; mkdir -p /tmp/pg && $PG/initdb -D /tmp/pg -A trust -U postgres
$PG/pg_ctl -D /tmp/pg -o '-p 5499 -k /tmp' start
psql -h /tmp -p 5499 -U postgres -c "create database ptr"
for f in stub.sql ../supabase/migrations/0001_schema.sql ../supabase/migrations/0002_logic.sql ../supabase/migrations/0004_seed.sql ../supabase/migrations/0005_sync.sql; do
  psql -h /tmp -p 5499 -U postgres -d ptr -v ON_ERROR_STOP=1 -f $f; done
npm install pg
node db.test.js        # 95 scenario checks (roles, approval, assignment, reduce/cancel, audit pool, expiry…)
node import.test.js    # RRT import + mirror view
node e2e-seed.js && node mockserver.js &   # local stand-in for Supabase on :8787 (test passwords only)
node e2e.js phone && node e2e-seed.js && node e2e.js desktop   # 39-step browser walkthrough (Playwright + Chrome)
```

`stub.sql` imitates Supabase's `auth` schema and roles. `0003_cron.sql` is skipped locally (pg_cron exists only on Supabase).
