import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

const api = "http://127.0.0.1:4318";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(__dirname, "src/client") },
  },
  server: {
    host: "127.0.0.1",
    port: 4317,
    strictPort: true,
    proxy: {
      "/api": api,
      "/mcp": api,
      "/ws": { target: api.replace("http", "ws"), ws: true },
    },
  },
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
  },
});
