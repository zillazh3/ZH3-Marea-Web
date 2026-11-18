import { demoLyrics } from '@/features/lyrics/demo';
import { LyricsError } from '@/features/lyrics/errors';
import { lyricsSyncQuality, type Lyrics } from '@/features/lyrics/model';
import { MAX_TTML_CHARS, parseTtml } from '@/features/lyrics/ttml';
import { ProjectError } from '@/features/projects/errors';
import { parseStoredProjectText, serializeProject } from '@/features/projects/file';
import { newProject, type ClipProject } from '@/features/projects/project';
import {
  hydrateReference,
  isReferenceProject,
  isSpicyLyrics,
  type StoredProject,
} from '@/features/projects/reference';
import { pickPreferredLyrics } from '@/features/providers/chain';
import type { CoverMatch, CoverQuery } from '@/features/providers/cover';
import { ProviderError } from '@/features/providers/errors';
import { trackToLyrics, type LrclibTrack } from '@/features/providers/lrclib';
import { spicyResolvedIds } from '@/features/providers/spicy';
import type { ParsedTrackIdentifier } from '@/features/providers/trackId';
import {
  enrichMissingTrackCover,
  fetchCoverBytes,
  fetchTrackMetadata,
  findAppleMusicTrackId,
  type TrackMetadata,
} from '@/features/providers/trackMeta';
import { requestPersistence } from '@/features/storage/opfs';
import { projectStore } from '@/features/storage/projects';
import { cleanArtist, cleanTitle } from '@/shared/trackNormalize';
import { describeError } from './errors';
import { downloadText, pickFile, readText } from './files';
import { backup } from './state/backup.svelte';
import { i18n } from './i18n.svelte';
import { router } from './router/router.svelte';
import { coverProvider, lyricsChain, spicy } from './services';
import { coverEnricher } from './state/coverEnricher.svelte';
import { library } from './state/library.svelte';
import { session } from './state/session.svelte';
import { spicyKey } from './state/spicyKey.svelte';
import { notifications } from './state/toasts.svelte';

/** A project is a few MB with a cover; this refuses a file before it is read into memory. */
const MAX_PROJECT_BYTES = 32 * 1024 * 1024;

const FILE_NAME_FORBIDDEN = /[\\/:*?"<>|]+/g;

/** Runs a user-initiated flow and tells the user, in their language, when it fails. */
async function attempt(work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    console.error(error);
    notifications.show(describeError(i18n.m, error), 'error');
  }
}

async function saveProject(project: StoredProject): Promise<string | null> {
  let id: string | null = null;
  try {
    const firstProject = library.items.length === 0;
    id = (await projectStore.save(project)).id;
    await library.refresh();
    if (firstProject) void requestPersistence(); // asked once, when there is something worth keeping
  } catch (error) {
    console.error(error);
    notifications.show(i18n.m.toast.notSaved, 'error');
  }
  return id;
}

/** Reference hydration belongs to the UI; persistence and backup never need network access. */
async function openStored(project: StoredProject, id: string | null): Promise<void> {
  if (isReferenceProject(project)) {
    if (!project.reference.trackId.trim()) throw new ProjectError('referenceTrackMissing');
    let lyrics: ClipProject['lyrics'] | null;
    try {
      lyrics = await lyricsChain.fetch({
        title: project.title,
        artist: project.artist,
        trackId: project.reference.trackId,
        spotifyId: project.reference.trackId,
        ...(project.track
          ? { durationMs: project.track.durationMs, album: project.track.album }
          : {}),
      });
    } catch {
      lyrics = null;
    }
    if (!lyrics || lyrics.lines.length === 0) {
      notifications.show(i18n.m.toast.referenceUnavailable, 'error', {
        persistent: true,
        action: {
          label: i18n.m.common.retry,
          onClick: () => {
            void (id ? openSaved(id) : attempt(() => openStored(project, id)));
          },
        },
      });
      return;
    }
    if (!isSpicyLyrics(lyrics)) notifications.show(i18n.m.toast.referenceFallback);
    const hydrated = hydrateReference(project, lyrics);
    if (hydrated.selectionReset) notifications.show(i18n.m.toast.referenceSelectionReset);
    session.open(hydrated.project, id);
  } else {
    session.open(project, id);
  }
  router.navigate('editor');
}

/** Puts `project` in the library (when the browser lets us), makes it the open one and goes to the editor. */
async function openProject(project: ClipProject): Promise<void> {
  const id = await saveProject(project);
  session.open(project, id);
  router.navigate('editor');
  notifications.show(i18n.m.toast.opened(project.title || i18n.m.editor.untitled), 'ok');
}

