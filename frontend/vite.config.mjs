import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  build: {
    outDir: "dist/client",
  },
  optimizeDeps: {
    include: ["react", "react-dom/client"],
  },
  server: {
    host: "127.0.0.1",
    proxy: {
      // Isolated test API; normal browser traffic still uses6176/user data.
      "/api/authoring-qa": { target: "http://127.0.0.1:6177", changeOrigin: true, rewrite: path => path.replace("/api/authoring-qa", "/api/authoring") },
      "/api/authoring": { target: "http://127.0.0.1:6176", changeOrigin: true },
    },
    allowedHosts: ["terminal.local"],
    warmup: {
      clientFiles: ["./src/main.tsx"],
    },
  },
  plugins: [react()],
});
