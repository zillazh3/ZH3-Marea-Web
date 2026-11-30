import { readFileSync } from 'node:fs';
import { expect, test, type Page, type Route } from '@playwright/test';
import type * as Opfs from '../src/features/storage/opfs';

const FIXTURES = 'tests/fixtures';
const TTML = `${FIXTURES}/lyrics/marea-de-luz.ttml`;
const RICH_PROJECT = `${FIXTURES}/project/rich.marea.json`;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET',
};

/** Answers the browser's preflight and the request itself, so tests never reach the real services. */
async function mock(route: Route, status: number, body: unknown): Promise<void> {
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

async function pickWith(
  page: Page,
  buttonName: string,
  files: string | { name: string; mimeType: string; buffer: Buffer },
): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: buttonName }).click();
  await (await chooser).setFiles(files);
}

test.describe('opening lyrics', () => {
  test('opens the demo song, keeps it in the library and survives a reload', async ({ page }) => {
    await page.goto('/app/');
    await page.getByRole('button', { name: 'Probar con la canción demo' }).click();

    await expect(page).toHaveURL(/\/app\/#editor$/);
    await expect(page.getByRole('heading', { level: 2, name: 'Marea de luz' })).toBeVisible();
    await expect(page.getByText('Abrí «Marea de luz» en el Editor')).toBeVisible();

    await page.reload();
    await page.goto('/app/#library');
    await expect(page.getByRole('button', { name: 'Abrir Marea de luz' })).toBeVisible();
    await page.goto('/app/');
    await expect(page.getByRole('button', { name: 'Abrir Marea de luz' })).toBeVisible();
  });

  test('opens a .ttml file and names the project after the file', async ({ page }) => {
    await page.goto('/app/');
    await pickWith(page, 'Abrir .ttml', TTML);

    await expect(page).toHaveURL(/\/app\/#editor$/);
    await expect(page.getByRole('heading', { level: 2, name: 'marea-de-luz' })).toBeVisible();
    await expect(page.getByText('Letra por sílaba')).toBeVisible();
  });

  test('explains what is wrong with a file that is not lyrics', async ({ page }) => {
    await page.goto('/app/');
    await pickWith(page, 'Abrir .ttml', {
      name: 'notas.ttml',
      mimeType: 'text/plain',
      buffer: Buffer.from('esto no es xml'),
    });

    await expect(page.getByText(/no es un TTML válido/)).toBeVisible();
    await expect(page).toHaveURL(/\/app\/#home$/);
  });

  test('imports a non-provider desktop .marea.json and downloads it back unchanged in substance', async ({
    page,
  }) => {
    const original = JSON.parse(readFileSync(RICH_PROJECT, 'utf8')) as {
      title: string;
      schema: string;
      lyrics: { source: string; lines: unknown[] };
      cinematic: unknown;
      editor: unknown;
    };

    // Provider-derived imports are intentionally references; own files retain desktop compatibility.
    original.lyrics.source = '';
    await page.goto('/app/');
    await pickWith(page, 'Abrir proyecto', {
      name: 'own.marea.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(original)),
    });
    await expect(page.getByRole('heading', { level: 2, name: original.title })).toBeVisible();

    await page.goto('/app/#library');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Descargar .marea.json' }).click();
    const saved = await download;
    expect(saved.suggestedFilename()).toBe(`${original.title}.marea.json`);

    const path = await saved.path();
    const roundTripped = JSON.parse(readFileSync(path, 'utf8')) as typeof original;
    expect(roundTripped.schema).toBe(original.schema);
    expect(roundTripped.lyrics.lines).toHaveLength(original.lyrics.lines.length);
    expect(roundTripped.cinematic).toEqual(original.cinematic);
    expect(roundTripped.editor).toEqual(original.editor);
  });

  test('refuses a file that is not a ZH3 Marea project', async ({ page }) => {
    await page.goto('/app/');
    await pickWith(page, 'Abrir proyecto', {
      name: 'otro.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{"schema":"otra.cosa","version":1}'),
    });
    await expect(page.getByText('Ese archivo no es un proyecto de ZH3 Marea.')).toBeVisible();
  });
});

test.describe('library', () => {
  test('deletes a project after a second press', async ({ page }) => {
    await page.goto('/app/');
    await page.getByRole('button', { name: 'Probar con la canción demo' }).click();
    await expect(page).toHaveURL(/\/app\/#editor$/);
    await page.goto('/app/#library');

    await page.getByRole('button', { name: 'Eliminar' }).click();
    await expect(page.getByRole('button', { name: '¿Eliminar?' })).toBeVisible();
    await page.getByRole('button', { name: '¿Eliminar?' }).click();

    await expect(page.getByText('Aún no hay nada aquí')).toBeVisible();
  });

  test('shows the empty state for clips', async ({ page }) => {
    await page.goto('/app/#library');
    await page.getByRole('button', { name: 'Clips' }).click();
    await expect(page.getByText('Todavía no hay clips')).toBeVisible();
  });

  test('does not overlap Library filter buttons with the phone settings button', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/app/#library');

    const filterBox = await page.getByRole('group', { name: 'Filtrar biblioteca' }).boundingBox();
    const settingsBox = await page.getByRole('link', { name: 'Ajustes' }).boundingBox();
    expect(filterBox).not.toBeNull();
    expect(settingsBox).not.toBeNull();
    if (!filterBox || !settingsBox) return;

    const overlapsX =
      filterBox.x < settingsBox.x + settingsBox.width &&
      filterBox.x + filterBox.width > settingsBox.x;
    const overlapsY =
      filterBox.y < settingsBox.y + settingsBox.height &&
      filterBox.y + filterBox.height > settingsBox.y;
    expect(overlapsX && overlapsY).toBe(false);
  });
});

test.describe('search', () => {
  const TRACKS = [
    {
      id: 1,
      trackName: 'Marea alta',
      artistName: 'Los Cuervos',
      albumName: '',
      duration: 200,
      instrumental: false,
      syncedLyrics: '[00:01.00] Hola mundo\n[00:04.00] Segundo verso\n[00:08.00] Tercero',
      hasWordSync: false,
      lyricsfile: '',
    },
    {
      id: 2,
      trackName: 'Marea baja',
      artistName: 'Los Cuervos',
      albumName: '',
      duration: 180,
      instrumental: false,
      syncedLyrics: '',
      hasWordSync: false,
      lyricsfile: '',
    },
  ];

  test('lists results with their lyrics badge and opens one', async ({ page }) => {
    await page.route('https://lrclib.net/api/search*', (route) => mock(route, 200, TRACKS));
    await page.route('**/api/deezer/search*', (route) => mock(route, 200, { data: [] }));
    await page.goto('/app/#search');
    await page.getByRole('searchbox', { name: 'Buscar canción' }).fill('marea');

    await expect(page.getByText('Marea alta')).toBeVisible();
    await expect(page.getByText('Letra por línea')).toBeVisible();
    await expect(page.getByText('Sin letra sincronizada')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Crear clip' }).last()).toBeDisabled();

    await page.getByRole('button', { name: 'Crear clip' }).first().click();
    await expect(page).toHaveURL(/\/app\/#editor$/);
    await expect(page.getByRole('heading', { level: 2, name: 'Marea alta' })).toBeVisible();
  });

  test('normalizes dirty titles, groups duplicates, enriches covers via Deezer, and exports a clip without tainting canvas', async ({
    page,
  }) => {
    test.setTimeout(process.env.CI ? 300_000 : 120_000);
    const TINY_PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVQI12P4z8DwHwcAAf8A/Q1y4T8AAAAASUVORK5CYII=',
      'base64',
    );
    await page.route('https://lrclib.net/api/search*', (route) =>
      mock(route, 200, [
        {
          id: 10,
          trackName: 'Humbe - KINTSUGI (Lyric Video)',
          artistName: 'HUMBE',
          albumName: '',
          duration: 200,
          instrumental: false,
          syncedLyrics: '[00:01.00] Linea uno\n[00:04.00] Linea dos',
          hasWordSync: false,
          lyricsfile: '',
        },
        {
          id: 11,
          trackName: 'KINTSUGI [Official Audio]',
          artistName: 'Humbe',
          albumName: '',
          duration: 200,
          instrumental: false,
          syncedLyrics: '[00:01.00] Linea uno',
          hasWordSync: true,
          lyricsfile:
            "version: '1.0'\nlines:\n  - {text: Linea uno, start_ms: 1000, end_ms: 2000}\n",
        },
        {
          id: 12,
          trackName: 'KINTSUGI (Sped Up)',
          artistName: 'Humbe',
          albumName: '',
          duration: 165,
          instrumental: false,
          syncedLyrics: '[00:01.00] Rapido',
          hasWordSync: false,
          lyricsfile: '',
        },
      ]),
    );
    await page.route('**/api/deezer/search*', (route) => {
      const q = new URL(route.request().url()).searchParams.get('q') ?? '';
      if (q.toLowerCase().includes('sped')) {
        return mock(route, 200, {
          data: [
            {
              id: 902,
              title: 'KINTSUGI (Sped Up)',
              duration: 165,
              artist: { name: 'Humbe' },
              album: {
                title: 'KINTSUGI (Sped Up)',
                cover_medium: 'https://cdn-images.dzcdn.net/images/cover/sped/250x250.jpg',
                cover_xl: 'https://cdn-images.dzcdn.net/images/cover/sped/1000x1000.jpg',
              },
            },
          ],
        });
      }
      return mock(route, 200, {
        data: [
          {
            id: 901,
            title: 'KINTSUGI',
            duration: 200,
            artist: { name: 'Humbe' },
            album: {
              title: 'ESENCIA',
              cover_medium: 'https://cdn-images.dzcdn.net/images/cover/kintsugi/250x250.jpg',
              cover_xl: 'https://cdn-images.dzcdn.net/images/cover/kintsugi/1000x1000.jpg',
            },
          },
        ],
      });
    });
    await page.route('**/api/deezer/track/*', (route) => mock(route, 404, {}));
    await page.route('https://itunes.apple.com/search*', (route) =>
      mock(route, 200, { results: [] }),
    );
    await page.route('https://cdn-images.dzcdn.net/**', (route) =>
      route.fulfill({
        status: 200,
        headers: CORS,
        contentType: 'image/png',
        body: TINY_PNG,
      }),
    );

    await page.goto('/app/#search');
    await page.getByRole('searchbox', { name: 'Buscar canción' }).fill('Kintsugi');

    await expect(page.getByText('KINTSUGI', { exact: true })).toBeVisible();
    await expect(page.getByText('KINTSUGI (Sped Up)')).toBeVisible();
    await expect(page.getByRole('button', { name: /Mostrar 1 versión más/ })).toBeVisible();
    await expect(
      page.locator('img[src="https://cdn-images.dzcdn.net/images/cover/kintsugi/250x250.jpg"]'),
    ).toBeVisible();

    await page.getByRole('button', { name: /Mostrar 1 versión más/ }).click();
    await expect(page.getByRole('button', { name: /Ocultar 1 versión/ })).toBeVisible();

    await page.getByRole('button', { name: 'Crear clip' }).first().click();
    await expect(page).toHaveURL(/\/app\/#editor$/);
    await expect(page.getByRole('heading', { level: 2, name: 'KINTSUGI' })).toBeVisible();
    await expect(page.getByRole('main').getByRole('button', { name: 'Reproducir' })).toBeEnabled({
      timeout: 30_000,
    });

    // Verify the Deezer cover was saved and exports to MP4 cleanly without canvas tainting.
    await page.getByRole('button', { name: /Linea uno/ }).click();
    await page.getByRole('combobox', { name: 'Formato' }).click();
    await page.getByRole('option', { name: 'Cuadrado 1080×1080' }).click();
    await page.getByRole('button', { name: 'Exportar', exact: true }).click();
    await page.getByRole('link', { name: /Exportaciones/ }).click();
    const downloadBtn = page.getByRole('button', { name: 'Descargar' });
    await expect(downloadBtn).toBeVisible({ timeout: process.env.CI ? 240_000 : 90_000 });
    const downloadPromise = page.waitForEvent('download');
    await downloadBtn.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.mp4$/);
  });

  test('says so when nothing matches', async ({ page }) => {
    await page.route('https://lrclib.net/api/search*', (route) => mock(route, 200, []));
    await page.goto('/app/#search');
    await page.getByRole('searchbox', { name: 'Buscar canción' }).fill('zzzz');
    await expect(page.getByText('No encontré resultados')).toBeVisible();
  });

  test('explains a service outage', async ({ page }) => {
    await page.route('https://lrclib.net/api/search*', (route) => mock(route, 503, {}));
    await page.goto('/app/#search');
    await page.getByRole('searchbox', { name: 'Buscar canción' }).fill('marea');
    await expect(page.getByRole('alert')).toHaveText(/LRCLIB está ocupado/);
  });

  test('parses a Spotify track URL and ISRC locally without Spotify API calls, and disables wordfx on line/static sync', async ({
    page,
  }) => {
    let spotifyApiCalls = 0;
    await page.route('https://api.spotify.com/**', async (route) => {
      spotifyApiCalls += 1;
      await route.abort();
    });
    await page.route('https://open.spotify.com/oembed*', async (route) => {
      await mock(route, 200, {
        title: 'Animals',
        thumbnail_url: 'https://image-cdn-ak.spotifycdn.com/image/mock-cover',
      });
    });
    await page.route('https://image-cdn-ak.spotifycdn.com/**', async (route) => {
      await route.fulfill({
        status: 200,
        headers: CORS,
        contentType: 'image/png',
        body: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVQI12P4z8DwHwcAAf8A/Q1y4T8AAAAASUVORK5CYII=',
          'base64',
        ),
      });
    });
    await page.route('https://lrclib.net/api/search*', async (route) => {
      await mock(route, 200, [
        {
          trackName: 'Animals',
          artistName: 'Maroon 5',
          albumName: 'V',
          duration: 231,
          plainLyrics: 'Letra estática',
        },
      ]);
    });
    await page.route('https://itunes.apple.com/lookup*', async (route) => {
      await mock(route, 200, {
        resultCount: 1,
        results: [
          {
            wrapperType: 'track',
            trackName: 'Animals',
            artistName: 'Maroon 5',
            collectionName: 'V',
            trackTimeMillis: 231000,
            artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/100x100bb.jpg',
          },
        ],
      });
    });
    await page.route('https://api.spicylyrics.org/v1/lyrics/*', async (route) => {
      const url = route.request().url();
      if (url.endsWith('/7KNmIjcmGJIBrhP2s5Vioe') || url.endsWith('/1440857781')) {
        await mock(route, 200, {
          id: '7KNmIjcmGJIBrhP2s5Vioe',
          ids: { spotify: '7KNmIjcmGJIBrhP2s5Vioe', apple_music: '1440857781' },
          type: 'Line',
          source: 'spicy_lyrics',
          SongWriters: ['Adam Levine', 'Shellback'],
          UploadAttribution: { Uploader: { username: 'Ana' }, Maker: { username: 'Leo' } },
          content: [{ Text: 'Línea de prueba', StartTime: 1, EndTime: 3 }],
        });
        return;
      }
      if (url.endsWith('/USRC17607839')) {
        await mock(route, 200, {
          id: '7KNmIjcmGJIBrhP2s5Vioe',
          type: 'Static',
          source: 'spotify',
          content: [{ Text: 'Letra estática' }],
        });
        return;
      }
      await mock(route, 429, {});
    });

    await page.goto('/app/#search');
    const box = page.getByRole('searchbox', { name: 'Buscar canción' });
    await box.fill('https://open.spotify.com/track/7KNmIjcmGJIBrhP2s5Vioe?si=xyz');
    await expect(page.getByText('Animals')).toBeVisible();
    await expect(page.getByText('Maroon 5')).toBeVisible();
    await expect(page.getByText('Letra por línea')).toBeVisible();
    await page.getByRole('button', { name: 'Crear clip' }).click();

    await expect(page).toHaveURL(/\/app\/#editor$/);
    await expect(page.getByRole('heading', { level: 2, name: 'Animals' })).toBeVisible();
    await expect(page.getByText('Escrita por Adam Levine, Shellback')).toBeVisible();
    await expect(page.getByText(/Sincronización por línea/)).toBeVisible();
    await expect(page.getByText(/Efectos por palabra desactivados/)).toBeVisible();
    await expect(page.getByRole('slider', { name: 'Intensidad FX' })).toBeDisabled();
    await expect(page.getByText(/Ana/)).toBeVisible();
    await expect(page.getByText(/Leo/)).toBeVisible();

    await page.goto('/app/#search');
    await box.fill('us-rc1-76-07839');
    await expect(page.locator('.results').getByText('Animals')).toBeVisible();
    await expect(page.locator('.results').getByText('Maroon 5')).toBeVisible();
    await expect(page.getByText('Letra estática (sin tiempos)')).toBeVisible();
    await page.getByRole('button', { name: 'Crear clip' }).click();
    await expect(page).toHaveURL(/\/app\/#editor$/);
    await expect(page.getByText(/Letra estática sin tiempos/)).toBeVisible();
    await expect(page.getByRole('slider', { name: 'Intensidad FX' })).toBeDisabled();

    await page.goto('/app/#search');
    await box.fill('https://music.apple.com/us/song/animals/1440857781');
    await expect(page.locator('.results').getByText('Animals')).toBeVisible();
    await expect(page.locator('.results').getByText('Maroon 5')).toBeVisible();

    await page.goto('/app/#search');
    await box.fill('1440857781');
    await expect(page.locator('.results').getByText('Animals')).toBeVisible();

    await page.goto('/app/#search');
    await box.fill('spotify:track:AAAAAAAAAAAAAAAAAAAAAA');
    await expect(page.getByRole('alert')).toHaveText(/Spicy Lyrics pide esperar/);
    await expect(page.getByText(/Busca por título y artista/)).toBeVisible();
    expect(spotifyApiCalls).toBe(0);
  });
});

test.describe('settings', () => {
  test('keeps the Spicy Lyrics key and tests it', async ({ page }) => {
    await page.route('https://api.spicylyrics.org/**', (route) => mock(route, 200, {}));
    await page.goto('/app/#settings');
    await page.getByText('Avanzado', { exact: true }).click();
    await page.getByLabel('Clave de acceso').fill('sl_pk_prueba');
    await page.getByRole('button', { name: 'Probar clave' }).click();
    await expect(page.getByText('La clave funciona')).toBeVisible();

    await page.reload();
    await page.getByText('Avanzado', { exact: true }).click();
    await expect(page.getByLabel('Clave de acceso')).toHaveValue('sl_pk_prueba');
  });

  test('says when Spicy rejects the key', async ({ page }) => {
    await page.route('https://api.spicylyrics.org/**', (route) => mock(route, 401, {}));
    await page.goto('/app/#settings');
    await page.getByText('Avanzado', { exact: true }).click();
    await page.getByLabel('Clave de acceso').fill('sl_pk_rejected');
    await page.getByRole('button', { name: 'Probar clave' }).click();
    await expect(page.getByText(/Spicy Lyrics no aceptó la clave/)).toBeVisible();
  });

  test('switches language by hand and remembers it', async ({ page }) => {
    await page.goto('/app/#settings');
    await page.getByRole('combobox', { name: 'Idioma' }).click();
    await page.getByRole('option', { name: 'English' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings');
  });
});

test.describe('english system', () => {
  test.use({ locale: 'en-US' });

  test('detects the language and localizes errors', async ({ page }) => {
    await page.goto('/app/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Home');
    await pickWith(page, 'Open .ttml', {
      name: 'x.ttml',
      mimeType: 'text/plain',
      buffer: Buffer.from('nope'),
    });
    await expect(page.getByText(/isn't valid TTML/)).toBeVisible();
  });
});

test.describe('browser storage', () => {
  test('writes and reads a large file in the origin private file system', async ({ page }) => {
    await page.goto('/app/');
    const result = await page.evaluate(async () => {
      const path = '/src/features/storage/opfs.ts'; // served by the dev server; a variable keeps the bundler out of it
      const { writeFile, readFile, removeFile } = (await import(
        /* @vite-ignore */ path
      )) as typeof Opfs;
      const bytes = new Uint8Array(2_000_000).map((_, i) => i % 251);
      await writeFile(['audio'], 'prueba.bin', new Blob([bytes]));
      const back = await readFile(['audio'], 'prueba.bin');
      const read = back ? new Uint8Array(await back.arrayBuffer()) : null;
      await removeFile(['audio'], 'prueba.bin');
      const gone = await readFile(['audio'], 'prueba.bin');
      return { size: read?.length ?? -1, sample: read?.[1000] ?? -1, gone: gone === null };
    });
    expect(result).toEqual({ size: 2_000_000, sample: 1000 % 251, gone: true });
  });
});
