module.exports = {
  testDir: './tests/e2e',
  timeout: 30000,
  use: {
    baseURL: process.env.PIMEDIA_BASE_URL || 'http://127.0.0.1:8009',
    trace: 'retain-on-failure',
  },
};
