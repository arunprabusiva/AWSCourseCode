"""Weekly export: a Python AWS Lambda function for Thendral Tasks (stage 19).

Amazon EventBridge runs it every Monday morning. It reads all tasks from the
API, writes them as a CSV file to an S3 bucket, and (optionally) tells people
through an SNS topic that the export is ready.

Configuration (Lambda environment variables, never in code):
  API_URL        the API's address, e.g. https://api.example.com   (required)
  EXPORT_BUCKET  the S3 bucket for exports                          (required)
  TOPIC_ARN      an SNS topic to notify                             (optional)

Permissions come from the function's IAM role (s3:PutObject on the bucket,
sns:Publish on the topic): there are no access keys anywhere.
"""

import csv
import io
import json
import os
import urllib.request
from datetime import datetime, timezone

import boto3  # included in the Lambda Python runtime


def fetch_tasks(api_url, opener=urllib.request.urlopen):
    with opener(f"{api_url.rstrip('/')}/api/tasks", timeout=10) as response:
        return json.loads(response.read().decode("utf-8"))


def to_csv(tasks):
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["id", "title", "done", "createdAt"])
    for task in tasks:
        writer.writerow([task["id"], task["title"], "yes" if task["done"] else "no", task["createdAt"]])
    return buffer.getvalue()


def export_key(now):
    year, week, _ = now.isocalendar()
    return f"exports/{year}/week-{week:02d}.csv"


def handler(event, context, s3=None, sns=None, opener=urllib.request.urlopen, now=None):
    api_url = os.environ["API_URL"]
    bucket = os.environ["EXPORT_BUCKET"]
    topic = os.environ.get("TOPIC_ARN")
    s3 = s3 or boto3.client("s3")
    now = now or datetime.now(timezone.utc)

    tasks = fetch_tasks(api_url, opener)
    key = export_key(now)
    s3.put_object(Bucket=bucket, Key=key, Body=to_csv(tasks).encode("utf-8"), ContentType="text/csv")
    open_count = sum(1 for t in tasks if not t["done"])
    summary = {"bucket": bucket, "key": key, "tasks": len(tasks), "open": open_count}
    print(json.dumps({"level": "info", "message": "export written", **summary}))

    if topic:
        sns = sns or boto3.client("sns")
        sns.publish(TopicArn=topic, Subject="Thendral Tasks weekly export",
                    Message=f"{len(tasks)} tasks ({open_count} open) exported to s3://{bucket}/{key}")
    return summary
