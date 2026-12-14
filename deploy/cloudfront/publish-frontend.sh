#!/bin/sh
# Stage 26: build the React frontend and publish it to the tt-frontend bucket behind CloudFront.
# Usage, from the repository root:
#   deploy/cloudfront/publish-frontend.sh tt-frontend-<account> <distribution-id>
# Files in assets/ have a content hash in their names, so only index.html needs invalidating.
set -eu
BUCKET=${1:?usage: publish-frontend.sh <bucket> <distribution-id>}
DISTRIBUTION=${2:?usage: publish-frontend.sh <bucket> <distribution-id>}
(cd app/frontend && npm ci && npm run build)
aws s3 sync app/frontend/dist/assets "s3://$BUCKET/assets/" \
  --cache-control "public, max-age=31536000, immutable"
aws s3 sync app/frontend/dist "s3://$BUCKET/" --delete --exclude "assets/*" \
  --cache-control "no-cache"
aws cloudfront create-invalidation --distribution-id "$DISTRIBUTION" --paths "/index.html" \
  --query Invalidation.Id --output text
echo "Published to s3://$BUCKET; CloudFront serves the new index.html within a minute or two."
