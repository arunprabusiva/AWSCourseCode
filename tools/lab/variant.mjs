// Picks a learner's variant for a stage. The choice depends only on the AWS
// account ID, the stage and the cohort salt, so it is stable for one learner
// and spread across a cohort. It is a teaching aid, not a security control.
import { createHash } from "node:crypto";

export function pickVariant(variants, { accountId, stage, salt = "self-paced" }) {
  if (!variants || !variants.length) return null;
  const override = process.env.LAB_VARIANT;
  if (override) {
    const chosen = variants.find((v) => v.id === override.toUpperCase());
    if (!chosen) throw new Error(`LAB_VARIANT=${override} is not a variant of this stage (${variants.map((v) => v.id).join(", ")}).`);
    return { ...chosen, override: true };
  }
  const seed = createHash("sha256").update(`${accountId}:${stage}:${salt}`).digest("hex");
  const index = parseInt(seed.slice(0, 8), 16) % variants.length;
  return { ...variants[index], override: false };
}

/** Replace "<myip>" (and other placeholders) in params, recursively. */
export function resolveParams(params, values) {
  if (Array.isArray(params)) return params.map((item) => resolveParams(item, values));
  if (params && typeof params === "object") {
    return Object.fromEntries(Object.entries(params).map(([k, v]) => [k, resolveParams(v, values)]));
  }
  if (typeof params === "string") {
    return params.replace(/<(\w+)>/g, (whole, name) => (name in values ? values[name] : whole));
  }
  return params;
}

export function needsPlaceholder(params, name) {
  return JSON.stringify(params ?? {}).includes(`<${name}>`);
}

export async function myPublicIp() {
  if (process.env.LAB_MY_IP) return process.env.LAB_MY_IP;
  const response = await fetch("https://checkip.amazonaws.com", { signal: AbortSignal.timeout(5000) });
  const text = (await response.text()).trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) throw new Error("Could not find your public IPv4 address.");
  return text;
}
