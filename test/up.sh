#!/bin/sh
# start local Postgres + mock server if they are not running (test-only)
PG=/usr/lib/postgresql/16/bin
psql -h /tmp -p 5499 -U postgres -d ptr -Atc "select 1" >/dev/null 2>&1 || { su postgres -c "$PG/pg_ctl -D /tmp/pg -o '-p 5499 -k /tmp' -l /tmp/pg.log start" >/dev/null 2>&1; sleep 2; }
curl -s -o /dev/null localhost:8787/ || { (cd /home/claude/ptr2/test && node mockserver.js > /tmp/mock.log 2>&1 &) ; sleep 1; }
