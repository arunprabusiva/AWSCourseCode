import io
import json
import os
import sys
import types
import unittest
from datetime import datetime, timezone

# boto3 is part of the Lambda runtime; the tests never call AWS, so a stub is enough.
sys.modules.setdefault("boto3", types.SimpleNamespace(client=lambda *_: None))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from weekly_export import handler as job  # noqa: E402

TASKS = [
    {"id": "1", "title": "Book the hall", "done": True, "createdAt": "2026-12-01T09:00:00.000Z"},
    {"id": "2", "title": "Print, the banners", "done": False, "createdAt": "2026-12-02T09:00:00.000Z"},
]


class Recorder:
    def __init__(self):
        self.calls = []

    def put_object(self, **kwargs):
        self.calls.append(("put_object", kwargs))

    def publish(self, **kwargs):
        self.calls.append(("publish", kwargs))


def fake_opener(url, timeout):
    assert url == "https://api.example.com/api/tasks"
    return io.BytesIO(json.dumps(TASKS).encode("utf-8"))


class WeeklyExportTest(unittest.TestCase):
    def setUp(self):
        os.environ.update(API_URL="https://api.example.com/", EXPORT_BUCKET="tt-exports")
        os.environ.pop("TOPIC_ARN", None)

    def test_writes_csv_to_the_week_key(self):
        s3 = Recorder()
        result = job.handler({}, None, s3=s3, opener=fake_opener, now=datetime(2026, 12, 14, tzinfo=timezone.utc))
        self.assertEqual(result, {"bucket": "tt-exports", "key": "exports/2026/week-51.csv", "tasks": 2, "open": 1})
        _, put = s3.calls[0]
        body = put["Body"].decode("utf-8").splitlines()
        self.assertEqual(body[0], "id,title,done,createdAt")
        self.assertEqual(body[2], '2,"Print, the banners",no,2026-12-02T09:00:00.000Z')

    def test_notifies_when_a_topic_is_set(self):
        os.environ["TOPIC_ARN"] = "arn:aws:sns:region:111122223333:tt-exports"
        s3, sns = Recorder(), Recorder()
        job.handler({}, None, s3=s3, sns=sns, opener=fake_opener, now=datetime(2026, 12, 14, tzinfo=timezone.utc))
        name, publish = sns.calls[0]
        self.assertEqual(name, "publish")
        self.assertIn("2 tasks (1 open)", publish["Message"])


if __name__ == "__main__":
    unittest.main()
