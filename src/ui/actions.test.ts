import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '@/features/i18n/en';
import { demoLyrics } from '@/features/lyrics/demo';
import type { Lyrics } from '@/features/lyrics/model';
import { newProject, type ClipProject } from '@/features/projects/project';
import { toReferenceProject, type StoredProject } from '@/features/projects/reference';
import type { TrackQuery } from '@/features/providers/types';
import { at } from '@/shared/indexed';
import type * as Files from './files';
import type { ShowToastOpts, ToastKind } from './state/toasts.svelte';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn<(query: TrackQuery) => Promise<Lyrics | null>>(),
  spicyFetch: vi.fn<(query: TrackQuery) => Promise<Lyrics | null>>(),
  fetchTrackIsrc: vi.fn<(trackId: string) => Promise<string | null>>(),
  resolveForClip: vi.fn(),
  spicyAvailable: true,
  load: vi.fn<(id: string) => Promise<StoredProject | null>>(),
  save: vi.fn<(project: StoredProject) => Promise<{ id: string }>>(),
  download: vi.fn<(filename: string, text: string, type: string) => void>(),
  markExported: vi.fn(),
  open: vi.fn<(project: ClipProject, id: string | null) => void>(),
  navigate: vi.fn(),
  show: vi.fn<(message: string, kind?: ToastKind, options?: ShowToastOpts) => void>(),
  refresh: vi.fn(),
  pick: vi.fn(),
  read: vi.fn(),
  items: [{ id: 'saved' }],
}));
vi.mock('@/features/storage/projects', () => ({
  projectStore: { load: mocks.load, save: mocks.save },
}));
vi.mock('@/features/storage/opfs', () => ({ requestPersistence: vi.fn() }));
vi.mock('./services', () => ({
  lyricsChain: { fetch: mocks.fetch },
  spicy: { fetch: mocks.spicyFetch },
  coverProvider: {
    name: 'Deezer',
    enrich: vi.fn().mockResolvedValue(null),
    fetchTrackIsrc: mocks.fetchTrackIsrc,
  },
  coverCache: {},
}));
vi.mock('./state/coverEnricher.svelte', () => ({
  coverEnricher: { resolveForClip: mocks.resolveForClip },
}));
vi.mock('./state/spicyKey.svelte', () => ({
  spicyKey: {
    get available() {
      return mocks.spicyAvailable;
    },
  },
}));
vi.mock('./i18n.svelte', async () => ({ i18n: { m: (await import('@/features/i18n/en')).en } }));
vi.mock('./state/library.svelte', () => ({
  library: { items: mocks.items, refresh: mocks.refresh },
}));
vi.mock('./state/session.svelte', () => ({ session: { open: mocks.open } }));
vi.mock('./state/backup.svelte', () => ({ backup: { markExported: mocks.markExported } }));
vi.mock('./state/toasts.svelte', () => ({ notifications: { show: mocks.show } }));
vi.mock('./router/router.svelte', () => ({ router: { navigate: mocks.navigate } }));
vi.mock('./files', async (original) => ({
  ...(await original<typeof Files>()),
  downloadText: mocks.download,
  pickFile: mocks.pick,
  readText: mocks.read,
}));
import {
  createFromTrack,
  downloadAllSaved,
  downloadSaved,
  openProjectFile,
  openSaved,
} from './actions';

function reference() {
  return toReferenceProject(
    newProject({
      title: 'Song',
      artist: 'Artist',
      lyrics: {
        ...demoLyrics(),
        source: 'apple_music',
        delivery: { provider: 'spicy', trackId: 'track' },
      },
      editor: { first: 2, last: 4 },
    }),
  );
}

