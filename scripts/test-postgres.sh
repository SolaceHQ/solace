#!/usr/bin/env bash
# Run the concurrency tests against a real, throwaway Postgres (many pooled connections in parallel,
# real row and advisory locks), through the same `pg` driver path production uses.
#
# Starts a temporary cluster on a random local port in a temporary directory, runs
# the *.pg.test.ts files (ingest concurrency, case storage, workspace redemption, error logs) with DATABASE_URL
# pointing at it, then stops and deletes it.
# Needs the Postgres server binaries (initdb, pg_ctl); set PG_BIN if they are not on PATH.
# Touches no other database and no configuration.
set -euo pipefail

PG_BIN="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
[[ -x "$PG_BIN/initdb" ]] || { echo "initdb not found; set PG_BIN" >&2; exit 1; }

DIR="$(mktemp -d)"
PORT="$(( 20000 + RANDOM % 20000 ))"
RUN_AS=()
if [[ "$(id -u)" == 0 ]]; then
  # initdb refuses to run as root; use the postgres system user.
  id postgres >/dev/null 2>&1 || { echo "running as root needs a 'postgres' user" >&2; exit 1; }
  chown postgres "$DIR"
  RUN_AS=(runuser -u postgres --)
fi
cleanup() {
  "${RUN_AS[@]}" "$PG_BIN/pg_ctl" -D "$DIR/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$DIR"
}
trap cleanup EXIT

"${RUN_AS[@]}" "$PG_BIN/initdb" -D "$DIR/data" -U solace --auth=trust -E UTF8 >/dev/null
"${RUN_AS[@]}" "$PG_BIN/pg_ctl" -D "$DIR/data" -l "$DIR/log" -w \
  -o "-p $PORT -k $DIR -c listen_addresses=127.0.0.1 -c max_connections=50 -c fsync=off" start >/dev/null
"${RUN_AS[@]}" "$PG_BIN/createdb" -h 127.0.0.1 -p "$PORT" -U solace solace_test

export SOLACE_TEST_PG_URL="postgresql://solace@127.0.0.1:$PORT/solace_test?sslmode=disable"
npx vitest run src/lib/ingest/concurrency.pg.test.ts src/lib/discovery/cases.pg.test.ts src/lib/workspace/sessions.pg.test.ts src/lib/server/logError.pg.test.ts "$@"
