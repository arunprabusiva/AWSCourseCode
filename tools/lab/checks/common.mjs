// Helpers shared by the stages' verify.mjs files.
// A check's run() returns pass(detail) | fail(reason, pageKey, hint) | skip(reason).

export const pass = (detail = "") => ({ status: "PASS", detail });
export const fail = (detail, pageKey = null, hint = null) => ({ status: "FAIL", detail, pageKey, hint });
export const skip = (detail) => ({ status: "SKIP", detail });
export const warn = (detail, pageKey = null) => ({ status: "WARN", detail, pageKey });

const tagFilter = (key, value) => `Name=tag:${key},Values=${value}`;

export function tag(resource, key) {
  return (resource?.Tags || []).find((t) => t.Key === key)?.Value;
}

/** The learner's course VPC (tag Name=tt-vpc). Returns null if none. */
export async function findVpc(aws, name = "tt-vpc") {
  const out = await aws(["ec2", "describe-vpcs", "--filters", tagFilter("Name", name)]);
  const vpcs = out.Vpcs || [];
  if (vpcs.length > 1) throw new Error(`More than one VPC is tagged Name=${name}. Keep one and remove the tag from the others.`);
  return vpcs[0] || null;
}

/** A security group by group name (or Name tag) inside a VPC. */
export async function findSecurityGroup(aws, vpcId, name) {
  const byName = await aws([
    "ec2", "describe-security-groups",
    "--filters", `Name=vpc-id,Values=${vpcId}`, `Name=group-name,Values=${name}`,
  ]);
  if (byName.SecurityGroups?.length) return byName.SecurityGroups[0];
  const byTag = await aws([
    "ec2", "describe-security-groups",
    "--filters", `Name=vpc-id,Values=${vpcId}`, tagFilter("Name", name),
  ]);
  return byTag.SecurityGroups?.[0] || null;
}

export async function defaultSecurityGroup(aws, vpcId) {
  const out = await aws([
    "ec2", "describe-security-groups",
    "--filters", `Name=vpc-id,Values=${vpcId}`, "Name=group-name,Values=default",
  ]);
  return out.SecurityGroups?.[0] || null;
}

/**
 * Flatten IpPermissions into one rule per source, so rules can be compared
 * as sets: { protocol, from, to, source } where source is a CIDR, an IPv6
 * CIDR, a security group ID (sg-…) or a prefix list ID (pl-…).
 */
export function flattenRules(permissions = []) {
  const rules = [];
  for (const p of permissions) {
    const protocol = p.IpProtocol === "-1" ? "all" : String(p.IpProtocol);
    const from = protocol === "all" ? 0 : p.FromPort ?? 0;
    const to = protocol === "all" ? 65535 : p.ToPort ?? 65535;
    for (const r of p.IpRanges || []) rules.push({ protocol, from, to, source: r.CidrIp });
    for (const r of p.Ipv6Ranges || []) rules.push({ protocol, from, to, source: r.CidrIpv6 });
    for (const r of p.UserIdGroupPairs || []) rules.push({ protocol, from, to, source: r.GroupId });
    for (const r of p.PrefixListIds || []) rules.push({ protocol, from, to, source: r.PrefixListId });
  }
  return rules;
}

export const ruleKey = (r) => `${r.protocol}:${r.from}-${r.to}<-${r.source}`;

export function describeRule(r, names = {}) {
  const proto = r.protocol === "all" ? "all traffic" : r.protocol === "6" || r.protocol === "tcp" ? "TCP" : r.protocol.toUpperCase();
  const ports = r.protocol === "all" ? "" : r.from === r.to ? ` ${r.from}` : ` ${r.from}-${r.to}`;
  return `${proto}${ports} from ${names[r.source] || r.source}`;
}

/** Compare actual rules with expected ones; returns { missing, extra }. */
export function diffRules(actual, expected) {
  const a = new Map(actual.map((r) => [ruleKey(normalise(r)), r]));
  const e = new Map(expected.map((r) => [ruleKey(normalise(r)), r]));
  return {
    missing: [...e.entries()].filter(([k]) => !a.has(k)).map(([, r]) => r),
    extra: [...a.entries()].filter(([k]) => !e.has(k)).map(([, r]) => r),
  };
}

function normalise(r) {
  return { ...r, protocol: r.protocol === "6" ? "tcp" : r.protocol === "17" ? "udp" : r.protocol };
}

const WORLD = new Set(["0.0.0.0/0", "::/0"]);
export const isWorld = (source) => WORLD.has(source);

