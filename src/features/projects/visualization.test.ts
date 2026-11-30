import { describe, expect, it } from 'vitest';
import { safeReferenceEditor } from './reference';
import { restoreVisualization } from './visualization';

describe('project lyric visualization', () => {
  it('defaults old projects to the standard mode and recommends square Chroma', () => {
    expect(restoreVisualization({})).toMatchObject({
      mode: 'standard',
      chromaFormat: 'square',
    });
  });

  it('retains mode settings and validates Chroma colors in reference projects', () => {
    const editor = safeReferenceEditor({
      lyrics_visualization: { mode: 'chroma', chroma_format: 'wide', oleaje_preset: 'bogus' },
      chroma_colors: { background: [22, 72, 216], lyrics: [255, 255, 256], invert: false },
    });
    expect(restoreVisualization(editor)).toMatchObject({
      mode: 'chroma',
      chromaFormat: 'wide',
      chromaColors: { background: [22, 72, 216], invert: false },
    });
    expect(restoreVisualization(editor).chromaColors).not.toHaveProperty('lyrics');
  });

  it('keeps saved Oleaje assignments while restoring the old visualization as Standard', () => {
    const editor = safeReferenceEditor({
      lyrics_visualization: { mode: 'oleaje', oleaje_preset: 'heartbeat' },
    });
    expect(restoreVisualization(editor).mode).toBe('standard');
    expect(editor.oleaje).toMatchObject({ defaultPreset: 'heartbeat' });
  });
});
