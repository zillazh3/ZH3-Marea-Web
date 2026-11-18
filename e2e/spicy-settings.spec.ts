import { expect, test } from '@playwright/test';

test('hides the optional override, rejects secret keys and keeps public overrides across reloads', async ({
  page,
}) => {
  await page.goto('/app/#settings');
  const key = page.getByLabel('Clave de acceso');
  await expect(key).not.toBeVisible();
  await page.getByText('Avanzado', { exact: true }).click();
  await key.fill(Buffer.from([115, 108, 95, 115, 107, 95]).toString() + 'test');
  await key.press('Tab');
  await expect(page.getByText(/Las claves secretas nunca/)).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('spicyKey'))).toBeNull();
  await key.fill('sl_pk_browser_test');
  await key.press('Tab');
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('spicyKey')))
    .toBe('sl_pk_browser_test');
  await page.reload();
  await page.getByText('Avanzado', { exact: true }).click();
  await expect(key).toHaveValue('sl_pk_browser_test');
  await key.fill('');
  await key.press('Tab');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('spicyKey'))).toBeNull();
  await page.reload();
  await page.getByText('Avanzado', { exact: true }).click();
  await expect(key).toHaveValue('');
});
