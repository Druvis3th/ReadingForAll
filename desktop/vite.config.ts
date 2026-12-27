import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
export default defineConfig({
  plugins: [vue()],
  publicDir: "../app/public",
  clearScreen: false,
  server: {
    host: "localhost",
    port: 1420,
    strictPort: true,
    fs: { allow: ["..", "../app/styles"] },
  },
  build: { target: "es2022" },
});
