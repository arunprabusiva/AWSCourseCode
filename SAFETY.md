# Safety, cost and cleanup

Read this before you create anything.

## Rules

1. **Never use the root user** for labs. It is for a handful of account tasks.
   `lab init` refuses to run as root.
2. **A budget with an email alert comes first** (stage 2). `lab checkpoint`,
   `lab launch` and `lab breakfix` create nothing until a budget exists.
3. **Never open SSH (port 22) to the whole internet** (`0.0.0.0/0`). The course
   uses Session Manager, which needs no open port.
4. **No long-term access keys** on your laptop. Use CloudShell or
   `aws sso login`.
5. **Tag everything** you create by hand, as the lesson says:
   `Project=ThendralTasks`, `Stage=<NN>`, `Name=<name from the lesson>`. Tags are
   how cleanup and your bill find lab resources.

## What costs money

Each lab page starts with a cost banner:

| Banner | Means |
|---|---|
| **Free** | Not billed (for example IAM, VPCs, subnets, security groups, route tables). |
| **Small** | One small instance, billed (or using Free Tier credits) every hour it runs. Clean up the same day. |
| **Billable** | Billed until you delete it (for example RDS, load balancers, CloudFront). Clean up when you stop for the day if the page says so. |

Prices change and differ by Region; the banner links to the pricing page. AWS
changed its Free Tier for new accounts in 2025: check what your account
includes on the [AWS Free Tier page](https://aws.amazon.com/free/).

The labs never create NAT gateways or EKS clusters; the lessons explain them
without building them.

## Cleanup

- Incident labs: clean up **as soon as you have fixed them**:
  `./lab cleanup <stage> --breakfix`.
- Stopping the course for a while: `./lab cleanup --all`, then
  `./lab leftovers` should report nothing.
- Anything you created without tags will not show in `lab leftovers`. Check
  the **Billing and Cost Management** console at the end of each month.

If something keeps costing money and you cannot find it, ask in your cohort
channel or email your instructor. Include `./lab leftovers` output, never
your passwords or keys.
