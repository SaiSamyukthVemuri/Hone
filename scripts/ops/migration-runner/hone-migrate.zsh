# hone-migrate: the production migration runner for Sam's Mac (zsh). One command per stage or per batch of stages.
# It drives the SEALED stage scripts unchanged (the apply script, which runs the four pre-push reads, the dry run, the
# one push and the read-back; then the reconcile script). Only this runner layer is new; the sealed packages are not.
#
#   /bin/zsh -n hone-migrate.zsh && /bin/zsh hone-migrate.zsh apply    --stages STAGES.conf --from LOGIN@HOST:/path/to/package
#   /bin/zsh -n hone-migrate.zsh && /bin/zsh hone-migrate.zsh readback --stages STAGES.conf --stage VVVV
#   /bin/zsh -n hone-migrate.zsh && /bin/zsh hone-migrate.zsh read24h  --stages STAGES.conf
#
# STAGES.conf lists the stages in apply order, one line each: STAGE <n> <version> <package id> <seal sha256>.
# One stage: the phrase is  APPLY <version> SEAL <seal>.  Several: APPLY BATCH <first>-<last> SEAL <batch seal>, where the
# batch seal is the sha256 over the ordered lines "<version> <package id> <seal>\n". Both come from the operator's sheet.
#
# You type, once per run: the project ref, the access token and the database password (all hidden), then the phrase.
# They stay in the driver's memory (expect variables), are typed into the sealed scripts' own hidden prompts through a
# pty, are masked out of every file the runner writes, and are cleared on exit. They are never an argument, never in
# the environment of a sealed script, never in a file. The package source and the stages file hold no secret.
# Nothing is ever retried. After a push starts, any failure or interruption is UNKNOWN: the APPLY-STATE marker stays,
# that stage still gets a FINAL RESULT, and only "readback --stage <that stage>" may reconcile it.
# 24-hour read (Sam's decision, 7 Dec 2026): for a batch, the LAST applied stage's 24-hour PASS (its history holds every
# earlier stage once and its catalog fingerprint covers them) is the 24-hour read of the whole batch. The earlier stages
# print "covered by <last stage> 24h PASS" only when that PASS happened, and "NOT A PASS" otherwise.
setopt NO_NOMATCH 2>/dev/null
set -u
umask 077
HERE=${0:A:h}
stop() { print -r -- "STOP: $*" >&2; exit 2; }

MODE=${1:-}; shift 2>/dev/null
STAGES=""; FROM=""; ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --stages) STAGES=${2:-}; shift 2 ;;
    --from) FROM=${2:-}; shift 2 ;;
    --stage) ONLY=${2:-}; shift 2 ;;
    *) stop "unknown argument: $1" ;;
  esac
done
case "$MODE" in
  apply) [ -n "$FROM" ] || stop "apply needs --from LOGIN@HOST:/path/to/package"; [ -z "$ONLY" ] || stop "apply takes no --stage" ;;
  readback) [ -n "$ONLY" ] || stop "readback needs --stage VVVV"; [ -z "$FROM" ] || stop "readback takes no --from" ;;
  read24h) [ -z "$FROM$ONLY" ] || stop "read24h takes only --stages" ;;
  *) stop "usage: hone-migrate.zsh apply|readback|read24h --stages FILE [--from LOGIN@HOST:/path] [--stage VVVV]" ;;
esac
[ -n "$STAGES" ] && [ -f "$STAGES" ] && [ ! -L "$STAGES" ] || stop "--stages must name a stages file"
STAGES=${STAGES:A}
case "$FROM" in '') ;; *@*:/*) ;; *) stop "--from must look like LOGIN@HOST:/path" ;; esac
case "$FROM$ONLY" in *[!A-Za-z0-9@:/._-]*) stop "--from or --stage has an unexpected character" ;; esac
case "$ONLY" in ''|[0-9][0-9][0-9][0-9]) ;; *) stop "--stage must be a 4-digit version" ;; esac

for t in expect node shasum scp awk sed grep find mktemp; do whence -p "$t" >/dev/null || stop "$t not found"; done
ZSHBIN=$(whence -p zsh) || stop "zsh not found"
nodev=$(node --version 2>/dev/null); nodev=${nodev#v}; nodev=${nodev%%.*}
case "$nodev" in ''|*[!0-9]*) stop "cannot read the node version" ;; esac
[ "$nodev" -ge 18 ] || stop "node is older than 18"
bad=$(env | sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p' | grep -E '^(SUPABASE_[A-Za-z0-9_]*|PG[A-Za-z0-9_]*|DATABASE_URL|E2E_SUPABASE_URL|HONE_[A-Za-z0-9_]*|NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR|BASH_ENV|ENV|DYLD_[A-Za-z0-9_]*|LD_PRELOAD|LD_LIBRARY_PATH|GITHUB_TOKEN|GH_TOKEN|HTTPS_PROXY|HTTP_PROXY|ALL_PROXY|NO_PROXY|https_proxy|http_proxy|all_proxy|no_proxy)$' | tr '\n' ' ')
[ -z "$bad" ] || stop "unset these variables first (names only): $bad"
[ -t 0 ] && [ -r /dev/tty ] || stop "run this in a terminal: it asks for hidden input"
R=$HOME/hone-s1
[ -d "$R" ] && [ ! -L "$R" ] || stop "$R is missing or a symlink"
chmod 700 "$R" || stop "cannot chmod $R"
for f in driver.exp stage-steps.zsh runner-lib.mjs perms-read.sh perms.sql perms-expected.json; do [ -f "$HERE/$f" ] && [ ! -L "$HERE/$f" ] || stop "$HERE/$f is missing"; done
print -r -- "hone-migrate $MODE: runner files sha256 $(for f in hone-migrate.zsh driver.exp stage-steps.zsh runner-lib.mjs perms-read.sh perms.sql perms-expected.json; do print -n "$f $(shasum -a 256 "$HERE/$f" | cut -c1-12) "; done)"
ulimit -c 0 || stop "cannot disable core dumps"
exec expect -f "$HERE/driver.exp" -- "$MODE" "$STAGES" "${FROM:--}" "${ONLY:--}" "$HERE" "$ZSHBIN"
