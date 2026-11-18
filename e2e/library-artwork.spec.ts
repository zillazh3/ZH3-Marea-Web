import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const PROJECT = 'tests/fixtures/project/demo.marea.json';
const LINE = 'Camino solo por la ciudad';
const ART_URL = 'https://cdn-images.dzcdn.net/marea-artwork-test.png';

async function seedProjects(page: Page): Promise<void> {
  const demo = JSON.parse(readFileSync(PROJECT, 'utf8')) as {
    lyrics: { lines: unknown[] };
  };
  await page.goto('/app/#library');
  await expect(page.getByText('Aún no hay nada aquí')).toBeVisible();
  await page.evaluate(
    async ({ demo, artUrl }) => {
      const canvas = document.createElement('canvas');
      canvas.width = 12;
      canvas.height = 8;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Cannot prepare artwork');
      ctx.fillStyle = '#2855db';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const cover = canvas.toDataURL('image/png').split(',')[1];
      const open = indexedDB.open('zh3marea');
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        open.onsuccess = () => {
          resolve(open.result);
        };
        open.onerror = () => {
          reject(open.error ?? new Error('Cannot open project database'));
        };
      });
      try {
        const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
        const projects = [
          { id: 'legacy', title: 'Saved cover', cover, coverUrl: artUrl },
          { id: 'remote', title: 'Remote cover', cover: 'eA==', coverUrl: artUrl },
          { id: 'none', title: 'No cover', cover: '', coverUrl: null },
        ];
        for (const [index, project] of projects.entries()) {
          tx.objectStore('projects').put({
            id: project.id,
            title: project.title,
            artist: 'Marea test',
            updatedAt: 3 - index,
            kind: 'syllable',
            lineCount: demo.lyrics.lines.length,
            tone: index,
            preview: ['Old preview'],
          });
          tx.objectStore('projectFiles').put(
            {
              ...demo,
              title: project.title,
              artist: 'Marea test',
              cover_png_b64: project.cover,
              track: project.coverUrl ? { id: project.id, cover_url: project.coverUrl } : null,
              editor: {
                first: 0,
                last: 0,
                style: { text_rgb: [24, 35, 48], font_frac: 0.08 },
                params: { align: 0.6 },
              },
            },
            project.id,
          );
        }
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => {
            resolve();
          };
          tx.onabort = () => {
            reject(tx.error ?? new Error('Project seed aborted'));
          };
          tx.onerror = () => {
            reject(tx.error ?? new Error('Cannot seed projects'));
          };
        });
      } finally {
        db.close();
      }
    },
    { demo, artUrl: ART_URL },
  );
  await page.reload();
}

