# CloudFront and S3 (stage 26)

`publish-frontend.sh` builds the frontend and uploads it to your `tt-frontend-<account>`
bucket: hashed files under `assets/` are cached for a year, `index.html` is never cached,
files no longer in the build are deleted, and CloudFront is told to fetch `index.html` again.

```bash
deploy/cloudfront/publish-frontend.sh tt-frontend-111122223333 EDFDVBD6EXAMPLE
```

It needs `s3:ListBucket`, `s3:PutObject`, `s3:DeleteObject` on the bucket and
`cloudfront:CreateInvalidation` on the distribution. The API is not involved: CloudFront
sends `/api/*` to tt-alb.
