import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development, `npm run dev` forwards /api to the API on port 3000,
// so the browser sees one address, just like in phase 1 on one server.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": "http://localhost:3000" } },
  test: { environment: "jsdom" },
});
