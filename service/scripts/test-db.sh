#!/usr/bin/env bash
# Starts a throwaway Postgres cluster on a free port, creates an owner role and a
# service login role (member of registry_app), runs the tests, then removes it.
# Needs Postgres 14+ binaries (initdb, pg_ctl) on PATH or in /usr/lib/postgresql/*/bin.
set -euo pipefail
cd "$(dirname "$0")/.."
PGBIN=$(dirname "$(command -v initdb 2>/dev/null || ls -d /usr/lib/postgresql/*/bin/initdb | tail -1)")
DIR=$(mktemp -d)
PORT=${TEST_PG_PORT:-55432}
RUN=()
if [ "$(id -u)" = 0 ]; then chown -R postgres "$DIR"; RUN=(sudo -u postgres); fi
"${RUN[@]}" "$PGBIN/initdb" -D "$DIR/data" -U registry_owner --auth=trust >/dev/null
"${RUN[@]}" "$PGBIN/pg_ctl" -D "$DIR/data" -o "-p $PORT -k $DIR -c listen_addresses=127.0.0.1" -l "$DIR/log" -w start >/dev/null
trap '"${RUN[@]}" "$PGBIN/pg_ctl" -D "$DIR/data" -m fast stop >/dev/null; rm -rf "$DIR"' EXIT
psql -h 127.0.0.1 -p "$PORT" -U registry_owner -d postgres -qc "CREATE DATABASE registry_test"
# registry_app is created by the migration; the login role joins it after migrating, in the test setup below.
export TEST_OWNER_URL="postgres://registry_owner@127.0.0.1:$PORT/registry_test"
node -e "
import('./src/db.ts').then(async ({ connect, migrate }) => {
  const db = connect(process.env.TEST_OWNER_URL); await migrate(db);
  await db.query(\"DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='registry_test_app') THEN CREATE ROLE registry_test_app LOGIN IN ROLE registry_app; END IF; END \$\$\");
  await db.end();
});"
export TEST_APP_URL="postgres://registry_test_app@127.0.0.1:$PORT/registry_test"
node --test 'test/**/*.test.ts'
