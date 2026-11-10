// Opt-in live check: PIMEDIA_TEST_TOKEN_FILE points to a temporary authenticated
// session file. The test only searches and inspects editions; it never downloads.
const fs = require('node:fs');
const { test, expect } = require('@playwright/test');
const tokenFile = process.env.PIMEDIA_TEST_TOKEN_FILE;

// Traces include authenticated network requests; keep credentials out of artifacts.
test.use({ trace: 'off', video: 'off', screenshot: 'only-on-failure' });

test.describe('live OceanofPDF book discovery', () => {
  test.skip(!tokenFile, 'Requires an explicit temporary PiMedia test session');
  test.describe.configure({ timeout: 300000 });
  test.beforeEach(async ({ context }) => {
    const token = fs.readFileSync(tokenFile, 'utf8').trim();
    await context.addInitScript(value => {
      localStorage.setItem('hl_token', value);
      localStorage.setItem('hl_active_tab', 'books');
    }, token);
  });

  test('desktop prioritizes the novel and opens its OceanofPDF edition', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/?tab=books');
    const search = page.getByPlaceholder('Search books, audiobooks, authors or ISBN').filter({ visible: true });
    const sourceResponse = page.waitForResponse(response => response.url().includes('/books/search?') && response.url().includes('source=oceanofpdf'), { timeout: 240000 });
    await search.fill('Kafka on the Shore by Murakami');
    await search.press('Enter');
    const source = await (await sourceResponse).json();
    expect(['ok', 'cached'], source.provider.message).toContain(source.provider.state);
    const first = page.locator('.booksDesktopV2GlobalSearch section button').first();
    await expect(first.locator('small')).toHaveText('Haruki Murakami · OceanofPDF', { timeout: 240000 });
    await expect(first.locator('strong')).toHaveText('Kafka on the Shore');
    await page.screenshot({ path: testInfo.outputPath('desktop-search.png') });
    await first.click();
    const detail = page.locator('.booksDesktopV2Detail').filter({ visible: true });
    await expect(detail.locator('h2')).toHaveText('Kafka on the Shore');
    await expect(detail).toContainText('Available from OceanofPDF');
    await expect(detail.getByRole('button', { name: 'Download & read', exact: true })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('desktop-edition.png') });
  });

  test('phone offers the correct OceanofPDF EPUB', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?tab=books');
    await page.getByRole('button', { name: 'Read', exact: true }).click();
    await page.getByText('Find books', { exact: true }).filter({ visible: true }).first().click();
    const search = page.getByPlaceholder('Title or author', { exact: true });
    const sourceResponse = page.waitForResponse(response => response.url().includes('/books/search?') && response.url().includes('source=oceanofpdf'), { timeout: 240000 });
    await search.fill('Kafka on the Shore by Murakami');
    await search.press('Enter');
    const source = await (await sourceResponse).json();
    expect(['ok', 'cached'], source.provider.message).toContain(source.provider.state);
    const first = page.locator('#pm3 .row').filter({ has: page.getByRole('button', { name: 'Get', exact: true }) }).first();
    await expect(first.locator('.r1')).toHaveText('Kafka on the Shore', { timeout: 240000 });
    await expect(first.locator('.r2')).toHaveText('Haruki Murakami · EPUB · OceanofPDF');
    await expect(first.getByRole('button', { name: 'Get', exact: true })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('phone-search.png') });
  });
});
