import { defineConfig, loadEnv, searchForWorkspaceRoot } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

// https://vite.dev/config/
// Context7 (/vitejs/vite): only VITE_* exposed to client; proxy WS with ws:true (dev only).
export default defineConfig(({ mode }) => {
  // Load monorepo-root .env so local API URLs stay centralized.
  const envDir = path.resolve(__dirname, "../..");
  const env = loadEnv(mode, envDir, "VITE_");
  const apiTarget = env.VITE_API_BASE_URL || "http://localhost:8080";

  return {
    plugins: [react()],
    envDir,
    server: {
      port: 5173,
      fs: {
        allow: [searchForWorkspaceRoot(process.cwd())],
      },
      // Optional same-origin proxy for local demos. Production Amplify talks
      // directly to VITE_API_BASE_URL / VITE_WS_BASE_URL (decoupled origins).
      proxy: {
        "/v1": {
          target: apiTarget,
          changeOrigin: true,
          // Live round WS uses the same /v1 path when FE opts into same-origin.
          ws: true,
        },
        "/health": {
          target: apiTarget,
          changeOrigin: true,
        },
      },
    },
    build: {
      outDir: "dist",
      sourcemap: true,
    },
  };
});
