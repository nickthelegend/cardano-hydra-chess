import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// Proxies keep the browser same-origin (hydra-node/ogmios/kupo set no CORS
// headers) and let WS upgrade flow through the dev server.
const node = (port: number) => ({
  target: `http://127.0.0.1:${port}`,
  changeOrigin: true,
  ws: true,
  rewrite: (p: string) => p.replace(/^\/node[0-9]/, ""),
});

export default defineConfig({
  // MeshJS pulls Node-flavoured crypto deps (pbkdf2, readable-stream…) that
  // expect global/process/Buffer — polyfill them for the browser.
  plugins: [react(), nodePolyfills({ globals: { global: true, process: true, Buffer: true } })],
  build: {
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("@meshsdk") || id.includes("@cardano-sdk") || id.includes("@harmoniclabs")) return "mesh";
          if (id.includes("react")) return "react";
          if (id.includes("chess.js")) return "chess";
          return "vendor";
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/node1": node(4001),
      "/node2": node(4002),
      "/node3": node(4003),
      "/ogmios": {
        target: "http://127.0.0.1:1337",
        changeOrigin: true,
        ws: true,
        rewrite: (p) => p.replace(/^\/ogmios/, ""),
      },
      "/kupo": {
        target: "http://127.0.0.1:1442",
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/kupo/, ""),
      },
    },
  },
});
