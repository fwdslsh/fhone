import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  timeout: 25_000,
  // Browser projects share a gateway with a single active conversation.
  workers: 1,
  use: {
    baseURL: 'http://localhost:4184',
    launchOptions: process.env.ASSISTANT_TEST_CHROMIUM ? { executablePath: process.env.ASSISTANT_TEST_CHROMIUM } : {}
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'phone', use: { ...devices['Pixel 7'] } }
  ],
  webServer: {
    command: 'bun scripts/browser-server.ts',
    url: 'http://localhost:4184/readyz',
    reuseExistingServer: false,
    timeout: 15_000
  }
});
