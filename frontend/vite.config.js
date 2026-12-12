/**
 * DISCOVERY: Configure React and Tailwind and route local API requests to Express.
 */

import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));

export default defineConfig(({ mode }) => {
  const { LEAD_BACKEND_URL } = loadEnv(mode, projectRoot, "LEAD_BACKEND_URL");
  return {
    plugins: [react(), tailwindcss()],
    server: {
      // SECURITY: Keep the development API same-origin and credentials on the server.
      proxy: { "/api": LEAD_BACKEND_URL || "http://127.0.0.1:8000" },
    },
  };
});
