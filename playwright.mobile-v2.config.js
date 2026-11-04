const { defineConfig, devices } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests/e2e',
  testMatch: 'mobile-v2.spec.js',
  timeout: 45000,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:8013',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'python3 demo/server.py --port 8013',
    url: 'http://127.0.0.1:8013/health',
    reuseExistingServer: false,
  },
  projects: [
    { name: 'iphone', use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium', viewport: { width: 393, height: 852 } } },
    { name: 'android', use: { ...devices['Pixel 7'], viewport: { width: 412, height: 892 }, userAgent: devices['Pixel 7'].userAgent + ' Homeport/1.0' } },
  ],
});
