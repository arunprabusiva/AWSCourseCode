# AWS from Zero to Production: course code

Everything you run in the CloudSchool course **AWS from Zero to Production**:
the sample app, the labs and the `lab` helper. The course pages explain each
step; this repository holds the code, so you always run the real thing.

## What is here

| Folder | What it is | First used |
| --- | --- | --- |
| [`app/frontend`](app/frontend) | **Thendral Tasks** web frontend (React) | stage 4 |
| [`app/api`](app/api) | Thendral Tasks REST API (Node.js), in memory or PostgreSQL | stage 4 |
| [`app/jobs`](app/jobs) | Background jobs (Python, AWS Lambda) | stage 19 |
| [`labs`](labs) | One folder per lab: checks, variants, cleanup, incident drills | stage 2 |
| [`checkpoints`](checkpoints) | CloudFormation templates that build "the result of stage N" | stage 6 |
| [`tools/lab`](tools/lab) | The `lab` helper (Node.js, no npm packages; uses the AWS CLI) | stage 5 |

More folders arrive as the course grows: [`app/deploy`](app/deploy) holds the
one-server deployment files (stage 10) and [`infra/terraform`](infra/terraform)
the Terraform version of the network (stage 20).

## Releases

Each stage uses a **release** of this repository, named after the stage that
first needs it (`v10`, `v14`, `v22`...). Fixes raise only the minor number, and
`release/vNN` always holds the latest. Every release has a ready-to-deploy zip.
See [RELEASES.md](RELEASES.md).

## Run the app on your computer (stage 4)

You need [Node.js 20 or later](https://nodejs.org/).

```bash
cd app/frontend && npm install && npm run build   # builds the React app into dist/
cd ../api && node server.js                       # http://localhost:3000
```

The API keeps tasks in memory until you give it a database
(`DATABASE_URL=postgres://…`, stage 10). See [app/api/README.md](app/api/README.md).

## Labs

Labs run in **your own AWS account**. Read [SAFETY.md](SAFETY.md) first, then
[SETUP.md](SETUP.md). In short, in AWS CloudShell:

```bash
git clone https://github.com/arunprabusiva/AWSCourseCode.git aws-course
cd aws-course
./lab init --name "Your Name"
./lab start 5        # your task card
./lab verify 5       # read-only checks of what you built
./lab cleanup 5      # delete what the stage created
```

Stage 16 can also build its starting point for you (a running app and its database), and take
everything away again when you stop:

```bash
./lab launch 16      # creates the servers and database the lab starts from; asks first
./lab end 16         # deletes them, and what you built in the lab
```

`./lab verify` covers stages 2, 3 and 5 to 28, and `./lab report all` lists them all in one table.
Stages 0, 1 and 4 have no check: they create nothing in AWS. Stages 9, 12 and 24 also look at your public
fork: tell the tool once with `./lab init --github <your GitHub name>`. Stages 15, 20 and 24 end by
deleting what you built, so verify **before** you clean up.

Every lab says what it costs before it creates anything. Labs marked **Watch**
are walkthroughs only: nothing is created in your account.

| Badge | Meaning |
| --- | --- |
| Hands-on (free) | Built in your account within the Free Tier, or with services that cost nothing |
| Hands-on (uses a little of your credits) | A small cost while it runs; the lab ends with cleanup |
| Watch | A walkthrough with real output; nothing to build |
| Optional, costs money | For those who want to try it, with a cost note and cleanup |

## Tests

```bash
npm test                 # lab helper + API (no AWS, no internet)
npm run test:frontend    # React app
npm run test:jobs        # Python Lambda jobs
```

Licence: MIT.
