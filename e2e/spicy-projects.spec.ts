import { readFileSync } from 'node:fs';
import { expect, test, type Page, type Route } from '@playwright/test';

const TRACK_ID = '7KNmIjcmGJIBrhP2s5Vioe';
const PROJECT_ID = 'legacy-spicy-browser';
const TITLE = 'Spicy migration browser';
const EDITOR = {
  first: 2,
  last: 6,
  preset: 'Marea',
  audio_source: 'file',
  style: { font_frac: 0.08, wm_text: 'Browser edit' },
  params: { align: 0.4, motion: 'rebote', vib: false },
  fx: { fx_intensity: 0.8, adapt_bg: true },
};
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
};
const LYRICS = {
  Body: {
    Type: 'Syllable',
    source: 'spicy_lyrics',
    UploadAttribution: {
      Uploader: { username: 'Browser Uploader', url: 'https://example.com/uploader' },
      Maker: { username: 'Browser Maker', url: 'https://example.com/maker' },
    },
    Content: [
      { Lead: { Syllables: [{ Text: 'Browser lyric', StartTime: 1, EndTime: 3 }] } },
      { Lead: { Syllables: [{ Text: 'Second line', StartTime: 4, EndTime: 6 }] } },
    ],
  },
};

async function respond(route: Route, status: number, body: unknown): Promise<void> {
  if (route.request().method() === 'OPTIONS') {
    await route.fulfill({ status: 204, headers: CORS });
    return;
  }
  await route.fulfill({
    status,
    headers: CORS,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

/** Seed after the app creates the DB; reload exercises its startup scrub of existing records. */
async function seedLegacyProject(page: Page): Promise<void> {
  const original = JSON.parse(
    readFileSync('tests/fixtures/project/rich.marea.json', 'utf8'),
  ) as Record<string, unknown>;
  await page.addInitScript(() => {
    localStorage.setItem('spicyKey', 'sl_pk_browser_projects');
  });
  await page.goto('/app/#library');
  await expect(page.getByText('Aún no hay nada aquí')).toBeVisible();
  await page.evaluate(
    async ({ raw, editor, id, title, trackId }) => {
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('zh3marea');
        open.onerror = () => {
          reject(open.error ?? new Error('Cannot open browser database'));
        };
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['projectFiles', 'projects', 'lyricsCache'], 'readwrite');
          tx.objectStore('projectFiles').put(
            {
              ...raw,
              title,
              track: {
                id: trackId,
                title,
                artists: ['Browser artist'],
                album: '',
                duration_ms: 20_000,
              },
              editor,
            },
            id,
          );
          tx.objectStore('projects').put({
            id,
            title,
            artist: 'Browser artist',
            updatedAt: 123456,
            kind: 'syllable',
            lineCount: 12,
            tone: 1,
            preview: ['stale provider lyric'],
          });
          tx.objectStore('lyricsCache').put(
            { t: Date.now(), data: { lyric: 'cached provider lyric' } },
            `spicy|${trackId}`,
          );
          tx.objectStore('lyricsCache').put(
            { t: Date.now(), data: 'unrelated cache' },
            'lrclib|control',
          );
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error ?? new Error('Cannot seed browser database'));
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error ?? new Error('Browser database seed aborted'));
          };
        };
      });
    },
    { raw: original, editor: EDITOR, id: PROJECT_ID, title: TITLE, trackId: TRACK_ID },
  );
  await page.reload();
  await expect(page.getByRole('button', { name: `Abrir ${TITLE}` })).toBeVisible();
}

async function storedState(page: Page) {
  return page.evaluate(
    async ({ id, trackId }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('zh3marea');
        open.onsuccess = () => {
          resolve(open.result);
        };
        open.onerror = () => {
          reject(open.error ?? new Error('Cannot open browser database'));
        };
      });
      try {
        const tx = db.transaction(['projectFiles', 'projects', 'lyricsCache'], 'readonly');
        const read = (store: string, key: string) =>
          new Promise<unknown>((resolve, reject) => {
            const request = tx.objectStore(store).get(key);
            request.onsuccess = () => {
              resolve(request.result as unknown);
            };
            request.onerror = () => {
              reject(request.error ?? new Error('Cannot read browser database'));
            };
          });
        const [file, meta, spicyCache, otherCache] = await Promise.all([
          read('projectFiles', id),
          read('projects', id),
          read('lyricsCache', `spicy|${trackId}`),
          read('lyricsCache', 'lrclib|control'),
        ]);
        return { file, meta, spicyCache, otherCache };
      } finally {
        db.close();
      }
    },
    { id: PROJECT_ID, trackId: TRACK_ID },
  );
}

