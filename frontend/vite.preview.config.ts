import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

// Build config used only to produce the single-file HTML preview.
export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  base: "./",
  define: { "import.meta.env.VITE_API_BASE_URL": JSON.stringify(""), "import.meta.env.VITE_API_KEY": JSON.stringify("") },
  build: {
    outDir: "dist-preview",
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    rollupOptions: {
      input: path.resolve(__dirname, "preview.html"),
      output: {
        inlineDynamicImports: true,
        entryFileNames: "app.js",
        assetFileNames: "app.[ext]",
      },
    },
  },
});
