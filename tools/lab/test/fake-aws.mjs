// A stand-in for the AWS CLI used by the tests. It never calls AWS.
//   LAB_FAKE_AWS      path to a JSON file: { "rules": [ { "match": ["ec2", "describe-vpcs"],
//                     "contains": "optional text the joined args must contain",
//                     "response": {...} | "text": "..." | "error": "message" } ] }
//   LAB_FAKE_AWS_LOG  optional path; each call is appended as one JSON line.
import fs from "node:fs";

const args = process.argv.slice(2);
if (process.env.LAB_FAKE_AWS_LOG) fs.appendFileSync(process.env.LAB_FAKE_AWS_LOG, JSON.stringify(args) + "\n");

const { rules } = JSON.parse(fs.readFileSync(process.env.LAB_FAKE_AWS, "utf8"));
const joined = args.join(" ");
const rule = rules.find(
  (r) => r.match.every((part, i) => args[i] === part) && (!r.contains || joined.includes(r.contains))
);

if (!rule) {
  process.stderr.write(`fake-aws: no rule for: aws ${joined}\nAn error occurred (FakeNoRule) when calling the fake operation\n`);
  process.exit(254);
}
if (rule.error) {
  process.stderr.write(`An error occurred (${rule.code || "FakeError"}) when calling the operation: ${rule.error}\n`);
  process.exit(254);
}
process.stdout.write(rule.text !== undefined ? rule.text : JSON.stringify(rule.response ?? {}));
