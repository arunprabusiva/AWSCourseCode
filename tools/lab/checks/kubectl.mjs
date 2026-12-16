// Read-only kubectl for stage 24. Always pinned to the lab's kind cluster (context kind-tt), so it can
// never read another cluster, such as EKS. Only `kubectl get` is possible.
// Tests set LAB_KUBECTL_BIN to a .mjs file, which runs with this Node.js binary instead.
import { execFile } from "node:child_process";

export const CONTEXT = "kind-tt";
export const NAMESPACE = "thendral";

/** `kubectl get <args>` as JSON; null when the object does not exist. */
export function kubectlGet(...args) {
  const fake = process.env.LAB_KUBECTL_BIN;
  const full = ["get", ...args, "--context", CONTEXT, "--namespace", NAMESPACE, "--request-timeout=10s", "-o", "json"];
  return new Promise((resolve, reject) => {
    execFile(fake ? process.execPath : "kubectl", fake ? [fake, ...full] : full, { timeout: 30000, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (!error) return resolve(JSON.parse(stdout));
      if (/\(NotFound\)/.test(stderr || "")) return resolve(null);
      if (error.code === "ENOENT") return reject(new Error("kubectl was not found on this computer."));
      const line = (stderr || "").trim().split(/\r?\n/).filter(Boolean).pop();
      reject(new Error(line || error.message));
    });
  });
}
