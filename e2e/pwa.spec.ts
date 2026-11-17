import { expect, test } from '@playwright/test';

test.describe('PWA shell', () => {
  test('serves valid PWA manifest, icons, and service worker script under /app/', async ({
    request,
  }) => {
    const manifestRes = await request.get('/app/manifest.webmanifest');
    expect(manifestRes.status()).toBe(200);
    const manifest = (await manifestRes.json()) as {
      name: string;
      start_url: string;
      scope: string;
      display: string;
      icons: { src: string }[];
    };
    expect(manifest.name).toBe('ZH3 Marea');
    expect(manifest.start_url).toBe('/app/');
    expect(manifest.scope).toBe('/app/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.length).toBeGreaterThanOrEqual(4);
    expect(manifest.icons.every((icon) => icon.src.startsWith('/app/icons/'))).toBe(true);

    const iconRes = await request.get('/app/icons/icon-192.png');
    expect(iconRes.status()).toBe(200);

    const swRes = await request.get('/app/sw.js');
    expect(swRes.status()).toBe(200);
    expect(swRes.headers()['content-type']).toContain('javascript');
  });
});
