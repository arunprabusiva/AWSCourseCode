// A stand-in for the AWS CLI used by the tests. It never calls AWS.
//   LAB_FAKE_AWS      path to a JSON file: { "rules": [ { "match": ["ec2", "describe-vpcs"],
//                     "contains": "optional text the joined args must contain",
//                     "response": {...} | "text": "..." | "error": "message", "times": optional N } ] }
//   LAB_FAKE_AWS_LOG  optional path; each call is appended as one JSON line.
import fs from "node:fs";

const args = process.argv.slice(2);
if (process.env.LAB_FAKE_AWS_LOG) fs.appendFileSync(process.env.LAB_FAKE_AWS_LOG, JSON.stringify(args) + "\n");

const { rules } = JSON.parse(fs.readFileSync(process.env.LAB_FAKE_AWS, "utf8"));
const joined = args.join(" ");
// A rule with "times": N answers only its first N matching calls (uses are counted in a file next
// to LAB_FAKE_AWS), so a test can model state that changes, such as a bucket that empties.
const countFile = `${process.env.LAB_FAKE_AWS}.uses.json`;
const uses = fs.existsSync(countFile) ? JSON.parse(fs.readFileSync(countFile, "utf8")) : {};
const index = rules.findIndex(
  (r, i) => r.match.every((part, k) => args[k] === part) && (!r.contains || joined.includes(r.contains)) && (!r.times || (uses[i] || 0) < r.times)
);
const rule = rules[index];
if (rule?.times) {
  uses[index] = (uses[index] || 0) + 1;
  fs.writeFileSync(countFile, JSON.stringify(uses));
}

if (!rule) {
  process.stderr.write(`fake-aws: no rule for: aws ${joined}\nAn error occurred (FakeNoRule) when calling the fake operation\n`);
  process.exit(254);
}
if (rule.error) {
  process.stderr.write(`An error occurred (${rule.code || "FakeError"}) when calling the operation: ${rule.error}\n`);
  process.exit(254);
}
process.stdout.write(rule.text !== undefined ? rule.text : JSON.stringify(rule.response ?? {}));
