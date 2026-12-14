#!/usr/bin/env python3
# Stage 14: build DATABASE_URL from the RDS-managed secret, at every service start.
# Install:  sudo install -m 755 fetch-config.py /opt/thendral/fetch-config.py
# Needs ssm:GetParameter on /tt/prod/db-*, and secretsmanager:GetSecretValue on the secret.
import json, os, subprocess, urllib.parse

def aws(*args):
    return subprocess.check_output(["aws", *args, "--output", "text"], text=True).strip()

secret_arn = aws("ssm", "get-parameter", "--name", "/tt/prod/db-secret-arn", "--query", "Parameter.Value")
host = aws("ssm", "get-parameter", "--name", "/tt/prod/db-host", "--query", "Parameter.Value")
secret = json.loads(aws("secretsmanager", "get-secret-value", "--secret-id", secret_arn, "--query", "SecretString"))

password = urllib.parse.quote(secret["password"], safe="")
url = f"postgres://{secret['username']}:{password}@{host}:5432/tasks?sslmode=no-verify"

os.umask(0o077)
with open("/run/thendral/env", "w") as f:
    f.write(f"DATABASE_URL={url}\n")