test('scrubs legacy Spicy storage and downloads a reference without provider requests', async ({
  page,
}) => {
  let providerRequests = 0;
  await page.route(/^https:\/\/(api\.spicylyrics\.org|lrclib\.net)\//, async (route) => {
    providerRequests += 1;
    await route.abort();
  });
  await seedLegacyProject(page);
  const preview = page.getByRole('button', { name: `Abrir ${TITLE}` }).locator('.thumb');
  await expect(preview.locator('b')).toHaveText(TITLE);
  await expect(preview.getByText('stale provider lyric')).toHaveCount(0);
  const stored = await storedState(page);
  expect(stored.file).toMatchObject({
    schema: 'marea.web-reference',
    reference: { provider: 'spicy', trackId: TRACK_ID },
    title: TITLE,
    audio: { path: 'D:\\música\\canción.mp3', offset_ms: -120.5 },
    editor: EDITOR,
    background: { dim: 0.4, blur: 2.5 },
  });
  expect(stored.file).not.toHaveProperty('lyrics');
  expect(stored.meta).toMatchObject({ id: PROJECT_ID, updatedAt: 123456, preview: [] });
  expect(stored.spicyCache).toBeUndefined();
  expect(stored.otherCache).toMatchObject({ data: 'unrelated cache' });
  const pendingDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Descargar .marea.json' }).click();
  const download = await pendingDownload;
  expect(download.suggestedFilename()).toBe(`${TITLE}.marea.json`);
  const downloaded = JSON.parse(readFileSync(await download.path(), 'utf8')) as Record<
    string,
    unknown
  >;
  expect(downloaded).toMatchObject({ schema: 'marea.web-reference', editor: EDITOR });
  expect(downloaded).not.toHaveProperty('lyrics');
  expect(JSON.stringify(downloaded)).not.toContain('stale provider lyric');
  expect(providerRequests).toBe(0);
});

test('hydrates a saved reference and displays clickable uploader and maker credits', async ({
  page,
}) => {
  await page.route('https://api.spicylyrics.org/**', (route) => respond(route, 200, LYRICS));
  await page.route('https://lrclib.net/**', (route) => respond(route, 404, {}));
  await seedLegacyProject(page);
  await page.getByRole('button', { name: `Abrir ${TITLE}` }).click();
  await expect(page).toHaveURL(/\/app\/#editor$/);
  await expect(page.getByRole('heading', { level: 2, name: TITLE })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Browser Uploader' })).toHaveAttribute(
    'href',
    'https://example.com/uploader',
  );
  await expect(page.getByRole('link', { name: 'Browser Maker' })).toHaveAttribute(
    'href',
    'https://example.com/maker',
  );
  expect((await storedState(page)).file).not.toHaveProperty('lyrics');
});

test('keeps an unavailable reference and retries hydration when the provider returns', async ({
  page,
}) => {
  let offline = true;
  await page.route('https://api.spicylyrics.org/**', (route) =>
    offline ? route.abort('internetdisconnected') : respond(route, 200, LYRICS),
  );
  await page.route('https://lrclib.net/**', (route) => route.abort('internetdisconnected'));
  await seedLegacyProject(page);
  const reference = (await storedState(page)).file;
  await page.getByRole('button', { name: `Abrir ${TITLE}` }).click();
  const retry = page.getByRole('button', { name: 'Reintentar', exact: true });
  await expect(retry).toBeVisible();
  await expect(page).toHaveURL(/\/app\/#library$/);
  expect((await storedState(page)).file).toEqual(reference);
  offline = false;
  await retry.click();
  await expect(page).toHaveURL(/\/app\/#editor$/);
  await expect(page.getByRole('link', { name: 'Browser Maker' })).toBeVisible();
});