export function openDemo(): Promise<void> {
  return attempt(() =>
    openProject(
      newProject({ title: 'Marea de luz', artist: 'Demo · letra original', lyrics: demoLyrics() }),
    ),
  );
}

export function openTtml(): Promise<void> {
  return attempt(async () => {
    const file = await pickFile('.ttml,.xml,application/ttml+xml');
    if (!file) return;
    if (file.size > MAX_TTML_CHARS) throw new LyricsError('ttmlTooLarge');
    const lyrics = parseTtml(await readText(file));
    if (lyrics.lines.length === 0) throw new ProjectError('noLines');
    await openProject(
      newProject({
        title: file.name.replace(/\.[^.]+$/, ''),
        artist: '',
        lyrics,
        source: file.name,
      }),
    );
  });
}

export function openProjectFile(): Promise<void> {
  return attempt(async () => {
    const file = await pickFile('.json,application/json');
    if (!file) return;
    if (file.size > MAX_PROJECT_BYTES) throw new ProjectError('tooLarge');
    const project = parseStoredProjectText(await readText(file));
    if (isReferenceProject(project)) await openStored(project, await saveProject(project));
    else await openProject(project);
  });
}

/** Opens a project that is already in the library, without saving it again. */
export function openSaved(id: string): Promise<void> {
  return attempt(async () => {
    const project = await projectStore.load(id);
    if (!project) {
      await library.refresh(); // it was removed elsewhere (another tab)
      return;
    }
    await openStored(project, id);
  });
}

async function rasterBytesToPngBase64(bytes: Uint8Array): Promise<string> {
  const bmp = await createImageBitmap(new Blob([bytes.slice().buffer]));
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(bmp, 0, 0);
    const pngBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/png');
    });
    if (!pngBlob) return '';
    const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
    let bin = '';
    for (const byte of pngBytes) bin += String.fromCharCode(byte);
    return btoa(bin);
  } finally {
    bmp.close();
  }
}

function pickEnrichedCoverUrl(enriched: CoverMatch | null): string | null {
  return (
    enriched?.coverXl ?? enriched?.coverBig ?? enriched?.coverMedium ?? enriched?.coverSmall ?? null
  );
}

async function fetchSpicyForTrack(
  query: CoverQuery,
  deezerTrackId: string | undefined,
  album: string,
): Promise<Lyrics | null> {
  if (!spicyKey.available) return null;
  const durationMs = query.durationSec ? query.durationSec * 1000 : undefined;
  const tryId = (trackId: string): Promise<Lyrics | null> =>
    spicy.fetch({
      title: query.title,
      artist: query.artist,
      ...(album ? { album } : {}),
      ...(durationMs ? { durationMs } : {}),
      trackId,
    });

  try {
    const isrc = deezerTrackId ? await coverProvider.fetchTrackIsrc(deezerTrackId) : null;
    if (isrc) {
      const fromIsrc = await tryId(isrc);
      if (fromIsrc) return fromIsrc;
    }
    const appleId = await findAppleMusicTrackId(query);
    if (appleId) return await tryId(appleId);
    return null;
  } catch (error) {
    if (error instanceof ProviderError) {
      if (error.code !== 'spicyKeyMissing') {
        notifications.show(
          error.code === 'wait' ? i18n.m.toast.spicyLimited : i18n.m.toast.spicyUnavailable,
        );
      }
      return null;
    }
    throw error;
  }
}

