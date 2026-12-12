# Setup

You need a terminal that is signed in to **your** AWS account as your admin
user (never the root user), with Node.js 20+, AWS CLI v2 and git. Pick one of
the two options below. You only do this once.

## Option 1 (recommended): AWS CloudShell

CloudShell is a terminal inside the AWS console. It is already signed in as
whoever opened it, and has the AWS CLI, Node.js and git installed. Nothing
to install, and no access keys on your laptop.

1. Sign in to the AWS console as your admin user, and choose the Region you
   use for the course (top right).
2. Open **CloudShell** (the terminal icon in the console's top bar).
3. Clone this repository (it is public, so no GitHub sign-in is needed):

   ```bash
   git clone https://github.com/arunprabusiva/AWSCourseCode.git aws-course
   cd aws-course
   ```

   Want to keep your own notes and changes? Fork it on GitHub first and clone your fork.
4. Initialise the lab helper:

   ```bash
   ./lab init --name "Your Name"
   ./lab doctor
   ```

CloudShell keeps your home folder (1 GB) per Region between sessions, so the
clone stays there. Always open CloudShell in the same Region.

## Option 2: your own terminal

1. Install [Node.js 20 or later](https://nodejs.org/), [AWS CLI v2](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html) and git.
2. Sign in with IAM Identity Center (stage 3 sets it up; until then the
   course shows a temporary option):

   ```bash
   aws configure sso        # once: creates a profile, e.g. aws-course
   aws sso login --profile aws-course
   ```

3. Clone the repository and initialise:

   ```bash
   git clone https://github.com/arunprabusiva/AWSCourseCode.git aws-course
   cd aws-course
   ./lab init --profile aws-course --region <your-region> --name "Your Name"
   ./lab doctor
   ```

   On Windows use `.\lab.cmd` instead of `./lab`.

## Which Region?

Use the AWS Region closest to you, and the same one for the whole course: for
example `ap-south-1` (Mumbai), `eu-west-1` (Ireland) or `us-east-1`
(N. Virginia). The lab helper works in any Region.

## Your IP address

Some variants and the incident labs use "your IP address": the public address
the lab helper sees when you run it. In CloudShell that is CloudShell's
address, not your home's. Run `curl` checks from the same terminal where you
run `lab`. If your address changes, run `./lab start <stage> --refresh-ip`.
