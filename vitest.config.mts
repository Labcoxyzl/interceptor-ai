import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    exclude: ["**/node_modules/**", "**/.git/**", "tests/e2e/**"],
    globals: true,
    setupFiles: ["./tests/setup.ts"],
    coverage: {
      provider: "v8",
      exclude: ["components/ui/**"],
      reporter: ["text", "html"],
      thresholds: {
        branches: 80,
        functions: 80,
        lines: 80,
        statements: 80,
      },
    },
  },
  resolve: {
    alias: {
      "@": new URL(".", import.meta.url).pathname,
      // `server-only` throws when imported outside a React Server bundle, so
      // alias it to a no-op for the Node/jsdom test environment.
      "server-only": new URL("./tests/shims/server-only.ts", import.meta.url).pathname,
    },
  },
});
