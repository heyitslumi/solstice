#!/usr/bin/env bash
#
# Nightly logical backup of the Solstice database.
#
# Uses pg_dump's custom format rather than plain SQL so a restore can be selective
# and parallel, and so the archive carries its own table of contents. The dump is
# written to a temporary name and only moved into place on success, so a job that
# dies halfway cannot leave a truncated file that looks like a real backup.
#
# Usage: backup-db.sh [backup-directory]; override ENV_FILE for a manual install.

set -euo pipefail

umask 077
ENV_FILE=${ENV_FILE:-/etc/solstice/api.env}
BACKUP_DIR=${1-${BACKUP_DIR:-/var/backups/solstice}}
KEEP_DAYS=${KEEP_DAYS:-7}

if (( $# > 1 )) || [[ -z $BACKUP_DIR || $BACKUP_DIR == -* || ! $KEEP_DAYS =~ ^[0-9]+$ ]]; then
  echo "Usage: $0 [backup-directory] (KEEP_DAYS must be a nonnegative integer)" >&2
  exit 2
fi

if [ ! -f "$ENV_FILE" ]; then
  echo "backup: missing $ENV_FILE" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

STAMP="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
TARGET="$BACKUP_DIR/solstice-$STAMP.dump"
TEMP="$(mktemp "$TARGET.partial.XXXXXXXX")"
trap 'rm -f "$TEMP"' EXIT

# Preserve libpq options such as sslmode, keeping the password out of argv.
node - "$ENV_FILE" "$TEMP" <<'NODE'
const [, , file, temp] = process.argv
const { DATABASE_URL } = require('node:util').parseEnv(require('node:fs').readFileSync(file, 'utf8'))
const url = URL.parse(DATABASE_URL)
if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || url.pathname.length < 2) {
  console.error('backup: missing or invalid DATABASE_URL in', file)
  process.exit(1)
}
process.env.PGPASSWORD = url.searchParams.get('password') ?? decodeURIComponent(url.password)
url.password = ''
if (url.searchParams.has('password')) url.searchParams.delete('password')
const result = require('node:child_process').spawnSync('pg_dump', [
  '--no-password', '--format=custom', '--no-owner', '--no-privileges', `--file=${temp}`, url.href
], { stdio: 'inherit' })
if (result.error) console.error('backup: cannot run pg_dump:', result.error.code)
process.exit(result.status ?? 1)
NODE

# A dump that cannot be listed is not a dump. pg_restore --list reads the archive
# table of contents, which is cheap and catches a truncated or empty file.
if ! pg_restore --list "$TEMP" > /dev/null 2>&1; then
  echo "backup: archive is unreadable, discarding" >&2
  exit 1
fi

mv "$TEMP" "$TARGET"
echo "backup: wrote $(du -h "$TARGET" | cut -f1) to $TARGET"

echo "backup: pruning anything older than $KEEP_DAYS days"
find "$BACKUP_DIR" -maxdepth 1 -name 'solstice-*.dump' -type f -mtime "+$KEEP_DAYS" -print -delete

echo "backup: done, $(find "$BACKUP_DIR" -maxdepth 1 -name 'solstice-*.dump' -type f | wc -l) archive(s) kept"
