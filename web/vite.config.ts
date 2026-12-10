import { defineConfig } from "vite";

// Relative base: the same build works at / (local preview) and /segue/ (GitHub Pages).
export default defineConfig({
  base: "./",
  worker: { format: "es" },
  build: { target: "es2022" },
});
