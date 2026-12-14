// Runs the AWS CLI and returns parsed JSON. The lab tool has no npm
// dependencies: every AWS call goes through the `aws` command that learners
// already use in the lessons (and that AWS CloudShell has preinstalled).
//
// Tests replace the CLI with a fake: set LAB_AWS_BIN to a .mjs/.js file and it
// is run with this Node.js binary instead of `aws`.
import { execFile } from "node:child_process";

export class AwsError extends Error {
  constructor(message, { code, args, stderr } = {}) {
    super(message);
    this.name = "AwsError";
    this.code = code; // e.g. "AccessDenied", "ExpiredToken", "NotFound"
    this.args = args;
    this.stderr = stderr;
  }
}

function command() {
  const fake = process.env.LAB_AWS_BIN;
  if (fake && /\.(m?js)$/.test(fake)) return { file: process.execPath, prefix: [fake] };
  return { file: fake || "aws", prefix: [] };
}

function classify(stderr) {
  const text = stderr || "";
  // Codes are usually words (NoSuchEntity), but S3's HEAD calls answer with the HTTP status (404).
  const match = text.match(/\(([A-Za-z0-9.]+)\) when calling/);
  if (match) return match[1];
  if (/Unable to locate credentials|could not be found|Token has expired|sso.*expired/i.test(text)) return "NoCredentials";
  if (/not recognized|ENOENT|command not found/i.test(text)) return "NoCli";
  return "Unknown";
}

/**
 * Create an AWS CLI runner bound to a Region and optional profile.
 * call(["ec2", "describe-vpcs", "--filters", "Name=tag:Name,Values=tt-vpc"])
 */
export function createAws({ region, profile } = {}) {
  const calls = [];
  function call(args, { json = true, timeoutMs = 120000 } = {}) {
    const full = [...args];
    if (region && !full.includes("--region")) full.push("--region", region);
    if (profile && !full.includes("--profile")) full.push("--profile", profile);
    if (json && !full.includes("--output")) full.push("--output", "json");
    const { file, prefix } = command();
    calls.push(full);
    return new Promise((resolve, reject) => {
      execFile(
        file,
        [...prefix, ...full],
        { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: process.env },
        (error, stdout, stderr) => {
          if (error) {
            const missing = error.code === "ENOENT";
            reject(
              new AwsError(
                missing ? "The AWS CLI (aws) was not found. Install AWS CLI v2 or use AWS CloudShell." : firstLine(stderr) || error.message,
                { code: missing ? "NoCli" : classify(stderr), args: full, stderr }
              )
            );
            return;
          }
          if (!json) return resolve(stdout.trim());
          const text = stdout.trim();
          if (!text) return resolve({});
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new AwsError(`Could not read the AWS CLI's answer as JSON for: aws ${args.slice(0, 2).join(" ")}`, { args: full }));
          }
        }
      );
    });
  }
  call.calls = calls;
  return call;
}

function firstLine(text) {
  return (text || "").trim().split(/\r?\n/).filter(Boolean).pop() || "";
}
