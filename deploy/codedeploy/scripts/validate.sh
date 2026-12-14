#!/bin/sh
# deploy/codedeploy/scripts/validate.sh: healthy within a minute, or fail
for _ in $(seq 20); do
  curl -fsS http://localhost/api/health && exit 0
  sleep 3
done
exit 1
