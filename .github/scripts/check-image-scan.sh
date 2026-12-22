#!/bin/bash
# Stage 23: stops a release when the ECR scan of its image reports critical problems.
#   check-image-scan.sh <repository> <tag>
# The repository scans on push (stage 22). Needs ecr:DescribeImageScanFindings on it.
# ALLOW_CRITICAL=true releases anyway, for when no fix exists yet and the team accepts the risk.
set -euo pipefail

repository=$1
tag=$2
error=$(mktemp)
trap 'rm -f "$error"' EXIT

for _ in $(seq 30); do
  if result=$(aws ecr describe-image-scan-findings --repository-name "$repository" --image-id imageTag="$tag" \
      --query '[imageScanStatus.status, imageScanFindings.findingSeverityCounts.CRITICAL]' --output text 2>"$error"); then
    read -r status critical <<< "$result"
  elif grep -q ScanNotFoundException "$error"; then
    status=PENDING # The scan has not started yet.
  else
    cat "$error" >&2
    exit 1
  fi
  case "$status" in
    COMPLETE | ACTIVE) # ACTIVE: enhanced scanning, which keeps watching the image.
      if [[ "$critical" == None ]]; then
        echo "The scan of $repository:$tag found no critical problems."
      elif [[ "${ALLOW_CRITICAL:-}" == true ]]; then
        echo "::warning::$repository:$tag has $critical critical problem(s); releasing because ALLOW_CRITICAL_FINDINGS is true."
      else
        echo "::error::$repository:$tag has $critical critical problem(s). Read them in ECR, then rebuild on a newer base image."
        exit 1
      fi
      exit 0
      ;;
    PENDING | IN_PROGRESS) sleep "${SCAN_WAIT:-10}" ;;
    *)
      echo "::error::ECR could not scan $repository:$tag (status $status)."
      exit 1
      ;;
  esac
done
echo "::error::No scan result for $repository:$tag. Is scan on push enabled for the repository (stage 22)?"
exit 1
