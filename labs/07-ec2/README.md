# Stage 7: the first server

`lab verify 7` checks tt-web-1 (read-only, plus one HTTP request to its public address):
found and not terminated, in tt-public-a, a Free Tier type (a warning otherwise), IMDSv2
required, only tt-web-sg attached, tagged `Project=ThendralTasks` and `Stage=07`, no inbound
rule for port 22 on tt-web-sg, and the placeholder page answering on port 80 while it runs.

`lab cleanup 7` terminates tt-web-1. Stage 8 uses it, so only clean up when you stop.