test('renders an old project from local storage and resaves the selected lyrics', async ({
  page,
}) => {
  let remoteRequests = 0;
  await page.route('https://**/*', async (route) => {
    remoteRequests += 1;
    await route.abort();
  });
  await seedProjects(page);
  const project = page.getByRole('button', { name: 'Abrir Saved cover' });
  const thumb = project.locator('.thumb');
  await expect(thumb.locator('b')).toHaveText(LINE);
  await expect(thumb.locator('img.loaded')).toHaveAttribute('src', /^blob:/);
  await expect(thumb.locator('img.loaded')).toHaveCSS('opacity', '0.85');
  await expect(thumb.locator('b')).toHaveCSS('color', 'rgb(24, 35, 48)');
  await expect(thumb).toHaveCSS('aspect-ratio', '9 / 16');
  await expect(page.locator('video, audio, canvas')).toHaveCount(0);
  expect(remoteRequests).toBe(0);

  await project.click();
  await expect(page).toHaveURL(/#editor$/);
  const secondLine = 'las luces se derriten en el mar';
  await page.getByRole('button', { name: new RegExp(secondLine, 'i') }).click();
  await page.getByRole('link', { name: 'Biblioteca' }).click();
  await expect(thumb.locator('b')).toHaveText(new RegExp(secondLine, 'i'));
  await page.reload();
  await expect(thumb.locator('b')).toHaveText(new RegExp(secondLine, 'i'));

  for (const width of [1440, 834, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(thumb).toBeVisible();
    const box = await thumb.boundingBox();
    expect(box).not.toBeNull();
    expect((box?.x ?? width) + (box?.width ?? width)).toBeLessThanOrEqual(width);
  }
});

test('shows only the current artwork across rail and dock layouts', async ({ page }) => {
  await seedProjects(page);
  const rail = page.locator('.np');
  const railArtwork = rail.locator('.artwork img');
  await page.getByRole('button', { name: 'Abrir Saved cover' }).click();
  await expect(railArtwork).toHaveClass(/loaded/);
  await expect(railArtwork).toHaveAttribute('src', /^data:image\/png/);
  await expect(railArtwork).toHaveCSS('object-fit', 'contain');
  const embedded = await railArtwork.getAttribute('src');
  expect(embedded).toBeTruthy();

  await page.setViewportSize({ width: 834, height: 900 });
  await expect(rail).toHaveClass(/collapsed/);
  await expect(railArtwork).toHaveAttribute('src', embedded ?? '');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.player .artwork img')).toHaveAttribute('src', embedded ?? '');
  await expect(rail).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.getByRole('tab', { name: 'Fondo' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Elegir imagen…' }).click();
  await (
    await chooser
  ).setFiles({
    name: 'replacement.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      (
        await page.evaluate(() => {
          const canvas = document.createElement('canvas');
          canvas.width = 6;
          canvas.height = 9;
          return canvas.toDataURL('image/png');
        })
      ).split(',')[1] ?? '',
      'base64',
    ),
  });
  await expect(railArtwork).toHaveClass(/loaded/);
  await expect(railArtwork).not.toHaveAttribute('src', embedded ?? '');

  let release = (): void => undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    ART_URL,
    async (route) => {
      await pending;
      await route.abort();
    },
    { times: 1 },
  );
  try {
    await page.getByRole('link', { name: 'Biblioteca' }).click();
    await page.getByRole('button', { name: 'Abrir Remote cover' }).click();
    await expect(railArtwork).toHaveAttribute('src', ART_URL);
    await expect(railArtwork).toHaveCSS('opacity', '0');

    await page.getByRole('link', { name: 'Biblioteca' }).click();
    await page.getByRole('button', { name: 'Abrir No cover' }).click();
    release();
    await expect(rail).toContainText('No cover');
    await expect(railArtwork).toHaveCount(0);
  } finally {
    release();
  }

  await page.route(ART_URL, (route) =>
    route.fulfill({
      contentType: 'image/png',
      body: Buffer.from((embedded ?? '').split(',')[1] ?? '', 'base64'),
    }),
  );
  await page.getByRole('link', { name: 'Biblioteca' }).click();
  await page.getByRole('button', { name: 'Abrir Remote cover' }).click();
  await expect(railArtwork).toHaveAttribute('src', ART_URL);
  await expect(railArtwork).toHaveClass(/loaded/);

  await page.unroute(ART_URL);
  await page.route(ART_URL, (route) => route.abort());
  await page.getByRole('link', { name: 'Biblioteca' }).click();
  await page.reload();
  await page.getByRole('button', { name: 'Abrir Remote cover' }).click();
  await expect(rail).toContainText('Remote cover');
  await expect(railArtwork).toHaveCount(0);
  await expect(rail.locator('.artwork .cover')).toBeVisible();

  await page.getByRole('link', { name: 'Biblioteca' }).click();
  const activeEntry = page.locator('.entry').filter({ hasText: 'Remote cover' });
  await activeEntry.getByRole('button', { name: 'Eliminar' }).click();
  await activeEntry.getByRole('button', { name: '¿Eliminar?' }).click();
  await expect(rail).toHaveCount(0);
});
