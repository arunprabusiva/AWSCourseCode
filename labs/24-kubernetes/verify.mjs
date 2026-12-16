// Stage 24 checks: Thendral Tasks on the kind cluster on your computer.
// Run them on that computer, BEFORE kind delete cluster. No AWS calls: it uses `kubectl get` only, always
// with the context kind-tt, and reads k8s/api.yaml in your public fork.
import { pass, fail, skip } from "../../tools/lab/checks/common.mjs";
import { kubectlGet, CONTEXT, NAMESPACE } from "../../tools/lab/checks/kubectl.mjs";
import { forkFileCheck } from "../../tools/lab/checks/github.mjs";

const PAGE = { workloads: "s24-workloads", lab: "s24-lab", wrong: "s24-when-it-goes-wrong" };
const APPLY = `kubectl apply -f k8s/ with the namespace ${NAMESPACE} set on your context.`;

async function nodes(ctx) {
  if (!("nodes" in ctx.memo)) {
    ctx.memo.nodes = null; // if this throws, the later checks skip instead of waiting for the same error
    ctx.memo.nodes = (await kubectlGet("nodes"))?.items || [];
  }
  return ctx.memo.nodes;
}
async function api(ctx) {
  if (!("api" in ctx.memo)) ctx.memo.api = await kubectlGet("deployment", "tt-api");
  return ctx.memo.api;
}
const onCluster = (run) => async (ctx) => ((await nodes(ctx)) ? run(ctx) : skip(`needs the cluster ${CONTEXT}`));
const withApi = (run) => onCluster(async (ctx) => {
  const d = await api(ctx);
  return d ? run(d) : skip("needs the Deployment tt-api");
});
const container = (d) => d.spec.template.spec.containers.find((c) => c.name === "api") || d.spec.template.spec.containers[0];

export default function checks() {
  return [
    {
      id: "s24.cluster.ready",
      title: "The kind cluster tt answers and its node is Ready",
      run: async (ctx) => {
        let list;
        try {
          list = await nodes(ctx);
        } catch (e) {
          return fail(`No answer from the cluster ${CONTEXT}: ${e.message}`, PAGE.lab, "Run this on the computer where you made the cluster, with Docker running, before kind delete cluster. kind get clusters must list tt.");
        }
        const notReady = list.filter((n) => !(n.status?.conditions || []).some((c) => c.type === "Ready" && c.status === "True"));
        return list.length && !notReady.length
          ? pass(`${list.length} node(s) Ready`)
          : fail("The node is not Ready.", PAGE.wrong, "kubectl describe node shows why; often Docker has too little memory.");
      },
    },
    {
      id: "s24.postgres.storage",
      title: "PostgreSQL runs, with storage that outlives its pod",
      run: onCluster(async () => {
        const d = await kubectlGet("deployment", "tt-postgres");
        if (!d) return fail(`No Deployment tt-postgres in the namespace ${NAMESPACE}.`, PAGE.lab, APPLY);
        const phase = (await kubectlGet("persistentvolumeclaim", "tt-postgres-data"))?.status?.phase;
        if (phase !== "Bound") return fail(`The volume claim tt-postgres-data is ${phase || "missing"}.`, PAGE.wrong, "kubectl describe pvc tt-postgres-data shows why.");
        return d.status?.readyReplicas ? pass("ready, claim Bound") : fail("PostgreSQL is not ready.", PAGE.wrong, "kubectl describe pod -l app=tt-postgres, then kubectl logs deploy/tt-postgres.");
      }),
    },
    {
      id: "s24.api.three-ready",
      title: "Three API pods are ready, and no rollout is stuck",
      run: onCluster(async (ctx) => {
        const d = await api(ctx);
        if (!d) return fail(`No Deployment tt-api in the namespace ${NAMESPACE}.`, PAGE.lab, APPLY);
        if (d.spec.replicas !== 3) return fail(`tt-api asks for ${d.spec.replicas} replicas, not 3.`, PAGE.lab, "Set replicas: 3 in k8s/api.yaml and apply it: the file wins over kubectl scale.");
        const { readyReplicas: ready = 0, updatedReplicas: updated = 0, replicas: total = 0 } = d.status || {};
        return ready === 3 && updated === 3 && total === 3
          ? pass("3 of 3 ready")
          : fail(`${ready} ready, ${updated} on the newest version, ${total} in total.`, PAGE.wrong, "kubectl get pods. ErrImagePull or ImagePullBackOff: kubectl rollout undo deploy/tt-api.");
      }),
    },
    {
      id: "s24.api.settings",
      title: "Settings come from the ConfigMap and the Secret",
      run: withApi((d) => {
        const c = container(d);
        if ((c.env || []).some((e) => e.name === "DATABASE_URL" && e.value)) return fail("DATABASE_URL is written into the Deployment.", PAGE.workloads, "Keep it in the Secret tt-db and refer to it with envFrom.");
        const from = c.envFrom || [];
        const missing = [];
        if (!from.some((e) => e.configMapRef?.name === "tt-api-config")) missing.push("ConfigMap tt-api-config");
        if (!from.some((e) => e.secretRef?.name === "tt-db")) missing.push("Secret tt-db");
        return missing.length ? fail(`tt-api does not read the ${missing.join(" or the ")}.`, PAGE.workloads, "Compare with k8s/api.yaml: envFrom lists both.") : pass("tt-api-config and tt-db");
      }),
    },
    {
      id: "s24.api.safe-rollout",
      title: "A bad release cannot take the site down",
      run: withApi((d) => {
        const max = d.spec.strategy?.rollingUpdate?.maxUnavailable;
        if (!/^0%?$/.test(String(max))) return fail(`maxUnavailable is ${max ?? "not set"}.`, PAGE.workloads, "Set strategy.rollingUpdate.maxUnavailable to 0: old pods go only when new ones are ready.");
        return container(d).readinessProbe
          ? pass("maxUnavailable 0, with a readiness probe")
          : fail("The API has no readiness probe, so Kubernetes sends traffic to pods that are not ready.", PAGE.workloads, "Add the readinessProbe on /api/health.");
      }),
    },
    {
      id: "s24.api.rolled-back",
      title: "v2 was released, a broken release was undone, and v2 runs again",
      run: withApi((d) => {
        const { image } = container(d);
        if (image !== "tt-api:v2") return fail(`tt-api runs ${image}, not tt-api:v2.`, PAGE.lab, "After the broken release: kubectl rollout undo deploy/tt-api. (kubectl apply -f k8s/ sets tt-api:local again.)");
        // The first apply is revision 1, v2 is 2, the broken image is 3 and the undo is 4.
        const revision = Number(d.metadata?.annotations?.["deployment.kubernetes.io/revision"] || 0);
        return revision >= 4
          ? pass(`tt-api:v2, revision ${revision}`)
          : fail(`tt-api:v2 runs, but at revision ${revision}: no release was undone yet.`, PAGE.lab, "Do the broken-release step: set the image tt-api:does-not-exist, watch the old pods keep serving, then kubectl rollout undo deploy/tt-api.");
      }),
    },
    forkFileCheck({
      id: "s24.fork.replicas",
      title: "replicas: 3 is in k8s/api.yaml on your fork's main",
      file: "k8s/api.yaml",
      pattern: /^\s*replicas:\s*3\s*(#.*)?$/m,
      found: "replicas: 3",
      missing: "k8s/api.yaml on main does not say replicas: 3.",
      pageKey: PAGE.lab,
      hint: "Commit it on a branch in your fork and merge the pull request.",
    }),
  ];
}