describe('reference project actions', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ results: [] }))),
    );
    mocks.load.mockResolvedValue(reference());
    mocks.save.mockResolvedValue({ id: 'saved' });
    mocks.fetch.mockResolvedValue({
      ...demoLyrics(),
      source: 'apple_music',
      delivery: { provider: 'spicy', trackId: 'track' },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('hydrates saved references only at the UI boundary', async () => {
    await openSaved('saved');
    expect(mocks.fetch).toHaveBeenCalledWith(
      expect.objectContaining({ spotifyId: 'track', title: 'Song', artist: 'Artist' }),
    );
    const [opened, id] = at(mocks.open.mock.calls, 0);
    expect(opened.lyrics.lines.length).toBeGreaterThan(0);
    expect(opened.reference).toEqual({ provider: 'spicy', trackId: 'track' });
    expect(id).toBe('saved');
    expect(mocks.navigate).toHaveBeenCalledWith('editor');
  });

  it('keeps a failed reference saved and offers an actionable retry', async () => {
    mocks.fetch.mockRejectedValueOnce(new Error('offline'));
    await openSaved('saved');
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.show).toHaveBeenCalledWith(
      en.toast.referenceUnavailable,
      'error',
      expect.objectContaining({ persistent: true }),
    );
    const options = at(mocks.show.mock.calls, 0)[2];
    if (!options?.action) throw new Error('Missing retry action');
    expect(options.action.label).toBe(en.common.retry);
    options.action.onClick();
    await vi.waitFor(() => {
      expect(mocks.open).toHaveBeenCalledTimes(1);
    });
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(mocks.open).toHaveBeenCalledTimes(1);
  });

  it('explains fallback and changed selection when refetched lyrics differ', async () => {
    mocks.fetch.mockResolvedValue({
      ...demoLyrics(),
      lines: demoLyrics().lines.slice(3),
      source: 'lrclib',
    });
    await openSaved('saved');
    expect(mocks.show).toHaveBeenCalledWith(en.toast.referenceFallback);
    expect(mocks.show).toHaveBeenCalledWith(en.toast.referenceSelectionReset);
    expect(mocks.open).toHaveBeenCalledWith(
      expect.objectContaining({
        editor: { first: 0, last: 5 },
        reference: { provider: 'spicy', trackId: 'track' },
      }),
      'saved',
    );
  });

  it('localizes a missing track ID without making a network request', async () => {
    const project = reference();
    project.reference = { provider: 'spicy', trackId: '' };
    mocks.load.mockResolvedValue(project);
    await openSaved('saved');
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.show).toHaveBeenCalledWith(en.errors.project.referenceTrackMissing, 'error');
  });

  it('backs up individual and bulk references without fetching lyrics', async () => {
    await downloadSaved('saved');
    await downloadAllSaved();
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.download).toHaveBeenCalledTimes(2);
    const text = at(mocks.download.mock.calls, 0)[1];
    expect(JSON.parse(text)).toMatchObject({ schema: 'marea.web-reference' });
    expect(JSON.parse(text)).not.toHaveProperty('lyrics');
  });

  it('saves an imported reference before an offline fetch fails', async () => {
    mocks.pick.mockResolvedValue({ size: 1 });
    const { serializeProject } = await import('@/features/projects/file');
    mocks.read.mockResolvedValue(serializeProject(reference()));
    mocks.fetch.mockRejectedValueOnce(new Error('offline'));
    await openProjectFile();
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ kind: 'reference' }));
    expect(at(mocks.save.mock.invocationCallOrder, 0)).toBeLessThan(
      at(mocks.fetch.mock.invocationCallOrder, 0),
    );
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it('prefers Spicy Lyrics via Deezer ISRC before falling back to LRCLIB in createFromTrack', async () => {
    mocks.resolveForClip.mockResolvedValue({
      provider: 'deezer',
      trackId: '3243176841',
      title: 'fantasmas',
      artist: 'HUMBE',
      album: 'ESENCIA',
      durationSec: 287,
      coverSmall: null,
      coverMedium: null,
      coverBig: null,
      coverXl: null,
      confidence: 1,
    });
    mocks.fetchTrackIsrc.mockResolvedValue('MXH912300041');
    mocks.spicyFetch.mockResolvedValue({
      ...demoLyrics(),
      source: 'apple_music',
      credit: 'Apple Music',
      delivery: { provider: 'spicy', trackId: 'MXH912300041' },
    });

    await createFromTrack({
      id: 1,
      trackName: 'fantasmas',
      artistName: 'Humbe',
      albumName: '',
      duration: 287,
      instrumental: false,
      syncedLyrics: '[00:01.00] Linea uno',
      hasWordSync: false,
      lyricsfile: '',
    });

    expect(mocks.fetchTrackIsrc).toHaveBeenCalledWith('3243176841');
    expect(mocks.spicyFetch).toHaveBeenCalledWith(
      expect.objectContaining({ trackId: 'MXH912300041' }),
    );
    const opened = at(mocks.open.mock.calls, 0)[0];
    expect(opened.lyrics.source).toBe('apple_music');
    expect(opened.lyrics.credit).toBe('Apple Music');
  });

  it('falls back cleanly to LRCLIB when Spicy Lyrics returns null', async () => {
    mocks.resolveForClip.mockResolvedValue({
      provider: 'deezer',
      trackId: '123',
      title: 'Marea alta',
      artist: 'Nadia Coral',
      album: '',
      durationSec: 200,
      coverSmall: null,
      coverMedium: null,
      coverBig: null,
      coverXl: null,
      confidence: 1,
    });
    mocks.fetchTrackIsrc.mockResolvedValue('USRC17607839');
    mocks.spicyFetch.mockResolvedValue(null);

    await createFromTrack({
      id: 2,
      trackName: 'Marea alta',
      artistName: 'Nadia Coral',
      albumName: '',
      duration: 200,
      instrumental: false,
      syncedLyrics: '[00:01.00] Linea uno\n[00:04.00] Linea dos',
      hasWordSync: false,
      lyricsfile: '',
    });

    const opened = at(mocks.open.mock.calls, 0)[0];
    expect(opened.lyrics.source).toBe('lrclib');
    expect(opened.lyrics.credit).toBe('LRCLIB');
  });
});
