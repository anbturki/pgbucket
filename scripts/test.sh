#!/bin/sh
# Runs the end-to-end test against the quickstart's own containers, on their own ports, and removes them.
set -eu
cd "$(dirname "$0")/.."

work="$(mktemp -d)"
env_file="$work/env"
export STORAGE_PORT=3957 POSTGRES_PORT=3958 S3_PORT=3959

compose() {
  docker compose -p pgbucket-test --env-file "$env_file" \
    -f compose.yaml -f server/test/compose.yaml "$@"
}

finish() {
  status=$?
  [ "$status" -eq 0 ] || compose logs --tail 50 server || true
  compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
}

sh scripts/setup.sh "$env_file"
trap finish EXIT
trap 'exit 130' INT TERM
compose up --detach --build --wait
set -a
. "$env_file"
set +a
bun test server/test
