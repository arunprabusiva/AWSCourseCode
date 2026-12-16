# Stage 3: IAM

`lab verify 3` (read-only; the policy simulator only evaluates policies). Checks your own sign-in, the
group tt-readonly, the user karthik-demo (a warning if you deleted it, as the lab allows) and the role
tt-ec2-ssm-role.

`lab cleanup 3` deletes that user, group and role. It leaves the role alone while a server in your Region
still uses it, and the group while it has other members. It never touches tt-admins or your own user.
