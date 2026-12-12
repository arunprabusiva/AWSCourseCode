// Where is the API? In phase 1 it is the same server that served this page,
// so the default "" means "same address". From stage 11 the frontend runs on
// its own server (and later S3 + CloudFront), and the build sets VITE_API_URL,
// for example VITE_API_URL=https://api.example.com npm run build
const API = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");

async function call(path, options = {}) {
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  if (response.status === 204) return null;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body;
}

export const api = {
  info: () => call("/api/info"),
  list: () => call("/api/tasks"),
  create: (title) => call("/api/tasks", { method: "POST", body: JSON.stringify({ title }) }),
  update: (id, changes) => call(`/api/tasks/${id}`, { method: "PATCH", body: JSON.stringify(changes) }),
  remove: (id) => call(`/api/tasks/${id}`, { method: "DELETE" }),
};
