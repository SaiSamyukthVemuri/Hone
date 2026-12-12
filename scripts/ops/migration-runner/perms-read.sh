# hone-migrate perms read (bash; started by driver.exp through a pty, never by hand). READ-ONLY.
# Runs perms.sql once through a byte-identical copy of the stage's SEALED run-window-read-macos.sh (session pooler only,
# pinned supabase-go, its own read-only statement checks), the same way the sealed read-back does.
# usage: perms-read.sh META_DIR PERMS_SQL
# It asks for the access token and the database password on /dev/tty, hidden (the driver types them once echo is off),
# exports them only to that one sealed call, and unsets them on every exit. A failed login writes the sealed FAILED-LOGIN
# tombstone, so no sealed script and no runner step logs in again until OPS decides.
set -u
umask 077
ROOT="$HOME/hone-s1"
TOMB="$ROOT/s1-read/FAILED-LOGIN"
cleanup() { unset SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD; stty echo </dev/tty >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'echo "STOP: interrupted; credentials cleared. Do not retry." >&2; exit 130' INT TERM HUP QUIT
die() { echo "STOP: $*" >&2; exit 1; }
sha() { shasum -a 256 -- "$1" | cut -d' ' -f1; }
strip() { LC_ALL=C sed $'s/\033\\[[0-9;]*[A-Za-z]//g' "$1"; }
mask() { LC_ALL=C sed -E -e 's#postgres(ql)?://[^ ]*#<url>#g' -e 's#([Uu]ser|[Hh]ost|[Hh]ostaddr|[Dd]bname)=[^ ,)]*#\1=<masked>#g' -e 's#([Uu]ser|[Rr]ole) "[^"]*"#\1 <masked>#g' -e 's#[A-Za-z0-9.-]*\.(supabase\.(co|com)|amazonaws\.com|invalid)#<host>#g'; }
is_auth_failure() { strip "$1" | grep -qiE 'authenticat|28P01|28000|password|banned|circuit|SASL|tenant or user not found'; }

[ $# -eq 2 ] || die "usage: perms-read.sh META_DIR PERMS_SQL"
META=$1; SQL=$2
for t in "$TOMB" "$ROOT/s1-apply/FAILED-LOGIN"; do { [ -e "$t" ] || [ -L "$t" ]; } && die "$t is present: a login failed earlier. Nothing was attempted; tell OPS."; done
for f in run-window-read.sh s1read.sh apply.sh SHA256SUMS.txt; do [ -f "$META/$f" ] && [ ! -L "$META/$f" ] || die "$META/$f is missing"; done
[ -f "$SQL" ] && [ ! -L "$SQL" ] || die "$SQL is missing"
want=$(awk '$2 ~ /^window-reads-s1-[^\/]*\/run-window-read-macos\.sh$/ {print $1}' "$META/SHA256SUMS.txt")
[ -n "$want" ] && [ "$(sha "$META/run-window-read.sh")" = "$want" ] || die "the sealed run-window-read-macos.sh copy does not match SHA256SUMS.txt"
want=$(awk '$2 ~ /^window-reads-s1-[^\/]*\/window-s1read-[^\/]*\.sh$/ {print $1}' "$META/SHA256SUMS.txt")
[ -n "$want" ] && [ "$(sha "$META/s1read.sh")" = "$want" ] || die "the sealed read-back copy does not match SHA256SUMS.txt"
REF=$(sed -n 's/^REF=\([a-z0-9]*\)$/\1/p' "$META/s1read.sh")
POOLER_URL=$(sed -n 's/^POOLER_URL="\(postgresql:\/\/postgres\.\)\$REF\(@[^"]*:5432\/postgres\)"$/\1'"$REF"'\2/p' "$META/s1read.sh")
[ -n "$REF" ] && [ -n "$POOLER_URL" ] || die "the sealed read-back names no project ref or session pooler"
BIN="$ROOT/supabase-cli/supabase-go"
GO=$(sed -n 's/^GO_SHA=\([0-9a-f]\{64\}\)$/\1/p' "$META/apply.sh")
[ -n "$GO" ] && [ -f "$BIN" ] && [ "$(sha "$BIN")" = "$GO" ] || die "supabase-go is missing or is not the sealed pin"

WORK=$(mktemp -d "$ROOT/runner-v2/perms.XXXXXX") || die "mktemp failed"
READS="$WORK/reads"; LINK="$WORK/linked"; RES="$WORK/results"; LOGS="$WORK/logs"
mkdir -p "$READS" "$LINK/supabase/.temp" "$RES" "$LOGS" || die "mkdir failed"
cp "$META/run-window-read.sh" "$READS/run-window-read-macos.sh" && cp "$SQL" "$READS/perms.sql" || die "copy failed"
printf '%s  perms.sql\n' "$(sha "$READS/perms.sql")" > "$READS/MANIFEST.sha256" || die "manifest failed"
printf '%s\n' "$REF" > "$LINK/supabase/.temp/project-ref" || die "write project-ref failed"
printf '%s' "$POOLER_URL" > "$LINK/supabase/.temp/pooler-url" || die "write pooler-url failed"
printf '%s\n' v2.102.0 > "$LINK/supabase/.temp/cli-latest" || die "write cli-latest failed"
[ -r /dev/tty ] || die "no terminal for private entry"

IFS= read -rs -p "Supabase access token (not shown): " SUPABASE_ACCESS_TOKEN </dev/tty || die "could not read the access token"
echo >&2
IFS= read -rs -p "Database password (not shown): " SUPABASE_DB_PASSWORD </dev/tty || die "could not read the database password"
echo >&2
[ -n "$SUPABASE_ACCESS_TOKEN" ] && [ -n "$SUPABASE_DB_PASSWORD" ] || die "an empty credential"
rc=0
( export SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD; cd "$LINK" && env HONE_WINDOW_PROJECT_REF="$REF" HONE_SUPABASE_BIN="$BIN" HONE_WINDOW_RESULT_DIR="$RES" \
    SUPABASE_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 /bin/bash "$READS/run-window-read-macos.sh" perms.sql ) </dev/null 2>"$LOGS/perms.err" || rc=$?
unset SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD
mask < "$LOGS/perms.err" > "$LOGS/perms.err.m" && mv "$LOGS/perms.err.m" "$LOGS/perms.err" || die "could not mask the log"
if grep -qiE 'login role|unban|network.?ban|reset.*password' "$LOGS/perms.err" || { [ "$rc" != 0 ] && is_auth_failure "$LOGS/perms.err"; }; then
  mkdir -p "$ROOT/s1-read"; printf 'failed login at %s on file perms.sql (hone-migrate)\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$TOMB"
  die "perms.sql: a login failure was recorded in $TOMB. Do not retry; do not reset the password; do not unban. Tell OPS."
fi
grep -qiE 'permission denied|42501' "$LOGS/perms.err" && die "perms.sql: a permission refusal was reported (log: $LOGS/perms.err)"
[ "$rc" = 0 ] || { tail -n 5 "$LOGS/perms.err" >&2; die "perms.sql failed (exit $rc); nothing else was run (log: $LOGS/perms.err)"; }
[ -f "$RES/perms.json" ] || die "perms.sql: no result"
echo "PERMS RESULT $RES/perms.json"
