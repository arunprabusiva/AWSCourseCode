# Stage 10: the first real deployment

`lab verify 10` checks from outside, as a user would: `/api/health` answers ok through
Nginx on port 80 (a 502 means Nginx cannot reach the API), `/api/info` reports
`storage: postgres`, `/` serves the React app rather than the stage 7 placeholder, and
tt-web-sg has no rule for ports 22, 3000 or 5432. What runs inside the server (systemd,
the env file's mode) you check yourself, as the lab page says.
