# Releases

The course uses this repository in **releases named after stages**. The major
number is the stage where that code arrives (v10 is the first release, so it also
serves stages 4–9); a fix only raises the minor number.

| Release | Use it for stages | What it adds |
| --- | --- | --- |
| **v10** | 4–11 | The app (API, frontend, weekly-export job), `app/deploy` (systemd, Nginx), `Jenkinsfile` (side lesson), release automation |
| **v12** | 12 | `config/`: the Ansible playbook, its Nginx template and an inventory |
| **v13** | 13 | `app/deploy/fetch-config.sh` and `parameter-store.conf`: `DATABASE_URL` from Parameter Store at every start |
| **v14** | 14–19 | `app/deploy/fetch-config.py` and `rds-secret.conf`: `DATABASE_URL` built from the RDS-managed secret |
| **v20** | 20 | `infra/cloudformation/network.yaml` (the Terraform network was already in `infra/terraform`) |
| **v21** | 21 | `deploy/codedeploy/` (AppSpec and hooks), `.github/workflows/deploy.yml` (OIDC, CodeDeploy), `buildspec.yml`; bundles now carry the AppSpec |
| **v22** | 22 | `Dockerfile`, `.dockerignore`, `compose.yaml`; CI builds the image and runs the app with PostgreSQL |
| **v23** | 23 | `deploy/ecs/` (example task definition), `.github/workflows/deploy-ecs.yml` (build, push to ECR, roll out to ECS) |
| **v24** | 24 | `k8s/`: ConfigMap, Secret, the API Deployment and Service, PostgreSQL for kind; CI deploys it to a kind cluster |
| **v25** | 25 | `k8s/eks/`: StorageClass, the `alb` IngressClass and the Ingress for EKS Auto Mode |
| **v26** | 26–28 | `deploy/cloudfront/publish-frontend.sh`, and `docs/LAUNCH-REVIEW.md` for the capstone |

Stages without a row change no code: use the release above them (stage 15 uses v14).

## Get a release

- **Latest fixes of one release:** `git clone -b release/v14 https://github.com/arunprabusiva/AWSCourseCode.git`
  (the branch `release/vNN` always holds the newest `vNN.x`).
- **An exact version:** `git checkout v14.1`.
- **Without Git:** download `thendral-tasks-vNN.M.zip` from
  [Releases](https://github.com/arunprabusiva/AWSCourseCode/releases).

Your own fork (stage 9) starts from `main`, which always contains every release.

- **The container image (v22 and later):** every release tag also publishes
  `ghcr.io/arunprabusiva/thendral-tasks-api:<tag>` (and `:vNN` for the newest `vNN.x`). In stage 23,
  a learner who cannot run Docker can copy it into their own ECR repository instead of building it:
  `docker pull`, `docker tag`, `docker push` from CloudShell, which has Docker.

## The release bundle

Each GitHub release has a ready-to-deploy zip, built and tested by
`.github/workflows/release.yml` (no AWS access):

```plaintext
thendral-tasks-v14.0.zip
├── api/              server.js, package.json, node_modules (production only), RELEASE
├── frontend/dist/    the built React app
├── appspec.yml       (from v21) CodeDeploy
└── scripts/          (from v21) CodeDeploy hooks
```

`/api/info` shows the version from `api/RELEASE` unless `APP_VERSION` is set.
`SHA256SUMS` lets you check the download: `sha256sum -c SHA256SUMS`.

## For maintainers: making a fix

1. Fix it on the oldest affected `release/vNN` branch, with a test.
2. Tag the next minor (`git tag v14.1 && git push origin v14.1`); the release workflow publishes it.
3. Apply the same fix to every later `release/vNN` and to `main`, each with its own minor tag.
