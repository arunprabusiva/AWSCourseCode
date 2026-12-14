# Deployment files

| Folder | Stage | What it is |
| --- | --- | --- |
| [`codedeploy`](codedeploy) | 21 | `appspec.yml` and its hook scripts; copied to the root of every release bundle |
| [`ecs`](ecs) | 23 | An example task definition, and how `deploy-ecs.yml` rolls out new images |
| [`cloudfront`](cloudfront) | 26 | `publish-frontend.sh`: the frontend to S3, cached right, and a CloudFront invalidation |

The pipeline that uses them is [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml)
(GitHub Actions) or [`buildspec.yml`](../buildspec.yml) (CodeBuild). The one-server files from
stages 10–14 are in [`app/deploy`](../app/deploy).
