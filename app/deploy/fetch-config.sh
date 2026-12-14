#!/bin/sh
# Stage 13: read DATABASE_URL from Parameter Store when the service starts.
# Install:  sudo install -m 755 fetch-config.sh /opt/thendral/fetch-config.sh
# systemd runs it before the API (see parameter-store.conf). It writes the value
# to /run/thendral/env, which lives in memory only and is readable by the service only.
set -eu
NAME=${DB_PARAMETER:-/tt/prod/database-url}
URL=$(aws ssm get-parameter --name "$NAME" --with-decryption \
      --query Parameter.Value --output text)
umask 077
printf 'DATABASE_URL=%s\n' "$URL" > /run/thendral/env
