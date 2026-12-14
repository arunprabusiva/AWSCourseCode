# Stage 8: inside the server, without a key

`lab verify 8` checks (read-only): tt-web-1 is running, its instance profile carries
tt-ec2-ssm-role with AmazonSSMManagedInstanceCore, Systems Manager reports it Online, at
least one finished Session Manager session to it exists, and tt-web-sg has no port 22 rule.
