# Thendral Tasks launch review

Copy this file to the root of your fork in stage 28 and fill it in. Each check needs
**evidence**: a screenshot or the command and its output. Never paste account IDs, keys or
passwords you would not show in an interview.

Name: ______  Region: ______  Date: ______  Release (`/api/info` version): ______

## Checks

| # | Check | Evidence |
| --- | --- | --- |
| 1 | Edge: HTTPS answers 200; HTTP redirects to HTTPS | |
| 2 | Side door closed: tt-alb does not answer directly | |
| 3 | App: `storage` is postgres, latest version, 2 ECS tasks in two zones | |
| 4 | Scaling: service auto scaling min 2, max 6, CPU target tracking | |
| 5 | Data: tt-db private, encrypted, 7-day backups, 5432 only from tt-api-task-sg | |
| 6 | Secrets: the task definition uses the RDS-managed secret; no password in `environment` | |
| 7 | Identity: least-privilege roles; no active external access findings | |
| 8 | Monitoring: 5xx, unhealthy hosts (tt-api-tg) and storage alarms, all OK, all to tt-alerts | |
| 9 | Audit: tt-trail in all Regions; tt-sg-changes rule enabled | |
| 10 | Detection: GuardDuty on; tt-guardduty-high sends to tt-alerts | |
| 11 | Release: a merged change deployed by the workflow | |
| 12 | Tags: every `tt-` resource has `Project=ThendralTasks` | |

## Architecture

(Your diagram: CloudFront → WAF → tt-alb → ECS tt-api → tt-db, plus S3, alerts and audit.)

## Monthly cost estimate

| Service | What drives it | Estimate |
| --- | --- | --- |
| | | |
| **Total** | | |

## The launch review questions

Your answers in plain words, about two minutes each (stage 28, "The launch review questions").

## Clean-up

| Resource | Deleted on |
| --- | --- |
| | |

Daily cost reached zero on: ______