/** True when a rule lets the world reach `port` (or everything). */
export function opensToWorld(rule, port) {
  if (!isWorld(rule.source)) return false;
  if (rule.protocol === "all") return true;
  return (rule.protocol === "tcp" || rule.protocol === "6") && rule.from <= port && port <= rule.to;
}

/** HTTP GET with a timeout and retries. Returns { ok, status, body } or { ok:false, error }. */
export async function httpGet(url, { tries = 3, timeoutMs = 5000 } = {}) {
  if (process.env.LAB_FAKE_HTTP) {
    const fake = JSON.parse(process.env.LAB_FAKE_HTTP);
    return fake[url] || { ok: false, error: "fake: no answer" };
  }
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      return { ok: response.ok, status: response.status, body: await response.text() };
    } catch (error) {
      last = error;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  return { ok: false, error: last?.cause?.code || last?.name || "no answer" };
}

/** The newest non-terminated EC2 instance with this Name tag, or null. */
export async function findInstance(aws, name) {
  const out = await aws([
    "ec2", "describe-instances",
    "--filters", tagFilter("Name", name),
    "Name=instance-state-name,Values=pending,running,stopping,stopped",
  ]);
  const all = (out.Reservations || []).flatMap((r) => r.Instances || []);
  if (all.length > 1) throw new Error(`More than one instance is named ${name}. Terminate the extra ones or rename them.`);
  return all[0] || null;
}

/** Inbound rules of a security group that let anything (or the world) reach one of `ports`. */
export function rulesForPorts(group, ports) {
  return flattenRules(group?.IpPermissions || []).filter((r) =>
    r.protocol === "all" || ((r.protocol === "tcp" || r.protocol === "6") && ports.some((p) => r.from <= p && p <= r.to)));
}

/** Project and Stage tags as the course writes them (Stage may be "07" or "7"). */
export function tagProblems(resource, stage) {
  const problems = [];
  if (tag(resource, "Project") !== "ThendralTasks") problems.push(`Project is "${tag(resource, "Project") ?? "missing"}", expected ThendralTasks`);
  const s = tag(resource, "Stage");
  if (s === undefined || Number(s) !== Number(stage)) problems.push(`Stage is "${s ?? "missing"}", expected ${String(stage).padStart(2, "0")}`);
  return problems;
}

/** Run a describe call; return null instead of throwing when AWS says the thing does not exist. */
export async function orNull(aws, args, notFoundCodes) {
  try {
    return await aws(args);
  } catch (error) {
    if (notFoundCodes.includes(error.code)) return null;
    throw error;
  }
}

/** Security group IDs → names, for readable messages. */
export async function groupNames(aws, ids) {
  if (!ids.length) return {};
  const out = await aws(["ec2", "describe-security-groups", "--group-ids", ...ids]);
  return Object.fromEntries((out.SecurityGroups || []).map((g) => [g.GroupId, g.GroupName]));
}

const asList = (x) => (x === undefined ? [] : Array.isArray(x) ? x : [x]);

/** A policy document (object, JSON text or URL-encoded JSON) as a list of Allow/Deny statements. */
export function statements(doc) {
  let d = doc;
  if (typeof d === "string") d = JSON.parse(d.trim().startsWith("%") || d.includes("%7B") ? decodeURIComponent(d) : d);
  return asList(d?.Statement).map((s) => ({ ...s, Action: asList(s.Action), Resource: asList(s.Resource) }));
}

/** Every inline policy of a role, as { name, statements }. */
export async function inlinePolicies(aws, role) {
  const list = await aws(["iam", "list-role-policies", "--role-name", role]);
  const out = [];
  for (const name of list.PolicyNames || []) {
    const p = await aws(["iam", "get-role-policy", "--role-name", role, "--policy-name", name]);
    out.push({ name, statements: statements(p.PolicyDocument) });
  }
  return out;
}

/** Allow statements that grant "*" or "service:*", or iam:PassRole on any resource. */
export function tooWide(stmts) {
  const problems = [];
  for (const s of stmts.filter((x) => x.Effect === "Allow")) {
    for (const a of s.Action) if (a === "*" || /^[a-z0-9-]+:\*$/i.test(a)) problems.push(`${a} is allowed`);
    if (s.Action.some((a) => /^iam:(PassRole|\*)$/i.test(a)) && s.Resource.includes("*")) problems.push("iam:PassRole on every role");
  }
  return [...new Set(problems)];
}
