import { expect, fulfillJson, test } from './guard';
import type { Page } from '@playwright/test';

const LRCLIB_TRACK = {
  id: 77,
  trackName: 'Brisa Nocturna',
  artistName: 'Artista Sol',
  albumName: '',
  duration: 192,
  instrumental: false,
  syncedLyrics: '[00:05.00] Brisa nocturna\n[00:09.00] Sobre el mar\n[00:13.00] Y la luna',
  hasWordSync: false,
  lyricsfile: '',
};

/** One second of silence as a 16-bit mono WAV, enough for the browser to decode. */
function silentWav(): Buffer {
  const rate = 8000;
  const data = Buffer.alloc(rate * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

async function mockServices(page: Page): Promise<void> {
  await page.route('https://lrclib.net/api/**', (route) =>
    route.request().url().includes('/api/search')
      ? fulfillJson(route, [LRCLIB_TRACK])
      : fulfillJson(route, LRCLIB_TRACK),
  );
  await page.route('https://api.spicylyrics.org/**', (route) => fulfillJson(route, {}));
  await page.route('**/api/deezer/search*', (route) => fulfillJson(route, { data: [] }));
}

async function openDemoInEditor(page: Page): Promise<void> {
  await page.goto('/app/');
  await page.getByRole('button', { name: 'Probar con la canción demo' }).click();
  await expect(page).toHaveURL(/\/app\/#editor$/);
  // The preview runs CanvasKit (WebAssembly) in a worker, so this is ready only if that worker may compile it.
  await expect(page.getByRole('main').getByRole('button', { name: 'Reproducir' })).toBeEnabled({
    timeout: 30_000,
  });
}

test.describe('the app under its policy', () => {
  test('opens Chroma offline after loading the production renderer once', async ({
    page,
    context,
  }) => {
    await page.goto('/app/');
    await page.waitForFunction(() => navigator.serviceWorker.controller);

    const openChroma = async (): Promise<void> => {
      await page.getByRole('button', { name: 'Probar con la canción demo' }).click();
      await page.getByRole('combobox', { name: 'Visualización de letras' }).click();
      await page.getByRole('option', { name: 'Chroma Kinetic' }).click();
      await expect(page.locator('.preview')).toHaveAttribute('aria-busy', 'false', {
        timeout: 20_000,
      });
      await expect(page.getByRole('combobox', { name: 'Formato' })).toHaveAttribute(
        'data-value',
        'square',
      );
    };
    await openChroma();
    await page.waitForFunction(async () => {
      for (const key of await caches.keys()) {
        const urls = (await (await caches.open(key)).keys()).map((request) => request.url);
        if (
          urls.some((url) => /canvaskit-.+\.wasm$/.test(url)) &&
          urls.some((url) => /Anton-Regular-.+\.ttf$/.test(url))
        )
          return true;
      }
      return false;
    });

    await page.goto('about:blank');
    await context.setOffline(true);
    const response = await page.goto('/app/');
    expect(response?.fromServiceWorker()).toBe(true);
    await openChroma();
  });

  test('starts the Oleaje studio worker on the production build', async ({ page }) => {
    await page.goto('/app/#oleaje');
    await expect(page.getByRole('main').getByRole('button', { name: 'Pausar' })).toBeEnabled({
      timeout: 20_000,
    });
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('walks every screen, the editor tabs, the palette and the data dialog', async ({ page }) => {
    await mockServices(page);
    await openDemoInEditor(page);

    for (const tab of ['Estilo', 'Fondo', 'Audio', 'Marca de agua', 'Anzuelo']) {
      await page.getByRole('tab', { name: tab }).click();
      await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
    }
    await page.getByRole('main').getByRole('button', { name: 'Reproducir' }).click();
    await page.waitForTimeout(600);

    await page.getByRole('link', { name: 'Buscar' }).click();
    await page.getByRole('searchbox', { name: 'Buscar canción' }).fill('brisa');
    await expect(page.getByText('Brisa Nocturna')).toBeVisible();
    await page.getByRole('button', { name: 'Crear clip' }).first().click();
    await expect(page).toHaveURL(/\/app\/#editor$/);

    await page.getByRole('link', { name: 'Biblioteca' }).click();
    await expect(page.getByRole('button', { name: 'Abrir Brisa Nocturna' })).toBeVisible();
    await page.getByRole('link', { name: /Exportaciones/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Exportaciones' })).toBeVisible();
    await page.getByRole('link', { name: 'Inicio' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Inicio' })).toBeVisible();

    await page.getByRole('link', { name: 'Ajustes' }).click();
    await page.getByText('Avanzado', { exact: true }).click();
    await page.getByLabel('Clave de acceso').fill('sl_pk_prueba');
    await page.getByRole('button', { name: 'Probar clave' }).click();
    await expect(page.getByText('La clave funciona')).toBeVisible();
    await page.getByRole('button', { name: 'Borrar todos mis datos' }).click();
    const dialog = page.getByRole('dialog', { name: '¿Borrar todos tus datos?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.getByRole('link', { name: 'Privacidad' })).toHaveAttribute(
      'href',
      '/privacidad/',
    );

    await page.keyboard.press('Control+k');
    await expect(page.getByRole('dialog', { name: 'Buscar o ir a' })).toBeVisible();
    await page.keyboard.press('Escape');
  });

  test('decodes a local audio file and keeps it in the private file system', async ({ page }) => {
    await openDemoInEditor(page);
    await page.getByRole('tab', { name: 'Audio' }).click();
    await page.getByRole('button', { name: 'Archivo de audio' }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Elegir archivo…' }).click();
    await (
      await chooser
    ).setFiles({ name: 'silencio.wav', mimeType: 'audio/wav', buffer: silentWav() });
    await expect(page.getByText(/silencio\.wav/)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByLabel('Forma de onda del audio')).toBeVisible();
  });

  test('exports a clip through the interface and downloads the MP4', async ({ page }) => {
    test.setTimeout(150_000);
    await openDemoInEditor(page);
    await page.getByRole('button', { name: /Camino solo por la ciudad/ }).click();
    await expect(page.getByText(/Versos 1–1/)).toBeVisible();
    await page.getByRole('combobox', { name: 'Formato' }).click();
    await page.getByRole('option', { name: 'Cuadrado 1080×1080' }).click();

    await page.getByRole('button', { name: 'Exportar', exact: true }).click();
    await expect(page.getByText(/Exportación en cola/)).toBeVisible();
    await page.getByRole('link', { name: /Exportaciones/ }).click();

    const download = page.getByRole('button', { name: 'Descargar' });
    await expect(download).toBeVisible({ timeout: 120_000 });
    const saved = page.waitForEvent('download');
    await download.click();
    expect((await saved).suggestedFilename()).toMatch(/\.mp4$/);

    await page.getByRole('link', { name: 'Biblioteca' }).click();
    await page.getByRole('button', { name: 'Clips' }).click();
    await expect(page.getByRole('button', { name: /Descargar: Marea de luz/ })).toBeVisible();
  });
});
