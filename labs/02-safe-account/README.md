# Stage 2: a safe AWS account

`lab verify 2` (read-only). The lab tool refuses to run as root, so run it once you have your own admin
user (stage 3). It checks root MFA, root access keys, and a monthly budget with a forecast alert, an
actual alert and somebody who receives them.

There is no cleanup on purpose: the budget is free, and it warns you if a lab is left running.
