#!/usr/bin/env bash
# E9.1 e2e boot: real API on a fresh database + seeded fixtures + Maestro flows.
#
# This is frontend/e2e's boot pattern (see frontend/e2e/playwright.config.ts)
# without Playwright: a fresh SQLite file in a scratch directory, uvicorn from
# the repository venv, registration open, activation on, mail delivered to a
# file mailbox the seeder reads like a person would.
#
# Prerequisites (once per machine):
#   - the app installed on a connected device/simulator as a build that talks
#     to this API: EXPO_PUBLIC_API_BASE=http://127.0.0.1:8765 (bundled by Metro
#     at build time — rebuild with the variable set to change it). On Android
#     the script runs `adb reverse` so 127.0.0.1 reaches the host.
#   - the Maestro CLI (https://maestro.mobile.dev) on PATH, or MAESTRO set.
#
# Flows run one at a time in a fixed order: quick-add.yaml mutates the book and
# must come after the read-only ones.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
port="${PYMONEY_E2E_API_PORT:-8765}"
python="${PYMONEY_E2E_PYTHON:-$root/.venv/bin/python}"
maestro="${MAESTRO:-$(command -v maestro || echo "$HOME/.maestro/bin/maestro")}"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/pymoney-e2e-XXXXXX")"
database="$scratch/e2e.sqlite"
mailbox="$scratch/mail.jsonl"

flows=(login balances spending search quick-add)

cleanup() {
  [[ -n "${api_pid:-}" ]] && kill "$api_pid" 2>/dev/null || true
}
trap cleanup EXIT

if [[ ! -x "$maestro" ]]; then
  echo "Maestro CLI not found (looked for '$maestro')." >&2
  echo "Install it from https://maestro.mobile.dev or set MAESTRO=/path/to/maestro." >&2
  exit 1
fi

# -- the API, frontend/e2e's webServer block ----------------------------------
"$python" -m pymoney.store.migrate --url "sqlite+pysqlite:///$database"
PYMONEY_DATABASE_URL="sqlite+pysqlite:///$database" \
PYMONEY_COOKIE_SECURE=0 \
PYMONEY_ALLOW_REGISTRATION=1 \
PYMONEY_QUOTE_INTERVAL_MINUTES=0 \
PYMONEY_MAINTENANCE_INTERVAL_MINUTES=0 \
PYMONEY_REQUIRE_ACTIVATION=1 \
PYMONEY_AUTH_RATE_LOGIN_PER_CLIENT=0 \
PYMONEY_AUTH_RATE_MAIL_PER_CLIENT=0 \
PYMONEY_MAIL_BACKEND=file \
PYMONEY_MAIL_FILE="$mailbox" \
PYMONEY_PUBLIC_URL="http://127.0.0.1:$port" \
  "$python" -m uvicorn pymoney.api:app --host 127.0.0.1 --port "$port" --log-level warning &
api_pid=$!

for _ in $(seq 100); do
  if curl -fsS "http://127.0.0.1:$port/health" >/dev/null 2>&1; then break; fi
  sleep 0.2
done
curl -fsS "http://127.0.0.1:$port/health" >/dev/null

# -- fixtures the flows assert on ---------------------------------------------
"$python" "$here/seed.py" "http://127.0.0.1:$port" "$mailbox"

# -- device plumbing: Android reaches the host through adb reverse ------------
if command -v adb >/dev/null 2>&1 && adb devices | grep -qE '\tdevice$'; then
  adb reverse "tcp:$port" "tcp:$port" >/dev/null
fi

# -- the flows, in a fixed order (quick-add mutates; it goes last) ------------
for flow in "${flows[@]}"; do
  echo "--- $flow"
  "$maestro" test "$here/$flow.yaml"
done
