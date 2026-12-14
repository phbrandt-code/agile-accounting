import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Under utveckling skickas /api vidare till Workern (npm run dev -w @aa/api).
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": "http://127.0.0.1:8787" } },
});
