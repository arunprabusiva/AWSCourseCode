#!/bin/bash
# Runs the user data of labs/16-load-balancer/launch/start.yaml in an Amazon Linux 2023 container
# with systemd, against a real PostgreSQL with TLS. Only two things are faked: the AWS CLI (it
# answers with test settings) and cfn-signal (it records the exit code). Nothing touches AWS.
set -euo pipefail
WORK=$(mktemp -d)
trap 'docker rm -f lab-web lab-db >/dev/null 2>&1 || true; docker network rm lab-net >/dev/null 2>&1 || true' EXIT

python3 - "$WORK/user-data.sh" <<'PY'
import re, sys, textwrap
text = open("labs/16-load-balancer/launch/start.yaml", encoding="utf-8").read()
body = textwrap.dedent(re.search(r"Fn::Base64: !Sub \|\n(.*?)\nOutputs:", text, re.S).group(1))
for name, value in {"AWS::StackName": "tt-s16-lab", "AWS::Region": "eu-west-1"}.items():
    body = body.replace("${" + name + "}", value)
assert "${" not in body, "an unresolved !Sub variable is left"
open(sys.argv[1], "w", encoding="utf-8", newline="\n").write(body)
PY
bash -n "$WORK/user-data.sh"

cat > "$WORK/aws" <<'SH'
#!/bin/sh
case "$*" in
  "ssm get-parameter --name /tt/lab16/db-secret-arn "*) echo "arn:test-secret" ;;
  "ssm get-parameter --name /tt/lab16/db-host "*) echo "lab-db" ;;
  "secretsmanager get-secret-value --secret-id arn:test-secret "*) echo '{"username":"postgres","password":"p@ss/w:rd"}' ;;
  *) echo "unexpected call: aws $*" >&2; exit 1 ;;
esac
SH
cat > "$WORK/cfn-signal" <<'SH'
#!/bin/sh
echo "$2" > /root/signal
SH
cat > "$WORK/Dockerfile" <<'DOCKER'
FROM public.ecr.aws/amazonlinux/amazonlinux:2023
RUN dnf install -y systemd shadow-utils python3 tar && dnf clean all
COPY aws /usr/bin/aws
COPY cfn-signal /opt/aws/bin/cfn-signal
COPY user-data.sh /root/user-data.sh
# Docker runs the network here, so waiting for networkd only delays every service by two minutes.
RUN systemctl mask systemd-networkd-wait-online.service
RUN chmod 755 /usr/bin/aws /opt/aws/bin/cfn-signal
CMD ["/sbin/init"]
DOCKER
docker build -q -t lab-web "$WORK"

docker network create lab-net >/dev/null
docker run -d --name lab-db --network lab-net -e POSTGRES_PASSWORD='p@ss/w:rd' -e POSTGRES_DB=tasks --entrypoint bash postgres:16 -c '
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=lab-db -keyout /tmp/k.pem -out /tmp/c.pem 2>/dev/null
  chown postgres /tmp/k.pem /tmp/c.pem && chmod 600 /tmp/k.pem
  exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/c.pem -c ssl_key_file=/tmp/k.pem' >/dev/null
docker run -d --name lab-web --network lab-net --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run lab-web >/dev/null
sleep 5

if ! docker exec lab-web bash /root/user-data.sh; then
  docker exec lab-web journalctl -u thendral-api -u nginx --no-pager -n 60 || true
  exit 1
fi
test "$(docker exec lab-web cat /root/signal)" = 0
docker exec lab-web curl -fsS http://localhost/ | grep -qi '<div id="root">'
docker exec lab-web curl -fsS http://localhost/api/tasks | grep -q 'stage 16'
docker exec lab-db psql -U postgres -d tasks -tAc 'select count(*) from tasks' | grep -qx 1

# A server built from this one's image starts the app by itself: a restart must bring it back.
docker restart lab-web >/dev/null
for _ in $(seq 30); do docker exec lab-web curl -fsS http://localhost/api/health >/dev/null 2>&1 && break; sleep 2; done
if ! docker exec lab-web curl -fsS http://localhost/api/info | grep -q '"storage":"postgres"'; then
  docker exec lab-web systemctl list-jobs --no-pager || true
  docker exec lab-web systemctl status nginx thendral-api --no-pager || true
  exit 1
fi
echo "The stage 16 starting server installs, stores tasks in PostgreSQL and survives a restart."
