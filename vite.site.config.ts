import { defineConfig } from "vite";

export default defineConfig({
  root: "site",
  base: "./",
  server: { host: "127.0.0.1", port: 8770, strictPort: true },
  preview: { host: "127.0.0.1", port: 8770, strictPort: true },
  build: { outDir: "../dist/site", emptyOutDir: true },
});
