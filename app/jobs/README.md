# Background jobs (Python, AWS Lambda)

Introduced in **stage 19**. Each folder is one Lambda function.

| Function | Trigger | What it does |
| --- | --- | --- |
| `weekly_export` | EventBridge schedule (Mondays) | Reads all tasks from the API, writes a CSV to S3, notifies an SNS topic |

Run the tests (no AWS needed):

```bash
python -m unittest discover -s tests -v
```
