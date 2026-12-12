# Stage 6: security groups

Course page: **Lab: secure the Thendral Tasks network** (`s06-lab`), and the
incident page **Incident: the page does not load** (`s06-breakfix`).

## What you build

Two security groups in `tt-vpc`, which later stages reuse:

| Group | For | Inbound |
|---|---|---|
| `tt-web-sg` | the web server (stage 7 on) | from your variant card; **no** port 22 |
| `tt-db-sg` | the database (stage 10 on) | PostgreSQL, TCP 5432, **only from `tt-web-sg`** |

Tag both `Project=ThendralTasks`, `Stage=06`.

## Commands

```bash
./lab start 6        # your variant card
# build the two groups (console or CLI, as the lessons show)
./lab verify 6       # read-only checks
./lab report 6       # for your cohort review
```

No `tt-vpc` yet? Build the end of stage 5 first: `./lab checkpoint 05` (free).

## Incident lab

```bash
./lab breakfix 6             # creates a small, separate, broken test server (billed hourly)
./lab verify 6 --breakfix    # when you think it works
./lab cleanup 6 --breakfix   # straight after
```

## Cost

Security groups are free. The incident lab runs one small EC2 instance until
you clean it up.
