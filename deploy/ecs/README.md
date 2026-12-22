# ECS on Fargate (stage 23)

`task-definition.example.json` is the task definition from the stage 23 pages, with
example values (account `111122223333`, Region `ap-south-1`, an example database host and
secret ARN). Replace those with yours before registering it:

```bash
aws ecs register-task-definition --cli-input-json file://deploy/ecs/task-definition.example.json
```

What it does: two settings come from the RDS-managed secret (`DB_USER`, `DB_PASSWORD`,
injected by ECS through the execution role), and the command builds `DATABASE_URL` from
them before starting `node server.js`, URL-encoding the password.

## Deploying new versions

[`.github/workflows/deploy-ecs.yml`](../../.github/workflows/deploy-ecs.yml) runs the API and
frontend tests, builds the image, pushes `tt-api:<commit>` to ECR, waits for the repository's scan and
stops if it reports a critical problem, makes a new revision of the **current** `tt-api` task
definition with that image, and updates the `tt-api` service in `tt-cluster`, waiting until
it is stable. It runs on every push to `main` (or from the **Actions** tab) once the
repository variables `AWS_DEPLOY_ROLE_ARN`, `AWS_REGION` and `ECS_CLUSTER` are set; setting
`ECS_CLUSTER` also switches off stage 21's CodeDeploy workflow. The role
needs ECR push, `ecr:DescribeImageScanFindings`, `ecs:RegisterTaskDefinition`, `ecs:DescribeTaskDefinition`,
`ecs:UpdateService`, `ecs:DescribeServices` and `iam:PassRole` on `tt-ecs-execution-role`.

If the scan stops a release, read the findings in ECR and rebuild on a newer base image. When no fix
exists yet and the team accepts the risk, set the repository variable `ALLOW_CRITICAL_FINDINGS` to
`true`, and delete it once a fix is out.
