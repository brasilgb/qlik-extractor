import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  // Permite servir o app sob um subcaminho (ex.: /qlik-extractor/) atrás do nginx do host,
  // mantendo "/" como padrão para desenvolvimento local.
  base: process.env.VITE_BASE_PATH || "/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src")
    }
  },
  server: {
    port: 3000,
    proxy: {
      "/api": "http://127.0.0.1:3001",
      "/health": "http://127.0.0.1:3001"
    }
  },
  preview: {
    port: 3000,
    host: "0.0.0.0"
  },
  test: {
    environment: "jsdom",
    setupFiles: "./src/testSetup.ts"
  }
});
