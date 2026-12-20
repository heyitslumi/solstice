#!/usr/bin/env bash
# Flags/templates self-check for install.sh (no system side effects).
# The check snippets below are intentionally single-quoted and eval'd.
# shellcheck disable=SC2016
set -u
cd "$(dirname "$0")/.." || exit 1
tmp=$(mktemp -d) || exit 1
trap 'rm -rf "$tmp"' EXIT
export SOLSTICE_LOG="$tmp/install.log"
# Load only definitions, never the privileged entry point (even when run as root).
sed '/^while \[ \$# -gt 0 \]/,/^done$/d; /^# Resolve the reverse proxy/,/^# Uninstall$/d; /^main "\$@"$/d' install.sh > "$tmp/functions"
# shellcheck disable=SC2317
check() { bash -c 'source "$1"; cd "$2"; eval "$3"' _ "$tmp/functions" "$tmp" "$1"; }
fails=0
t() { # t <name> <cmd...>
  local name="$1"; shift
  if "$@" >/dev/null 2>&1; then echo "ok - $name"; else echo "FAIL - $name"; fails=$((fails + 1)); fi
}
t_err() { # t_err <name> <expected-substring> <cmd...>  (expects failure + stderr match)
  local name="$1" want="$2"; shift 2
  local out
  out="$("$@" 2>&1 >/dev/null)"
  if [[ $? != 0 && "$out" == *"$want"* ]]; then echo "ok - $name"; else echo "FAIL - $name (stderr: $out)"; fails=$((fails + 1)); fi
}

# --proxy validation dies in arg parsing with a specific message
t_err "--proxy traefik rejected with 'unknown proxy'" "unknown proxy" bash install.sh --proxy traefik --yes
t_err "--proxy empty rejected" "unknown proxy" bash install.sh --proxy
t "--proxy nginx accepted (help exits 0)" bash install.sh --proxy nginx --help
t "--no-caddy alias still accepted" bash install.sh --no-caddy --help
t "--tunnel-token accepted" bash install.sh --tunnel-token eyJabc --help
t "--tunnel-login accepted" bash install.sh --tunnel-login --help
t_err "--tunnel-login without a hostname dies before install" "pass --domain HOST" \
  check 'HAVE_TTY=0; TUNNEL=1; TUNNEL_MODE=login; prompt_config'
t_err "purge needs uninstall" "--purge requires" bash install.sh --purge --proxy invalid
t_err "upgrade conflicts with uninstall" "cannot combine" bash install.sh --upgrade --uninstall --proxy invalid
for host in 'https://example.org' 'x..org' '-bad.org' 'a.b:80' 'a&b.org' $'a.b\nbad'; do
  t_err "reject malformed hostname" "invalid domain" check "validate_domain $(printf %q "$host")"
done
t "accept valid hostname" check 'validate_domain a-1.panel.example.com'
t "preserve external database on rerun" check '
  ENV_FILE=api.env; echo DATABASE_URL=postgres://remote/db > api.env
  apt-get() { exit 1; }; su() { exit 1; }; psql() { [[ $1 == postgres://remote/db ]]; }
  setup_database; [[ $DB_URL == postgres://remote/db && $DB_LOCAL == 0 ]]'
t "no public URL without a hostname" check 'PROXY=none; [[ -z $(public_url) ]]'
t "no destructive git reset or parent chmod" bash -c '! grep -Eq "reset --hard|chmod a\\+x" install.sh'
t "leave shared cloudflared alone" bash -c '! grep -Eq "cloudflared service (un)?install|--now cloudflared|/etc/cloudflared/" install.sh'
t_err "--tunnel-token without value rejected" "unknown tunnel token" bash install.sh --tunnel-token
if bash install.sh --help 2>&1 | grep -q -- '--proxy'; then
  echo "ok - help text mentions --proxy"
else
  echo "FAIL - help text mentions --proxy"
  fails=$((fails + 1))
fi

# `curl ... | bash` feeds the script in on stdin, so the script must never
# replace fd 0 — bash reads the remaining script from it and hangs mid-file.
if grep -qE 'exec[[:space:]]*<[[:space:]]*/dev/tty' install.sh; then
  echo "FAIL - install.sh reuses fd 0 (exec </dev/tty) and will hang when piped"
  fails=$((fails + 1))
else
  echo "ok - install.sh never replaces stdin (safe to pipe)"
fi
# Interactive detection must not depend on stdin (piped runs) nor be evaluated
# inside a step (stdout is the log there, so it always says "no tty").
if awk '/^have_tty\(\)/,/^}/' install.sh | grep -q -- '-t 0'; then
  echo "FAIL - have_tty requires stdin to be a tty"
  fails=$((fails + 1))
elif ! grep -q 'HAVE_TTY=1' install.sh; then
  echo "FAIL - terminal capability is never captured at startup"
  fails=$((fails + 1))
else
  echo "ok - have_tty is decided at startup, not per step"
fi
# A piped 40 KB script is the size that used to break; prove the real thing runs.
out="$(bash -s -- --help < install.sh 2>&1 | head -1)"
if [[ "$out" == "Solstice panel installer" ]]; then
  echo "ok - piped run reaches usage without hanging"
else
  echo "FAIL - piped run did not reach usage (got: $out)"
  fails=$((fails + 1))
fi

# Templates exist and carry the directives the panel needs
for f in deploy/nginx-vhost.conf.template deploy/apache-vhost.conf.template; do
  if [ -f "$f" ]; then echo "ok - $f exists"; else echo "FAIL - $f exists"; fails=$((fails + 1)); fi
done
nginx=$(sed -e 's/__DOMAIN__/panel.example.com/g' -e 's/__API_PORT__/8788/g' -e 's|__APP_DIR__|/opt/solstice|g' deploy/nginx-vhost.conf.template 2>/dev/null || true)
apache=$(sed -e 's/__DOMAIN__/panel.example.com/g' -e 's/__API_PORT__/8788/g' -e 's|__APP_DIR__|/opt/solstice|g' deploy/apache-vhost.conf.template 2>/dev/null || true)
t "nginx template: no unrendered placeholders" env grep -vq '__' <<<"$nginx"
t "nginx template: API proxy with websockets" env grep -Eq 'proxy_pass http://127.0.0.1:8788|Upgrade' <<<"$nginx"
t "nginx template: SPA fallback" env grep -q 'index.html' <<<"$nginx"
t "apache template: no unrendered placeholders" env grep -vq '__' <<<"$apache"
t "apache template: directory permissions" env grep -q 'Require all granted' <<<"$apache"
t "apache template: websocket proxy modules" env grep -Eq 'proxy_wstunnel|ws://' <<<"$apache"

# Uninstall must stop units one at a time: systemctl fails the whole batch if an
# optional unit (e.g. solstice-cloudflared) is absent, leaving the API running.
uninstall_block=$(sed -n '/^uninstall() {/,/^}/p' install.sh)
t "uninstall disables each unit separately" grep -q 'for unit in solstice-api.service' <<<"$uninstall_block"

echo "$fails failures"
exit $((fails > 0))
