import { expect, test, type Page } from '@playwright/test';
import type { ExportRunResult } from '@/export/exportClient';

async function openDemoInEditor(page: Page): Promise<void> {
  await page.goto('/app/');
  await page.getByRole('button', { name: 'Probar con la canción demo' }).click();
  await expect(page).toHaveURL(/\/app\/#editor$/);
  await expect(page.getByRole('main').getByRole('button', { name: 'Reproducir' })).toBeEnabled({
    timeout: 20_000,
  });
}

interface DeterminismResults {
  readonly a: ExportRunResult;
  readonly b: ExportRunResult;
  readonly flash: ExportRunResult;
}

test.describe('export', () => {
  test('renders Standard assignments and Chroma Atmosphere through the export worker', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/app/');
    await page.addScriptTag({
      type: 'module',
      content: `
        import { runExportWorker } from '/src/export/exportClient.ts';
        import { defaultParams } from '/src/engine/params.ts';
        import { defaultStyle } from '/src/render/style.ts';
        import { demoLyrics } from '/src/features/lyrics/demo.ts';
        import { buildKineticPlan } from '/src/features/wordfx/kineticPlan.ts';
        import { DEFAULT_ATMOSPHERE } from '/src/render/chroma/atmosphere-options.ts';

        const lyrics = demoLyrics();
        const run = (visualization) => runExportWorker({
          id: visualization.mode,
          visualization,
          lyrics,
          coverBytes: null,
          demoCoverLabel: true,
          params: defaultParams(),
          style: defaultStyle(),
          startMs: 12200,
          endMs: 12500,
          width: 360,
          height: 360,
          fps: 60,
          marker: 'none',
          hasAudio: false,
          audioLeft: null,
          audioRight: null,
          audioSampleRate: 48000,
          opfsName: null,
          hashFrameIndices: [0, 8, 16],
          hashOnly: true,
        }, () => undefined).promise;

        window.__mareaKineticExports = async () => {
          const kinetic = buildKineticPlan(lyrics, null, 'falling-apart', 'demo');
          return [
            await run({ mode: 'standard' }),
            await run({ mode: 'standard', kinetic }),
            await run({ mode: 'chroma' }),
            await run({ mode: 'chroma', atmosphere: { ...DEFAULT_ATMOSPHERE, enabled: true, mood: 'rain', seed: 7 } }),
            await run({ mode: 'chroma', atmosphere: { ...DEFAULT_ATMOSPHERE, vhs: true, seed: 7 } }),
            await run({ mode: 'chroma' }),
          ];
        };
      `,
    });
    await page.waitForFunction(() => '__mareaKineticExports' in window);
    const [standard, oleaje, chroma, atmosphere, tape, repeated] = await page.evaluate(async () => {
      const w = window as unknown as {
        __mareaKineticExports: () => Promise<
          [
            ExportRunResult,
            ExportRunResult,
            ExportRunResult,
            ExportRunResult,
            ExportRunResult,
            ExportRunResult,
          ]
        >;
      };
      return w.__mareaKineticExports();
    });
    for (const result of [standard, oleaje, chroma, atmosphere, tape, repeated]) {
      expect(result.kind).toBe('done');
      expect(Object.keys(result.frameHashes)).toHaveLength(3);
    }
    expect(oleaje.frameHashes).not.toEqual(standard.frameHashes);
    expect(chroma.frameHashes).not.toEqual(oleaje.frameHashes);
    expect(chroma.frameHashes).toEqual(repeated.frameHashes);
    expect(atmosphere.frameHashes).not.toEqual(chroma.frameHashes);
    expect(tape.frameHashes).not.toEqual(chroma.frameHashes);
  });

  test('renders identical pre-encode frame hashes across two runs and flashes frame 0', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/app/');

    await page.addScriptTag({
      type: 'module',
      content: `
        import { runExportWorker } from '/src/export/exportClient.ts';
        import { defaultParams } from '/src/engine/params.ts';
        import { defaultStyle } from '/src/render/style.ts';
        import { demoLyrics } from '/src/features/lyrics/demo.ts';

        const runOne = (marker) =>
          runExportWorker(
            {
              id: 'det-' + marker + '-' + String(Math.random()),
              lyrics: demoLyrics(),
              coverBytes: null,
              demoCoverLabel: true,
              params: defaultParams(),
              style: defaultStyle(),
              startMs: 12000,
              endMs: 12600,
              width: 540,
              height: 960,
              fps: 60,
              marker,
              hasAudio: false,
              audioLeft: null,
              audioRight: null,
              audioSampleRate: 48000,
              opfsName: null,
              hashFrameIndices: [0, 15, 30],
              hashOnly: true,
            },
            () => undefined,
          ).promise;

        window.__mareaDeterminism = async () => {
          const a = await runOne('none');
          const b = await runOne('none');
          const flash = await runOne('flash');
          return { a, b, flash };
        };
      `,
    });

    await page.waitForFunction(() => '__mareaDeterminism' in window, undefined, {
      timeout: 10_000,
    });

    const result = await page.evaluate(async (): Promise<DeterminismResults> => {
      const w = window as unknown as { __mareaDeterminism: () => Promise<DeterminismResults> };
      return w.__mareaDeterminism();
    });

    expect(result.a.kind).toBe('done');
    expect(result.b.kind).toBe('done');
    expect(result.flash.kind).toBe('done');

    expect(result.a.frameHashes[0]).toBeTruthy();
    expect(result.a.frameHashes[0]).toBe(result.b.frameHashes[0]);
    expect(result.a.frameHashes[15]).toBe(result.b.frameHashes[15]);
    expect(result.a.frameHashes[30]).toBe(result.b.frameHashes[30]);
    expect(result.a.frameHashes[0]).not.toBe(result.a.frameHashes[30]);

    expect(result.flash.frameHashes[0]).not.toBe(result.a.frameHashes[0]);
    expect(result.flash.frameHashes[15]).toBe(result.a.frameHashes[15]);
    expect(result.flash.frameHashes[30]).toBe(result.a.frameHashes[30]);
  });

  test('exports a clip from Editor to Exportaciones, downloads an MP4, and lists it in Library', async ({
    page,
  }) => {
    // CI runners encode in software and take about twice as long as a desktop GPU.
    test.setTimeout(process.env.CI ? 300_000 : 120_000);
    await openDemoInEditor(page);

    // Narrow to verse 1 so the real 60 fps encode finishes briskly in headless Chromium.
    await page.getByRole('button', { name: /Camino solo por la ciudad/ }).click();
    await expect(page.getByText(/Versos 1–1/)).toBeVisible();

    await page.getByRole('combobox', { name: 'Formato' }).click();
    await page.getByRole('option', { name: 'Cuadrado 1080×1080' }).click();
    await expect(page.getByText(/1080×1080 a 60 fps/)).toBeVisible();

    await page.getByRole('button', { name: 'Opciones de exportación' }).click();
    const menu = page.getByRole('menu', { name: 'Opciones de exportación' });
    await expect(menu).toBeVisible();
    await menu.getByRole('menuitemradio', { name: /Flash/ }).click();
    await expect(menu).toBeHidden();

    await page.getByRole('button', { name: 'Exportar', exact: true }).click();
    await expect(page.getByText(/Exportación en cola/)).toBeVisible();

    const navLink = page.getByRole('link', { name: /Exportaciones/ });
    await navLink.click();
    await expect(page).toHaveURL(/\/app\/#exports$/);

    const downloadBtn = page.getByRole('button', { name: 'Descargar' });
    await expect(downloadBtn).toBeVisible({ timeout: process.env.CI ? 240_000 : 90_000 });
    await expect(page.getByText(/Listo/)).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await downloadBtn.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.mp4$/);

    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk as Uint8Array));
    }
    const bytes = Buffer.concat(chunks);
    expect(bytes.byteLength).toBeGreaterThan(1024);
    expect(bytes.subarray(4, 8).toString('ascii')).toBe('ftyp');

    // Verify the finished clip also appears under Library -> Clips.
    await page.getByRole('link', { name: 'Biblioteca' }).click();
    await page.getByRole('button', { name: 'Clips' }).click();
    const clip = page.getByRole('button', { name: /Descargar: Marea de luz/ });
    await expect(clip).toBeVisible();

    await page.getByRole('button', { name: 'Proyectos' }).click();
    await page.getByRole('button', { name: 'Eliminar' }).click();
    await page.getByRole('button', { name: '¿Eliminar?' }).click();
    await expect(page.getByRole('button', { name: 'Abrir Marea de luz' })).toHaveCount(0);
    await page.reload();
    await page.getByRole('button', { name: 'Clips' }).click();
    const savedDownload = page.waitForEvent('download');
    await clip.click();
    expect((await savedDownload).suggestedFilename()).toBe(download.suggestedFilename());

    // Verify clearFinished clears completed jobs and shows empty state.
    await page.getByRole('link', { name: /Exportaciones/ }).click();
    await page.getByRole('button', { name: 'Limpiar terminadas' }).click();
    await expect(page.getByText('Todavía no hay exportaciones')).toBeVisible();
  });
});
