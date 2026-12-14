#!/bin/sh
# deploy/codedeploy/scripts/start.sh: record the release, then start the API
set -eu
RELEASE=$(cat /opt/thendral/api/RELEASE)
mkdir -p /etc/systemd/system/thendral-api.service.d
printf '[Service]\nEnvironment=APP_VERSION=%s\n' "$RELEASE" > /etc/systemd/system/thendral-api.service.d/release.conf
systemctl daemon-reload
systemctl restart thendral-api
