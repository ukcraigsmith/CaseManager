import { defineConfig } from "@playwright/test";
const port = 3123;
export default defineConfig({
  testDir: "e2e", timeout: 60000, fullyParallel: true, workers: 4, use: { baseURL: `http://localhost:${port}`, launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined } },
  webServer: { command: `npx vite build && rm -rf .data-e2e && mkdir -p .data-e2e && cd .data-e2e && ln -s ../dist ../db . && PORT=${port} npx tsx ../src/server/main.ts`, url: `http://localhost:${port}/healthz`, timeout: 90000 },
});
