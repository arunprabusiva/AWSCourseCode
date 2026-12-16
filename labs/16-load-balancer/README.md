# Stage 16: Two servers behind a load balancer

`lab verify 16` (read-only). Checks the path a user takes (DNS name → tt-alb → tt-web-tg → servers) and the side door: servers that still answer on their own public addresses. Clean-up is on the lab page: the ALB is billed every hour.

`lab launch 16` builds the starting point (`launch/start.yaml`): tt-web-1 running Thendral Tasks v14.0 against tt-db on RDS. It uses the learner's own tt-vpc and tt-ec2-ssm-role when they exist, and never changes an existing tt-web-1 or tt-db. The load balancer, the second server and their security group stay the learner's work. `lab end 16` deletes their part first, then the stack. CI runs the server's install script in a container (`.github/scripts/test-launch-server.sh`).
