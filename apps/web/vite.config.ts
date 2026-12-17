import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: process.env.VITE_BASE_PATH || "/",
  plugins: [react()],
  define: {
    "process.env": {},
    global: "globalThis",
  },
  optimizeDeps: {
    exclude: ["cat_mouse_engine_wasm"],
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/gsap")) return "gsap";
        },
      },
    },
  },
  server: {
    port: 5173,
    fs: {
      allow: ["..", "../.."],
    },
  },
});
