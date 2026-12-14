#!/bin/sh
# Builds the release bundle that every lab can deploy:
#   api/            the API with production dependencies, and a RELEASE file
#   frontend/dist/  the built React app
#   appspec.yml, scripts/   (from v21) the CodeDeploy files
# Usage: .github/scripts/build-bundle.sh <version> <output.zip>
set -eu
VERSION=$1
OUT=$2
ROOT=$(pwd)
rm -rf bundle && mkdir -p bundle/api bundle/frontend
(cd app/frontend && npm ci && npm run build)
cp app/api/package.json app/api/package-lock.json app/api/server.js bundle/api/
(cd bundle/api && npm ci --omit=dev)
cp -r app/frontend/dist bundle/frontend/dist
printf '%s\n' "$VERSION" > bundle/api/RELEASE
if [ -d deploy/codedeploy ]; then cp -r deploy/codedeploy/. bundle/; fi
(cd bundle && zip -qr "$ROOT/$OUT" .)
echo "Built $OUT for $VERSION"
