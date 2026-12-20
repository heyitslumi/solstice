#!/usr/bin/env bash
# systemd supplies the environment and stops both sides of the pipeline.
set -euo pipefail

CF_BIN="$(command -v cloudflared || echo /usr/local/bin/cloudflared)"
LAST_URL=""
env -u DATABASE_URL "$CF_BIN" tunnel --url "http://127.0.0.1:${WEB_PORT:-5173}" --no-autoupdate 2>&1 |
while IFS= read -r line; do
  # Keep draining cloudflared output without storing a growing log on disk.
  [[ $line =~ https://[a-z0-9-]+\.trycloudflare\.com ]] || continue
  URL=${BASH_REMATCH[0]}
  [[ $URL != "$LAST_URL" ]] || continue
  echo "[tunnel] public URL: $URL"
  HOST="${URL#https://}"
  if psql -X -w "$DATABASE_URL" -q -c "INSERT INTO system_settings (key, value) VALUES ('app_url', '$URL'), ('webauthn_origin', '$URL'), ('webauthn_rp_id', '$HOST') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value" </dev/null 2>/dev/null; then
    echo "[tunnel] settings updated"
    LAST_URL=$URL
  else
    echo "[tunnel] settings update failed" >&2
  fi
done
