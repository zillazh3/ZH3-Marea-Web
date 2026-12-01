import { expect, test, type Page } from '@playwright/test';

function makeWavBuffer(
  durationSec = 0.6,
  sampleRate = 48000,
  gainAt: (seconds: number) => number = () => 1,
): Buffer {
  const numSamples = Math.round(durationSec * sampleRate);
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numSamples; i += 1) {
    const time = i / sampleRate;
    const sample = Math.round(16000 * gainAt(time) * Math.sin(2 * Math.PI * 440 * time));
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

async function openDemoInEditor(page: Page): Promise<void> {
  await page.goto('/app/');
  await page.getByRole('button', { name: 'Probar con la canción demo' }).click();
  await expect(page).toHaveURL(/\/app\/#editor$/);
  await expect(page.getByRole('main').getByRole('button', { name: 'Reproducir' })).toBeEnabled({
    timeout: 20_000,
  });
}

function visualization(page: Page) {
  return page.getByRole('combobox', { name: 'Visualización de letras' });
}

async function chooseVisualization(page: Page, name: 'Estándar' | 'Chroma Kinetic'): Promise<void> {
  await chooseOption(page, 'Visualización de letras', name);
}

async function chooseOption(page: Page, label: string, name: string | RegExp): Promise<void> {
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page
    .getByRole('listbox', { name: label, exact: true })
    .getByRole('option', { name, exact: true })
    .click();
}

const formats = {
  square: 'Cuadrado 1080×1080',
  tiktok: 'TikTok 1080×1920',
  wide: 'Horizontal 1920×1080',
};

test.describe('editor', () => {
  test('selects Chroma with the keyboard and resizes the canvas during playback', async ({
    page,
  }) => {
    await openDemoInEditor(page);
    const mode = visualization(page);
    const format = page.getByRole('combobox', { name: 'Formato', exact: true });
    const canvas = page.locator('.preview canvas');
    const aspect = () =>
      canvas.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return bounds.width / bounds.height;
      });
    const scrub = page.getByRole('slider', { name: 'Posición del clip' });
    const transport = page.getByRole('main');
    await expect(mode).toHaveAttribute('data-value', 'standard');
    await transport.getByRole('button', { name: 'Reproducir' }).click();
    await expect.poll(async () => Number(await scrub.inputValue())).toBeGreaterThan(10);
    const beforeSwitch = Number(await scrub.inputValue());
    await mode.press('ArrowDown');
    const menu = page.getByRole('listbox', { name: 'Visualización de letras' });
    await expect(menu.getByRole('option')).toHaveCount(2);
    await expect(menu.getByRole('option', { name: 'Estándar' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(mode).toHaveAttribute('data-value', 'chroma');
    await expect(format).toHaveAttribute('data-value', 'square');
    await expect.poll(aspect).toBeCloseTo(1, 2);
    await expect(page.locator('.preview')).toHaveAttribute('aria-busy', 'false');
    await expect.poll(async () => Number(await scrub.inputValue())).toBeGreaterThan(beforeSwitch);
    await transport.getByRole('button', { name: 'Pausar' }).click();
    await chooseOption(page, 'Formato', formats.wide);
    await expect.poll(aspect).toBeCloseTo(16 / 9, 2);
    await chooseOption(page, 'Formato', formats.tiktok);
    await expect.poll(aspect).toBeCloseTo(9 / 16, 2);
    await chooseVisualization(page, 'Estándar');
    await expect(canvas).toBeVisible();
    await expect(page.locator('.preview [role="alert"]')).toHaveCount(0);
  });

  test('keeps the local audio running across lyric mode and format changes', async ({ page }) => {
    await page.addInitScript(() => {
      let starts = 0;
      const start = Reflect.get(AudioBufferSourceNode.prototype, 'start');
      AudioBufferSourceNode.prototype.start = function (...args) {
        starts += 1;
        start.apply(this, args);
      };
      Object.defineProperty(window, 'mareaAudioStarts', { get: () => starts });
    });
    await openDemoInEditor(page);
    await page.getByRole('tab', { name: 'Audio' }).click();
    await page.getByRole('button', { name: 'Archivo de audio' }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Elegir archivo…' }).click();
    await (
      await chooser
    ).setFiles({ name: 'test.wav', mimeType: 'audio/wav', buffer: makeWavBuffer(24) });
    await expect(page.getByLabel('Forma de onda del audio')).toBeVisible();
    const transport = page.getByRole('main');
    const scrub = page.getByRole('slider', { name: 'Posición del clip' });
    await transport.getByRole('button', { name: 'Reproducir' }).click();
    await expect.poll(async () => Number(await scrub.inputValue())).toBeGreaterThan(10);
    const beforeSwitch = Number(await scrub.inputValue());
    await chooseVisualization(page, 'Chroma Kinetic');
    await chooseOption(page, 'Formato', formats.wide);
    await expect(page.locator('.preview')).toHaveAttribute('aria-busy', 'false');
    await expect.poll(async () => Number(await scrub.inputValue())).toBeGreaterThan(beforeSwitch);
    const starts = await page.evaluate(
      () => (window as Window & { mareaAudioStarts?: number }).mareaAudioStarts,
    );
    expect(starts).toBe(1);
    await transport.getByRole('button', { name: 'Pausar' }).click();
  });

  test('joins the audio when it finishes decoding after Play was already pressed', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      let starts = 0;
      const start = Reflect.get(AudioBufferSourceNode.prototype, 'start');
      AudioBufferSourceNode.prototype.start = function (...args) {
        starts += 1;
        start.apply(this, args);
      };
      Object.defineProperty(window, 'mareaAudioStarts', { get: () => starts });
      // A slow phone decodes for a while; make that window wide enough to press Play inside it.
      const decode = Reflect.get(BaseAudioContext.prototype, 'decodeAudioData');
      BaseAudioContext.prototype.decodeAudioData = function (...args) {
        return new Promise((resolve) => setTimeout(resolve, 1500)).then(() =>
          decode.apply(this, args),
        );
      };
    });
    await openDemoInEditor(page);
    await page.getByRole('tab', { name: 'Audio' }).click();
    await page.getByRole('button', { name: 'Archivo de audio' }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Elegir archivo…' }).click();
    await (
      await chooser
    ).setFiles({ name: 'test.wav', mimeType: 'audio/wav', buffer: makeWavBuffer(24) });
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Reproducir' }).click();
    const scrub = page.getByRole('slider', { name: 'Posición del clip' });
    const audioStarts = () =>
      page.evaluate(() => (window as Window & { mareaAudioStarts?: number }).mareaAudioStarts);

    await expect.poll(audioStarts, { timeout: 10_000 }).toBeGreaterThan(0);
    // The bar keeps moving after the audio joined (it froze for good before the fix).
    const joined = Number(await scrub.inputValue());
    await expect.poll(async () => Number(await scrub.inputValue())).not.toBe(joined);
    const moved = Number(await scrub.inputValue());
    await expect.poll(async () => Number(await scrub.inputValue())).not.toBe(moved);
    await main.getByRole('button', { name: 'Pausar' }).click();
  });

  test('keeps kinetic previews and controls inside narrow and wide editor layouts', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 680 });
    await openDemoInEditor(page);
    const stage = page.locator('.stage');
    const canvas = page.locator('.preview canvas');
    const scrub = page.getByRole('slider', { name: 'Posición del clip' });

    for (const width of [320, 390, 1440, 1920]) {
      await page.setViewportSize({ width, height: width >= 1440 ? 900 : 680 });
      await chooseVisualization(page, 'Chroma Kinetic');
      for (const [value, expected] of [
        ['square', 1],
        ['wide', 16 / 9],
        ['tiktok', 9 / 16],
      ] as const) {
        await chooseOption(page, 'Formato', formats[value]);
        await expect(page.locator('.preview')).toHaveAttribute('aria-busy', 'false');
        await expect
          .poll(() =>
            canvas.evaluate((el) => {
              const { width, height } = el.getBoundingClientRect();
              return width / height;
            }),
          )
          .toBeCloseTo(expected, 2);
        await expect
          .poll(() =>
            stage.evaluate((el) => {
              const bounds = el.getBoundingClientRect();
              return (
                bounds.left >= -1 &&
                bounds.right <= window.innerWidth + 1 &&
                el.scrollWidth <= el.clientWidth + 1
              );
            }),
          )
          .toBe(true);
        if (width >= 1440) {
          const gap = await page.locator('.editor').evaluate((el) => {
            const panel = el.querySelector('.panel')?.getBoundingClientRect();
            const frame = el.querySelector('.preview')?.getBoundingClientRect();
            return panel && frame ? panel.left - frame.right : Infinity;
          });
          expect(gap).toBeLessThanOrEqual(30);
        }
        if (width === 1920 && value === 'square') {
          const exportGap = await page.locator('.workbench').evaluate((el) => {
            const transport = el.querySelector('.transport')?.getBoundingClientRect();
            const actions = el.querySelector('.export-bar')?.getBoundingClientRect();
            return transport && actions ? actions.top - transport.bottom : Infinity;
          });
          expect(exportGap).toBeGreaterThanOrEqual(0);
          expect(exportGap).toBeLessThanOrEqual(24);
          await page
            .locator('.workbench')
            .screenshot({ path: testInfo.outputPath('editor-1920-square.png') });
        }
        if (
          (width === 320 && value === 'square') ||
          (width === 390 && value === 'tiktok') ||
          (width === 1440 && value === 'wide')
        ) {
          await scrub.fill('300');
          await stage.screenshot({
            path: testInfo.outputPath(`chroma-${String(width)}-${value}.png`),
          });
        }
      }
      await chooseVisualization(page, 'Estándar');
    }
    await expect(page.locator('.preview [role="alert"]')).toHaveCount(0);
  });

  test('shows Atmosphere only in Chroma and uses the themed mood menu', async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await openDemoInEditor(page);
    const tab = page.getByRole('tab', { name: 'Atmósfera' });
    await expect(tab).toHaveCount(0);
    await chooseVisualization(page, 'Chroma Kinetic');
    await tab.click();
    const preview = page.locator('.preview canvas');
    await expect(page.locator('.preview')).toHaveAttribute('aria-busy', 'false');
    const cleanFrame = await preview.screenshot();
    const sky = page.getByRole('switch', { name: 'Activar el cielo semántico' });
    if (!(await sky.isChecked())) await sky.click();
    await expect(sky).toBeChecked();
    const mood = page.getByRole('combobox', { name: 'Ánimo' });
    await mood.click();
    const moods = page.getByRole('listbox', { name: 'Ánimo' });
    await expect(moods.getByRole('option')).toHaveCount(9);
    await moods.screenshot({ path: testInfo.outputPath('atmosphere-moods-dark.png') });
    await moods.getByRole('option', { name: 'Lluvia' }).click();
    await expect(mood).toHaveAttribute('data-value', 'rain');
    await expect.poll(async () => (await preview.screenshot()).equals(cleanFrame)).toBe(false);
    await preview.screenshot({ path: testInfo.outputPath('chroma-rain-sky.png') });
    await page.getByRole('combobox', { name: 'Distorsión de letras' }).click();
    await page.getByRole('option', { name: 'Tramos personalizados' }).click();
    await page.getByRole('button', { name: 'Añadir en el cursor' }).click();
    await expect(page.getByLabel('Inicio (s)')).toBeVisible();
    const vhs = page.getByRole('switch', { name: 'Activar el aspecto VHS' });
    if (!(await vhs.isChecked())) await vhs.click();
    await chooseVisualization(page, 'Estándar');
    await expect(tab).toHaveCount(0);
    await chooseVisualization(page, 'Chroma Kinetic');
    await tab.click();
    await expect(page.getByRole('combobox', { name: 'Ánimo' })).toHaveAttribute(
      'data-value',
      'rain',
    );
    await expect(vhs).toBeChecked();
  });

  test('renders and plays free text in Oleaje and fits its controls on phones', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 680 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/app/#oleaje');
    const preview = page.getByLabel('Vista previa de Oleaje', { exact: true });
    const main = page.getByRole('main');
    const play = main.getByRole('button', { name: 'Reproducir' });
    const pause = main.getByRole('button', { name: 'Pausar' });
    await expect(pause).toBeEnabled({ timeout: 20_000 });
    await pause.click();
    const originalFrame = await preview.screenshot();
    const source = page.getByLabel('Texto de prueba');
    await expect(source).toBeVisible();
    await source.fill('Océano en calma hoy');
    const position = page.getByRole('slider', { name: 'Posición de vista previa' });
    await expect(position).toHaveAttribute('max', '5800');
    await pause.click();
    await position.fill('2300');
    await expect.poll(async () => (await preview.screenshot()).equals(originalFrame)).toBe(false);
    await play.click();
    await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(2300);
    await pause.click();
    const trails = page.getByRole('switch', { name: 'Estelas' });
    const checked = await trails.isChecked();
    await trails.press('Space');
    await expect(trails).toHaveAttribute('aria-checked', String(!checked));
    await expect(page.getByRole('switch', { name: 'Desenfoque' })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.getByRole('combobox', { name: 'Comportamiento' }).click();
    const menu = page.getByRole('listbox', { name: 'Comportamiento' });
    await expect(menu.getByRole('option', { name: 'elastic' })).toBeVisible();
    const bounds = await menu.boundingBox();
    expect(bounds?.x).toBeGreaterThanOrEqual(0);
    expect((bounds?.x ?? 0) + (bounds?.width ?? Infinity)).toBeLessThanOrEqual(320);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const rail = document.querySelector('.rail')?.getBoundingClientRect();
          const main = document.querySelector('main')?.getBoundingClientRect();
          return !!rail && !!main && main.left >= rail.right;
        }),
      )
      .toBe(true);
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    await page.screenshot({ path: testInfo.outputPath('oleaje-studio-dark.png') });
  });

  test('renders VHS with reduced motion while the semantic sky is off', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openDemoInEditor(page);
    await chooseVisualization(page, 'Chroma Kinetic');
    await page.getByRole('tab', { name: 'Atmósfera' }).click();
    const preview = page.locator('.preview canvas');
    const sky = page.getByRole('switch', { name: 'Activar el cielo semántico' });
    await expect(sky).not.toBeChecked();
    await expect(page.locator('.preview')).toHaveAttribute('aria-busy', 'false');
    const scanlines = () =>
      preview.evaluate(async (canvas) => {
        if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Missing preview canvas');
        const sample = new OffscreenCanvas(1, 8).getContext('2d');
        if (!sample) throw new Error('Could not sample the preview canvas');
        const image = await createImageBitmap(canvas);
        sample.drawImage(image, 100, 40, 1, 8, 0, 0, 1, 8);
        image.close();
        const reds = Array.from(sample.getImageData(0, 0, 1, 8).data).filter((_, i) => i % 4 === 0);
        return Math.abs((reds[0] ?? 0) - (reds[1] ?? 0));
      });
    expect(await scanlines()).toBe(0);
    const tape = page.getByRole('switch', { name: 'Activar el aspecto VHS' });
    await tape.click();
    await expect(tape).toBeChecked();
    await expect.poll(scanlines).toBeGreaterThan(10);
    await tape.click();
    await expect.poll(scanlines).toBe(0);
  });

  test('detects glitches from local audio and edits the blue timeline spans', async ({
    page,
  }, testInfo) => {
    await openDemoInEditor(page);
    await chooseVisualization(page, 'Chroma Kinetic');
    const atmosphere = page.getByRole('tab', { name: 'Atmósfera' });
    await atmosphere.click();
    await chooseOption(page, 'Distorsión de letras', /Automática/);
    const timeline = page.getByRole('slider', { name: 'Línea de tiempo de distorsión' });
    await expect(timeline).toBeVisible();
    await expect(page.getByText('Intensidad estimada a partir de la letra')).toBeVisible();
    await expect(timeline).toHaveAttribute('data-editable', 'false');
    await page.getByRole('tab', { name: 'Audio' }).click();
    await page.getByRole('button', { name: 'Archivo de audio' }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Elegir archivo…' }).click();
    await (
      await chooser
    ).setFiles({
      name: 'glitch-intensity.wav',
      mimeType: 'audio/wav',
      buffer: makeWavBuffer(24, 16000, (t) => (t >= 5 && t < 13 ? 1 : 0.02)),
    });
    await expect(page.getByLabel('Forma de onda del audio')).toBeVisible();
    await atmosphere.click();
    await expect(page.getByText('Intensidad del archivo de audio')).toBeVisible();
    const amountSlider = page
      .getByRole('group', { name: 'Distorsión de letras' })
      .getByLabel('Cantidad');
    await amountSlider.fill('80');
    await expect(amountSlider.locator('..').locator('output')).toHaveText('80 %');
    await page.getByRole('button', { name: 'Editar tramos detectados' }).click();
    await expect(timeline).toHaveAttribute('data-editable', 'true');
    const start = page.getByLabel('Inicio (s)');
    const end = page.getByLabel('Fin (s)');
    const oldStart = Number(await start.inputValue());
    const oldEnd = Number(await end.inputValue());
    expect(oldStart).toBeGreaterThan(4.5);
    expect(oldStart).toBeLessThan(6);
    expect(oldEnd).toBeGreaterThan(12);
    expect(oldEnd).toBeLessThan(14);
    await timeline.scrollIntoViewIfNeeded();
    const box = await timeline.boundingBox();
    const duration = Number(await timeline.getAttribute('aria-valuemax'));
    if (!box || duration <= 0) throw new Error('Missing timeline bounds');
    const x = (seconds: number) => box.x + (seconds / duration) * box.width;
    const y = box.y + box.height / 2;
    const middle = (oldStart + oldEnd) / 2;
    await page.mouse.move(x(middle), y);
    await page.mouse.down();
    await page.mouse.move(x(middle + 2), y, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => Number(await start.inputValue())).toBeCloseTo(oldStart + 2, 1);
    const movedEnd = Number(await end.inputValue());
    await page.mouse.move(x(movedEnd), y);
    await page.mouse.down();
    await page.mouse.move(x(movedEnd + 2), y, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => Number(await end.inputValue())).toBeCloseTo(movedEnd + 2, 1);
    await timeline.screenshot({ path: testInfo.outputPath('audio-glitch-timeline.png') });

    await timeline.press('Delete');
    await expect(start).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(timeline).toBeVisible();
    // The shell's margin-left transition from the rail to the dock layout is still running right after the resize.
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(390);
    await page.getByRole('button', { name: 'Añadir en el cursor' }).click();
    await expect(start).toBeVisible();
    const addedMid = (Number(await start.inputValue()) + Number(await end.inputValue())) / 2;
    const mobileBox = await timeline.boundingBox();
    if (!mobileBox) throw new Error('Missing mobile timeline bounds');
    await page.mouse.click(
      mobileBox.x + (addedMid / duration) * mobileBox.width,
      mobileBox.y + mobileBox.height / 2,
      { button: 'right' },
    );
    await expect(start).toHaveCount(0);
  });

  test('opens Oleaje with the song cover and remembers assignments in Standard', async ({
    page,
  }) => {
    await openDemoInEditor(page);
    const cover = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Could not create the cover fixture');
      context.fillStyle = 'rgb(224 47 89)';
      context.fillRect(0, 0, 64, 64);
      return canvas.toDataURL().split(',')[1] ?? '';
    });
    async function coverColor() {
      const frame = await page.locator('.preview canvas').screenshot();
      return page.evaluate(async (base64) => {
        const response = await fetch(`data:image/png;base64,${base64}`);
        const bitmap = await createImageBitmap(await response.blob());
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Could not read the preview frame');
        const x = Math.round(bitmap.width * 0.14);
        const y = Math.round(bitmap.height * 0.1);
        context.drawImage(bitmap, x, y, 1, 1, 0, 0, 1, 1);
        bitmap.close();
        return Array.from(context.getImageData(0, 0, 1, 1).data);
      }, frame.toString('base64'));
    }
    await page.getByRole('tab', { name: 'Fondo' }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Elegir imagen…' }).click();
    await (
      await chooser
    ).setFiles({
      name: 'cover.png',
      mimeType: 'image/png',
      buffer: Buffer.from(cover, 'base64'),
    });
    await expect.poll(coverColor).toEqual([224, 47, 89, 255]);
    const nav = page.getByRole('navigation', { name: 'Principal' });
    await nav.getByRole('link', { name: 'Oleaje' }).click();
    await expect(page).toHaveURL(/#oleaje$/);
    await expect(page.getByLabel('Vista previa de Oleaje')).toBeVisible();
    const pause = page.getByRole('main').getByRole('button', { name: 'Pausar' });
    await expect(pause).toBeEnabled();
    await expect(page.getByRole('combobox', { name: 'Probar con' })).toHaveAttribute(
      'data-value',
      'song',
    );
    await expect(page.getByRole('combobox', { name: 'Línea de la canción' })).toContainText(
      'Camino',
    );
    await expect.poll(coverColor).toEqual([224, 47, 89, 255]);
    await chooseOption(page, 'Probar con', 'Texto libre');
    await expect(pause).toBeEnabled();
    await expect.poll(coverColor).toEqual([224, 47, 89, 255]);
    await chooseOption(page, 'Probar con', 'Línea de la canción');
    await chooseOption(page, 'Línea de la canción', /las luces se derriten/i);
    await expect(pause).toBeEnabled();
    const enabled = page.getByRole('switch', { name: 'Usar Oleaje en el editor y exportación' });
    await enabled.click();
    await expect(enabled).toBeChecked();
    await page.getByRole('button', { name: 'Asignar' }).click();
    await chooseOption(page, 'Línea', /Camino/i);
    await chooseOption(page, 'Efecto de línea', 'Heartbeat');
    await chooseOption(page, 'Camino', 'Sin efecto');
    await expect(page.getByRole('combobox', { name: 'Camino', exact: true })).toBeEnabled();
    await nav.getByRole('link', { name: 'Editor' }).click();
    await expect(visualization(page)).toHaveAttribute('data-value', 'standard');
    await expect(page.locator('.preview')).toHaveAttribute('aria-busy', 'false');
    await nav.getByRole('link', { name: 'Oleaje' }).click();
    await page.getByRole('button', { name: 'Asignar' }).click();
    await expect(page.getByRole('combobox', { name: 'Efecto de línea' })).toHaveAttribute(
      'data-value',
      'heartbeat',
    );
    await expect(page.getByRole('combobox', { name: 'Camino', exact: true })).toHaveAttribute(
      'data-value',
      'none',
    );
  });

  test('renders the demo preview with CanvasKit and hides Cinemático in v1', async ({ page }) => {
    await openDemoInEditor(page);

    const tablist = page.getByRole('tablist', { name: 'Ajustes del clip' });
    await expect(tablist.getByRole('tab')).toHaveCount(5);
    await expect(tablist.getByRole('tab', { name: 'Estilo' })).toBeVisible();
    await expect(tablist.getByRole('tab', { name: 'Fondo' })).toBeVisible();
    await expect(tablist.getByRole('tab', { name: 'Audio' })).toBeVisible();
    await expect(tablist.getByRole('tab', { name: 'Marca de agua' })).toBeVisible();
    await expect(tablist.getByRole('tab', { name: 'Anzuelo' })).toBeVisible();
    await expect(tablist.getByRole('tab', { name: /Cinemático/ })).toHaveCount(0);
    await chooseOption(page, 'Movimiento', 'Onda');
    await expect(page.getByRole('combobox', { name: 'Movimiento' })).toHaveAttribute(
      'data-value',
      'onda',
    );

    const morePresets = page.getByRole('button', { name: 'Más acciones de Corrientes' });
    await morePresets.click();
    const typography = page.getByRole('menuitemcheckbox', { name: 'Tipografía' });
    await expect(typography).toBeChecked();
    await typography.press('Space');
    await expect(typography).not.toBeChecked();
    await expect(page.getByRole('button', { name: 'Aplicar (4/5)' })).toBeEnabled();
    await morePresets.click();

    const shot = await page.locator('.preview canvas').screenshot();
    expect(shot.byteLength).toBeGreaterThan(2000);
  });

  test('selects a verse range, plays/pauses, and scrubs', async ({ page }) => {
    await openDemoInEditor(page);

    await expect(page.getByText(/Versos 1–6/)).toBeVisible();
    await page.getByRole('button', { name: /las luces se derriten/ }).click();
    await page.getByRole('button', { name: /Si te pierdo entre la gente/ }).click({
      modifiers: ['Shift'],
    });
    await expect(page.getByText(/Versos 2–5/)).toBeVisible();

    await page.getByRole('button', { name: '+' }).click();
    await expect(page.getByText(/Versos 2–6/)).toBeVisible();
    await page.getByRole('button', { name: '-' }).click();
    await expect(page.getByText(/Versos 2–5/)).toBeVisible();

    const main = page.getByRole('main');
    const playBtn = main.getByRole('button', { name: 'Reproducir' });
    await playBtn.click();
    await expect(main.getByRole('button', { name: 'Pausar' })).toBeVisible();
    await expect(page.locator('.tc')).not.toHaveText(/^0:00\.0 /, { timeout: 5000 });

    await main.getByRole('button', { name: 'Pausar' }).click();
    await expect(main.getByRole('button', { name: 'Reproducir' })).toBeVisible();

    const scrub = page.getByRole('slider', { name: 'Posición del clip' });
    await scrub.fill('500');
    await scrub.dispatchEvent('change');
    await expect(page.locator('.tc')).not.toHaveText(/^0:00\.0 /);
  });

  test('applies Corrientes presets, tracks modifications, and saves a user preset', async ({
    page,
  }) => {
    await openDemoInEditor(page);

    await expect(page.locator('.preset-card img').first()).toBeVisible({ timeout: 20_000 });

    await page.getByRole('option', { name: 'Pleamar' }).click();
    await page.getByRole('button', { name: 'Aplicar', exact: true }).click();
    await expect(page.getByText('Pleamar · aplicada')).toBeVisible();

    await page.getByRole('switch', { name: 'Bloom' }).click();
    await expect(page.getByText('Pleamar · modificado (color)')).toBeVisible();

    await page.getByRole('button', { name: 'Guardar como…' }).click();
    await page.getByRole('textbox', { name: 'Nombre de la Corriente' }).fill('Mi ola');
    await page.getByRole('button', { name: 'Guardar', exact: true }).click();
    await expect(page.getByText('Corriente «Mi ola» guardada.')).toBeVisible();
    await expect(page.getByRole('option', { name: /Mi ola/ })).toBeVisible();
  });

  test('loads a local audio file, adjusts offset, and switches to Solo letra', async ({ page }) => {
    await openDemoInEditor(page);

    await page.getByRole('tab', { name: 'Audio' }).click();
    await expect(page.getByText(/Vista previa silenciosa/)).toBeVisible();

    await page.getByRole('button', { name: 'Archivo de audio' }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Elegir archivo…' }).click();
    await (
      await chooser
    ).setFiles({
      name: 'prueba.wav',
      mimeType: 'audio/wav',
      buffer: makeWavBuffer(0.6),
    });

    await expect(page.getByText(/prueba\.wav · 0:00\.6/)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByLabel('Forma de onda del audio')).toBeVisible();

    const offset = page.getByRole('slider', { name: 'Desfase' });
    await offset.fill('250');
    await offset.dispatchEvent('input');
    const typed = page.getByRole('spinbutton', { name: 'Desfase (ms)' });
    await expect(typed).toHaveValue('250');

    await typed.fill('-1200');
    await typed.press('Enter');
    await expect(offset).toHaveValue('-1200');
    await typed.fill('99999');
    await typed.blur();
    await expect(typed).toHaveValue('15000');

    await page
      .getByRole('tabpanel', { name: 'Audio' })
      .getByRole('button', { name: 'Solo letra' })
      .click();
    await expect(page.getByText(/Vista previa silenciosa/)).toBeVisible();
  });

  test('selects a verse range by holding 1 s and dragging across verses', async ({ page }) => {
    await openDemoInEditor(page);

    const startRow = page.getByRole('button', { name: /las luces se derriten/ });
    const endRow = page.getByRole('button', { name: /como un eco azul/ });
    const startBox = await startRow.boundingBox();
    const endBox = await endRow.boundingBox();
    if (!startBox || !endBox) throw new Error('Missing verse row bounding boxes');

    const startX = startBox.x + startBox.width / 2;
    const startY = startBox.y + startBox.height / 2;
    const endY = endBox.y + endBox.height / 2;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.waitForTimeout(1150);
    await page.mouse.move(startX, endY, { steps: 8 });
    await page.mouse.up();

    await expect(page.getByText(/Versos 2–4/)).toBeVisible();
  });

  test('works cleanly in phone viewport without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openDemoInEditor(page);

    await expect(page.locator('.preview canvas')).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow).toBe(false);
  });

  test('toggles semantic wordfx in Settings and updates Style tab controls', async ({ page }) => {
    await page.goto('/app/#settings');
    const toggle = page.getByRole('switch', { name: 'Efectos semánticos por palabra' });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');

    await openDemoInEditor(page);
    const fxSlider = page.getByRole('slider', { name: 'Intensidad FX' });
    await expect(fxSlider).toBeVisible();
    await expect(
      page.getByRole('switch', { name: 'Adaptar color de efectos al fondo' }),
    ).toBeVisible();

    const debugSwitch = page.getByRole('switch', { name: 'Depurar efectos por palabra' });
    await debugSwitch.click();
    await expect(debugSwitch).toHaveAttribute('aria-checked', 'true');

    const shot = await page.locator('.preview canvas').screenshot();
    expect(shot.byteLength).toBeGreaterThan(2000);
  });

  test('suggests ranges in Anzuelo, highlights on hover, applies range, and queues variants', async ({
    page,
  }) => {
    await openDemoInEditor(page);

    await page.getByRole('tab', { name: 'Anzuelo' }).click();
    await expect(page.getByText(/Elige una duración/)).toBeVisible();

    await page.getByRole('button', { name: '15 s' }).click();
    await page.getByRole('button', { name: 'Sugerir rangos' }).click();

    const options = page.getByRole('listbox', { name: 'Anzuelo' }).getByRole('option');
    await expect(options.first()).toBeVisible();
    await options.nth(1).hover();
    await expect(page.locator('.vlist button.hover-preview').first()).toBeVisible();
    await options.first().click();
    await expect(page.locator('.range-label')).toHaveText(/Versos 7–9/);

    await page.getByRole('button', { name: 'Encolar variantes…' }).click();
    await expect(
      page.getByRole('region', { name: /Una exportación por cada Corriente/ }),
    ).toBeVisible();
    const variant = page.getByRole('switch', { name: 'Bajamar' });
    await expect(variant).toBeChecked();
    await variant.press('Space');
    await expect(variant).not.toBeChecked();
    await page.getByRole('button', { name: 'Agregar a la cola' }).click();
    await expect(page.getByText(/\d+ exportaciones añadidas a la cola\./)).toBeVisible();
  });
});
