// Shared set-up for the per-stage tests: a throwaway LAB_HOME, the fake AWS CLI and fake HTTP.
import { beforeEach, afterEach } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { setOutput } from "../cli.mjs";
import { loadState } from "../state.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

export function useLabSandbox() {
  const box = { dir: null, printed: "" };
  beforeEach(() => {
    box.dir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-stages-"));
    process.env.LAB_HOME = path.join(box.dir, ".lab");
    process.env.LAB_AWS_BIN = path.join(here, "fake-aws.mjs");
    process.env.LAB_FAKE_AWS = path.join(box.dir, "fake.json");
    process.env.LAB_FAKE_AWS_LOG = path.join(box.dir, "calls.log");
    process.env.NO_COLOR = "1";
    delete process.env.LAB_FAKE_HTTP;
    box.printed = "";
    setOutput((chunk) => {
      box.printed += chunk;
    });
    fs.mkdirSync(process.env.LAB_HOME, { recursive: true });
    fs.writeFileSync(path.join(process.env.LAB_HOME, "config.json"),
      JSON.stringify({ region: "eu-west-1", profile: null, accountId: "111122223333", learner: "Test", cohort: "c1" }));
  });
  afterEach(() => {
    setOutput(null);
    fs.rmSync(box.dir, { recursive: true, force: true });
  });
  return box;
}

export const fake = (rules) => {
  fs.writeFileSync(process.env.LAB_FAKE_AWS, JSON.stringify({ rules }));
  fs.rmSync(`${process.env.LAB_FAKE_AWS}.uses.json`, { force: true }); // fresh "times" counts
};
export const http = (map) => { process.env.LAB_FAKE_HTTP = JSON.stringify(map); };
export const results = (n) => Object.fromEntries(loadState().stages[n].results.map((r) => [r.id, r]));
export const calls = () => fs.readFileSync(process.env.LAB_FAKE_AWS_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l));
export const tcp = (port, cidr = "0.0.0.0/0") => ({ IpProtocol: "tcp", FromPort: port, ToPort: port, IpRanges: cidr.startsWith("sg-") ? [] : [{ CidrIp: cidr }], Ipv6Ranges: [], UserIdGroupPairs: cidr.startsWith("sg-") ? [{ GroupId: cidr }] : [], PrefixListIds: [] });