export function createFromTrack(track: LrclibTrack, prefetchedSpicy?: Lyrics): Promise<void> {
  return attempt(async () => {
    const cleanedTitle = cleanTitle(track.trackName, track.artistName);
    const cleanedArtist = cleanArtist(track.artistName);
    const coverQuery: CoverQuery = {
      title: cleanedTitle,
      artist: cleanedArtist,
      ...(track.duration > 0 ? { durationSec: Math.round(track.duration) } : {}),
    };
    const enriched = await coverEnricher.resolveForClip(coverQuery);
    const coverUrl = pickEnrichedCoverUrl(enriched);
    const coverBytesPromise = coverUrl
      ? fetchCoverBytes(coverUrl).then((bytes) =>
          bytes ? rasterBytesToPngBase64(bytes).catch(() => '') : '',
        )
      : Promise.resolve('');

    const album = (enriched?.album ?? '') || track.albumName;
    const [spicyLyrics, rawLrc] = await Promise.all([
      prefetchedSpicy !== undefined
        ? Promise.resolve(prefetchedSpicy)
        : fetchSpicyForTrack(coverQuery, enriched?.trackId, album),
      trackToLyrics(track),
    ]);
    const lrclibLyrics: Lyrics | null = rawLrc
      ? { ...rawLrc, source: 'lrclib', credit: 'LRCLIB' }
      : null;
    const lyrics =
      spicyLyrics && lyricsSyncQuality(spicyLyrics) === 'syllable'
        ? spicyLyrics
        : pickPreferredLyrics(spicyLyrics, lrclibLyrics);
    const coverPngB64 = await coverBytesPromise;
    if (!lyrics) {
      notifications.show(i18n.m.search.lyricsNotFound);
      return;
    }
    const resolvedIds = spicyResolvedIds(lyrics);
    let finalCoverUrl = coverUrl;
    let finalCoverPngB64 = coverPngB64;
    if (!finalCoverUrl && (resolvedIds?.spotify || resolvedIds?.appleMusic)) {
      const fallbackMeta = await fetchTrackMetadata({ resolvedIds, lyrics });
      if (fallbackMeta?.coverUrl) {
        finalCoverUrl = fallbackMeta.coverUrl;
        const bytes = await fetchCoverBytes(fallbackMeta.coverUrl);
        if (bytes) finalCoverPngB64 = await rasterBytesToPngBase64(bytes).catch(() => '');
      }
    }
    const spotifyId = resolvedIds?.spotify ?? '';
    const title = cleanedTitle || track.trackName;
    const artist = enriched?.artist ?? cleanedArtist;
    const durationMs =
      track.duration > 0 ? Math.round(track.duration * 1000) : (enriched?.durationSec ?? 0) * 1000;
    await openProject(
      newProject({
        title,
        artist,
        ...(enriched || spotifyId || finalCoverUrl
          ? {
              track: {
                id: spotifyId || (enriched?.trackId ?? ''),
                title,
                artists: artist ? [artist] : [],
                album,
                durationMs,
                coverUrl: finalCoverUrl,
                uri: spotifyId ? `spotify:track:${spotifyId}` : '',
              },
            }
          : {}),
        coverPngB64: finalCoverPngB64,
        lyrics,
      }),
    );
  });
}

export function createFromIdentifier(
  identifier: ParsedTrackIdentifier,
  prefetched?: Lyrics | null,
  prefetchedMeta?: TrackMetadata | null,
): Promise<void> {
  return attempt(async () => {
    const lyrics =
      prefetched ??
      (await lyricsChain.fetch({
        title: '',
        artist: '',
        trackId: identifier.id,
        ...(identifier.kind === 'spotify' ? { spotifyId: identifier.id } : {}),
      }));
    if (!lyrics) {
      notifications.show(i18n.m.search.directNoLyrics);
      return;
    }
    const resolvedIds = spicyResolvedIds(lyrics);
    const baseMeta =
      prefetchedMeta ??
      (await fetchTrackMetadata({
        identifier,
        lyrics,
        ...(resolvedIds ? { resolvedIds } : {}),
      }));
    const meta = await enrichMissingTrackCover(baseMeta, coverProvider);
    const coverPngB64 = meta?.coverUrl
      ? await fetchCoverBytes(meta.coverUrl).then((bytes) =>
          bytes ? rasterBytesToPngBase64(bytes).catch(() => '') : '',
        )
      : '';
    const label = i18n.m.search.directKind[identifier.kind];
    const artist = cleanArtist(meta?.artist ?? '');
    const title = meta?.title
      ? cleanTitle(meta.title, artist)
      : i18n.m.search.directTitle(label, identifier.id);
    const spotifyId = resolvedIds?.spotify ?? (identifier.kind === 'spotify' ? identifier.id : '');
    await openProject(
      newProject({
        title,
        artist,
        ...(spotifyId || meta
          ? {
              track: {
                id: spotifyId || identifier.id,
                title,
                artists: artist ? [artist] : [],
                album: meta?.album ?? '',
                durationMs: meta?.durationMs ?? 0,
                coverUrl: meta?.coverUrl ?? null,
                uri: spotifyId ? `spotify:track:${spotifyId}` : '',
              },
            }
          : {}),
        coverPngB64,
        lyrics,
      }),
    );
  });
}

export function downloadSaved(id: string): Promise<void> {
  return attempt(async () => {
    const project = await projectStore.load(id);
    if (!project) return;
    const name = (project.title || i18n.m.editor.untitled).replace(FILE_NAME_FORBIDDEN, '_');
    downloadText(`${name}.marea.json`, serializeProject(project), 'application/json');
    backup.markExported(id);
  });
}

/** One `.marea.json` download per saved project, for backing up before a wipe. */
export function downloadAllSaved(): Promise<void> {
  return attempt(async () => {
    for (const item of library.items) await downloadSaved(item.id);
  });
}

export function deleteSaved(id: string, title: string): Promise<void> {
  return attempt(async () => {
    await library.remove(id);
    if (session.id === id) session.close();
    notifications.show(i18n.m.library.deleted(title));
  });
}
