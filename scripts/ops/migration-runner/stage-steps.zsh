# hone-migrate stage steps: the parts of a stage that need no credential. Called by driver.exp, one step per call.
# Prints what it did; exits non-zero with a "STOP:" line when a step refuses. It never connects to a database, never
# reads a credential and never deletes anything: earlier per-run folders are MOVED aside, cleanups are PRINTED only.
setopt NO_NOMATCH NULL_GLOB 2>/dev/null
set -u
umask 077
R=$HOME/hone-s1
LIB=${0:A:h}/runner-lib.mjs
stop() { print -r -- "STOP: $*"; exit 1; }
sha() { shasum -a 256 -- "$1" 2>/dev/null | cut -d' ' -f1; }
lib() { node "$LIB" "$@"; }
sums_of() { awk -v f="$2" '$2==f{print $1}' "$1/SHA256SUMS.txt"; }

step=${1:-}; shift 2>/dev/null
case "$step" in
  # fetch-meta FROM N V S SEAL META: the stage's seal file and the sealed metadata the runner reads, each checked against the seal
  fetch-meta)
    FROM=$1 N=$2 V=$3 S=$4 SEAL=$5 META=$6
    H=${FROM%%:*}; P=${FROM#*:}
    T=$(mktemp -d "$R/runner-v2/fetch.XXXXXX") || stop "mktemp failed"
    M="$P/stage-$N/stage-$S-mac"
    scp -q "$H:$P/stage-$N/SEAL-SHA256SUMS" "$H:$P/out/$S/SHA256SUMS.txt" "$H:$P/out/$S/EXPECT.json" \
      "$H:$P/builder/gate-packs/$V/measured.json" "$H:$P/builder/gate-packs/$V/expected.json" \
      "$H:$M/window-reads-$S/g12-$S-preflight-$S.sql" "$H:$M/runner/stages/$S.conf" "$H:$M/s1-apply-$S-online/s1-apply-$S-online.sh" \
      "$H:$M/window-reads-s1-$S/run-window-read-macos.sh" "$H:$M/window-reads-s1-$S/window-s1read-$S.sh" "$T/" \
      || { rm -rf "$T"; stop "$V: could not fetch the sealed files of stage $N from the package source"; }
    [ "$(sha "$T/SEAL-SHA256SUMS")" = "$SEAL" ] || { rm -rf "$T"; stop "$V: the seal file is not the seal named in the stages file (seal changed: do not continue, tell OPS)"; }
    for pair in "SHA256SUMS.txt:../out/$S/SHA256SUMS.txt" "EXPECT.json:../out/$S/EXPECT.json" "measured.json:../builder/gate-packs/$V/measured.json" "expected.json:../builder/gate-packs/$V/expected.json"; do
      want=$(lib seal-lookup "$T/SEAL-SHA256SUMS" "${pair#*:}") || { rm -rf "$T"; stop "$V: ${pair#*:} is not listed in the seal"; }
      [ "$(sha "$T/${pair%%:*}")" = "$want" ] || { rm -rf "$T"; stop "$V: ${pair#*:} does not match the seal"; }
    done
    for pair in "g12-$S-preflight-$S.sql:window-reads-$S/g12-$S-preflight-$S.sql" "$S.conf:runner/stages/$S.conf" "s1-apply-$S-online.sh:s1-apply-$S-online/s1-apply-$S-online.sh" \
      "run-window-read-macos.sh:window-reads-s1-$S/run-window-read-macos.sh" "window-s1read-$S.sh:window-reads-s1-$S/window-s1read-$S.sh"; do
      want=$(awk -v f="${pair#*:}" '$2==f{print $1}' "$T/SHA256SUMS.txt")
      [ -n "$want" ] && [ "$(sha "$T/${pair%%:*}")" = "$want" ] || { rm -rf "$T"; stop "$V: ${pair#*:} does not match the sealed SHA256SUMS.txt"; }
    done
    mkdir -p -m 700 "$META" || stop "cannot create $META"
    for f in SEAL-SHA256SUMS SHA256SUMS.txt EXPECT.json measured.json expected.json; do mv -f "$T/$f" "$META/$f" || stop "cannot keep $f"; done
    mv -f "$T/g12-$S-preflight-$S.sql" "$META/g12.sql" && mv -f "$T/$S.conf" "$META/stage.conf" && mv -f "$T/s1-apply-$S-online.sh" "$META/apply.sh" \
      && mv -f "$T/run-window-read-macos.sh" "$META/run-window-read.sh" && mv -f "$T/window-s1read-$S.sh" "$META/s1read.sh" || stop "cannot keep the stage files"
    rm -rf "$T"
    print -r -- "$V: seal ${SEAL[1,12]}... matches the stages file; SHA256SUMS.txt, EXPECT.json, measured.json, expected.json match the seal; the preflight, the stage conf, the apply script and the read-back runner match SHA256SUMS.txt"
    ;;
  # markers: refuse while a stage is in flight or a login failed
  markers)
    for m in "$R/s1-apply/APPLY-STATE" "$R/s1-apply/FAILED-LOGIN"; do
      { [ -e "$m" ] || [ -L "$m" ]; } && stop "$m is present: $(head -c 160 "$m" 2>/dev/null | tr -d '\n'). An earlier push is UNKNOWN or not reconciled, or a login failed. Do not rerun; tell OPS."
    done
    print -r -- "no APPLY-STATE marker and no FAILED-LOGIN tombstone"
    ;;
  # move-aside TS: earlier per-run folders (the sealed scripts' stale-folder guard patterns) go, unchanged, to a sibling folder
  move-aside)
    A="$HOME/hone-s1-earlier-runs-$1"; n=0
    for p in "$R"/s1read.* "$R"/online.* "$R"/s1apply.* "$R"/one-command/run.*; do
      case "$p" in "$R/one-command/"*) d="$A/one-command" ;; *) d="$A" ;; esac
      mkdir -p -m 700 "$d" || stop "cannot create $d"
      mv -n -- "$p" "$d/" || stop "could not move $p aside"
      [ -e "$p" ] && stop "$p is still in place after the move"
      print -r -- "moved aside: $p -> $d/"; n=$((n+1))
    done
    left=( "$R"/s1read.* "$R"/online.* "$R"/s1apply.* "$R"/one-command/run.* )
    [ ${#left} = 0 ] || stop "an earlier per-run folder is still in $R: ${left[1]}"
    print -r -- "earlier per-run folders moved aside: $n (nothing deleted)"
    ;;
  # install FROM N S META LOG: the sealed installer, checked against SHA256SUMS.txt; its leftover-conf notes collapsed
  install)
    FROM=$1 N=$2 S=$3 META=$4 LOG=$5
    MACDIR="$FROM/stage-$N/stage-$S-mac"
    scp -q "$MACDIR/install-$S-online.sh" "$R/install-$S-online.sh" || stop "could not fetch the installer"
    [ "$(sha "$R/install-$S-online.sh")" = "$(sums_of "$META" "install-$S-online.sh")" ] || stop "the installer does not match SHA256SUMS.txt"
    bash "$R/install-$S-online.sh" "$MACDIR" > "$LOG" 2>&1; rc=$?
    lib notes "$LOG" > "$LOG.shown" || stop "cannot read the installer output"
    grep -v '^LEFTOVER-CONF ' "$LOG.shown"
    confs=( $(sed -n 's/^LEFTOVER-CONF //p' "$LOG.shown") )
    if [ ${#confs} -gt 0 ]; then
      L=""; for p in $confs; do L="$L ${(q)p}"; done
      print -r -- "PRINTED ONLY (never run), for after OPS has recorded this run:"; print -r -- "ls -d --$L"; print -r -- "rm --$L"
    fi
    rm -f "$LOG.shown"
    k=$(( $(grep -c . "$META/SHA256SUMS.txt") - 1 ))
    [ "$rc" = 0 ] && grep -Eq "^INSTALLED $k of $k pinned files" "$LOG" || stop "the installer did not finish with INSTALLED $k of $k (exit $rc); the full output is in $LOG"
    ;;
  # verify-pins S META [24h]: every installed file by sha256 in place, and supabase-go against the sealed apply script's pin
  verify-pins)
    S=$1 META=$2 SCOPE=${3:-all}
    n=0; bad=0
    while read -r want f; do
      [ -n "$f" ] || continue
      [ "$f" = "install-$S-online.sh" ] && continue
      [ "$SCOPE" = 24h ] && case "$f" in window-reads-s1-$S/*) ;; *) continue ;; esac
      n=$((n+1))
      if [ -f "$R/$f" ] && [ ! -L "$R/$f" ] && [ "$(sha "$R/$f")" = "$want" ]; then :; else print -r -- "BAD   $f"; bad=1; fi
    done < "$META/SHA256SUMS.txt"
    [ "$bad" = 0 ] && [ "$n" -gt 0 ] || stop "$n checked: a pinned file is missing or differs (BAD above)"
    go=$(sed -n 's/^GO_SHA=\([0-9a-f]\{64\}\)$/\1/p' "$META/apply.sh")
    [ -n "$go" ] && [ "$(sha "$R/supabase-cli/supabase-go")" = "$go" ] || stop "supabase-go is missing or its sha256 is not the sealed pin"
    print -r -- "=== $n pinned files and supabase-go verified by sha256 in place ==="
    ;;
  # reconcile S: the sealed reconcile script (no connection, no credential); prints the new reconcile record
  reconcile)
    S=$1
    before=( "$R"/s1-apply/RECONCILE-* )
    ( cd "$R" && /bin/bash "$R/s1-apply-$S-online/s1-reconcile-$S-online.sh" ) </dev/null 2>&1; rc=$?
    [ "$rc" = 0 ] || stop "the reconcile script refused or failed (exit $rc); the marker stays"
    { [ -e "$R/s1-apply/APPLY-STATE" ] || [ -L "$R/s1-apply/APPLY-STATE" ]; } && stop "the reconcile script exited 0 but the marker is still present"
    after=( "$R"/s1-apply/RECONCILE-* )
    new=( ${after:|before} )
    [ ${#new} = 1 ] || stop "expected exactly one new reconcile record, found ${#new}"
    print -r -- "RECORD_FILE ${new[1]}"
    ;;
  # ledger V S RECORD_FILE: which reconcile record belongs to which stage (the sealed records do not name the stage)
  ledger)
    V=$1 S=$2 F=$3
    lib record "$F" >/dev/null || stop "$F is not a reconcile record"
    mkdir -p -m 700 "$R/runner-v2/applied" || stop "cannot create the ledger folder"
    print -r -- "$V $S $F" > "$R/runner-v2/applied/$V" || stop "cannot write the ledger"
    print -r -- "ledger: $V -> $F"
    ;;
  *) stop "unknown step $step" ;;
esac
