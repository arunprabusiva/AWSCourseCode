// Local lab state lives in <repo>/.lab (git-ignored):
//   config.json  region, profile, accountId, learner name, cohort
//   state.json   per stage: variant, frozen parameters, last results
// LAB_HOME overrides the folder (tests use a temporary directory).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export function labDir() {
  return process.env.LAB_HOME || path.join(REPO_ROOT, ".lab");
}

function read(name, fallback) {
  const file = path.join(labDir(), name);
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function write(name, value) {
  fs.mkdirSync(labDir(), { recursive: true });
  fs.writeFileSync(path.join(labDir(), name), JSON.stringify(value, null, 2) + "\n");
}

export const loadConfig = () => read("config.json", null);
export const saveConfig = (config) => write("config.json", config);
export const loadState = () => read("state.json", { stages: {} });
export const saveState = (state) => write("state.json", state);

export function stageState(state, stage) {
  const key = String(stage).padStart(2, "0");
  state.stages[key] ??= {};
  return state.stages[key];
}

/** Find labs/NN-slug for a stage number; returns { dir, meta } or null. */
export function findStage(stage) {
  const root = process.env.LAB_STAGES || path.join(REPO_ROOT, "labs");
  const prefix = String(stage).padStart(2, "0") + "-";
  if (!fs.existsSync(root)) return null;
  const name = fs.readdirSync(root).find((entry) => entry.startsWith(prefix));
  if (!name) return null;
  const dir = path.join(root, name);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "stage.json"), "utf8"));
  const optional = (file) => (fs.existsSync(path.join(dir, file)) ? JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) : null);
  return {
    dir,
    meta,
    variants: optional("variants.json"),
    scenarios: optional(path.join("breakfix", "scenarios.json")),
    cleanup: optional("cleanup.json"),
  };
}

export function listStages() {
  const root = process.env.LAB_STAGES || path.join(REPO_ROOT, "labs");
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .filter((entry) => /^\d\d-/.test(entry))
    .map((entry) => Number(entry.slice(0, 2)))
    .sort((a, b) => a - b);
}

export function checkpointFile(name) {
  return path.join(process.env.LAB_CHECKPOINTS || path.join(REPO_ROOT, "checkpoints"), `${name}.yaml`);
}
