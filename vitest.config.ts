import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    environmentMatchGlobs: [["tests/adapter-*.test.ts", "jsdom"]],
    globals: false,
    reporters: ["default"],
  },
});
