#!/bin/bash
# Runs check-image-scan.sh against a fake AWS CLI. Nothing touches AWS.
set -euo pipefail
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
export PATH="$WORK:$PATH" SCAN_WAIT=0

check() { # check <name> <expected exit code> <what the fake aws command does>
  local code=0
  printf '#!/bin/bash\n%s\n' "$3" > "$WORK/aws"
  chmod +x "$WORK/aws"
  "$(dirname "$0")/check-image-scan.sh" tt-api abc1234 > "$WORK/output" 2>&1 || code=$?
  if [[ "$code" != "$2" ]]; then
    echo "FAIL: $1: exit code $code, expected $2"
    cat "$WORK/output"
    exit 1
  fi
  echo "ok: $1"
}

check "no critical problems" 0 'printf "COMPLETE\tNone\n"'
check "critical problems stop the release" 1 'printf "COMPLETE\t2\n"'
ALLOW_CRITICAL=true check "an accepted risk is released" 0 'printf "COMPLETE\t2\n"'
check "enhanced scanning" 0 'printf "ACTIVE\tNone\n"'
check "missing permission" 1 'echo AccessDeniedException >&2; exit 254'
check "an image ECR cannot scan" 1 'printf "UNSUPPORTED_IMAGE\tNone\n"'
check "no scan at all" 1 'echo ScanNotFoundException >&2; exit 254'
check "a scan that starts late" 0 "echo x >> '$WORK/calls'
if [[ \$(wc -l < '$WORK/calls') -lt 3 ]]; then echo ScanNotFoundException >&2; exit 254; fi
printf 'COMPLETE\tNone\n'"
