import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
  build: {
    // Cytoscape (~600 kB) is isolated in the lazily loaded graph page chunk;
    // the initial bundle stays under 500 kB.
    chunkSizeWarningLimit: 650,
  },
  server: {
    port: 5180,
    strictPort: true,
    proxy: {
      "/api": {
        target: process.env.VITE_API_PROXY ?? "http://localhost:8010",
        changeOrigin: true,
      },
    },
  },
});
