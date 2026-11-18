import {
  newLine,
  newLyrics,
  type BgVocal,
  type Line,
  type Lyrics,
  type Syllable,
} from '@/features/lyrics/model';
import { spread } from '@/features/lyrics/timing';
import { asArray, asString, isRecord, type JsonObject } from '@/shared/json';
import { pyRound } from '@/shared/pycompat';
import type { CreditPerson, LyricsAttribution } from '@/shared/lyricsAttribution';
import { SpicyLyricsClient, type SpicyClientOptions } from './spicyLyricsClient';
import { isValidSpicyTrackId, SPOTIFY_ID_RE } from './trackId';
import type { LyricsProvider, TrackQuery } from './types';

// Spicy Lyrics (developer API): lyrics with real syllables, from Apple Music or the community, by Spotify id, ISRC, or Apple Music id.
// GET /v1/lyrics/{id} with `Authorization: Bearer sl_pk_...`. `Type`/`type` is Syllable | Line | Static, `source` is
// apple_music | spicy_lyrics | spotify, and times come in seconds. Every response must show its credit.

const STATIC_LINE_MS = 3000;
const SOURCES: Record<string, string> = {
  apple_music: 'Apple Music',
  spicy_lyrics: 'Spicy Lyrics',
  spotify: 'Spotify',
};
/** Names are written by third parties (real data has "makers" of 100+ characters): capped for display. */
const NAME_MAX = 32;
const WRITERS_MAX = 12;

function ms(seconds: unknown): number {
  const usable =
    typeof seconds === 'number' || (typeof seconds === 'string' && seconds.trim() !== '');
  const value = usable ? Number(seconds) : Number.NaN;
  if (!Number.isFinite(value)) throw new TypeError('not a time');
  return pyRound(value * 1000);
}

/** Syllables arrive without spaces; `IsPartOfWord` glues one to the next ("h-heartbreak", "Mum-mum-mum-mah"). */
function syllables(raw: unknown[]): Syllable[] {
  const out: Syllable[] = [];
  for (const item of raw) {
    const s = isRecord(item) ? item : {};
    const text = asString(s.Text).trim();
    const previous = out[out.length - 1];
    if (!text) {
      if (previous) previous.wordEnd = true; // a blank text separates words
      continue;
    }
    const begin = ms(s.StartTime);
    out.push({ text, begin, end: Math.max(ms(s.EndTime), begin), wordEnd: !s.IsPartOfWord });
  }
  const last = out[out.length - 1];
  if (last) last.wordEnd = false;
  return out;
}

function syllableLine(item: JsonObject): Line | null {
  const lead = isRecord(item.Lead) ? item.Lead : {};
  const lines = syllables(asArray(lead.Syllables));
  const first = lines[0];
  const last = lines[lines.length - 1];
  if (!first || !last) return null;
  const bg: BgVocal[] = [];
  for (const g of asArray(item.Background)) {
    if (!isRecord(g)) continue;
    const bs = syllables(asArray(g.Syllables));
    const b0 = bs[0];
    const b1 = bs[bs.length - 1];
    if (!b0 || !b1) continue;
    const start = g.StartTime != null ? ms(g.StartTime) : b0.begin;
    const end = g.EndTime != null ? ms(g.EndTime) : b1.end;
    bg.push({
      start: Math.min(start, b0.begin),
      end: Math.max(end, b1.end),
      syllables: bs,
      role: 'backing',
      agent: '',
    });
  }
  const start = lead.StartTime != null ? Math.min(ms(lead.StartTime), first.begin) : first.begin;
  const end = Math.max(
    last.end,
    lead.EndTime != null ? ms(lead.EndTime) : 0,
    ...bg.map((b) => b.end),
  );
  return newLine({
    start,
    end,
    agent: item.OppositeAligned ? 'v2' : 'v1',
    syllables: lines,
    bg,
  });
}

/** Lyrics timed only per line: `Text` plus `StartTime`/`EndTime`; word times are spread by letters. */
function textLine(item: JsonObject, following: readonly unknown[]): Line | null {
  const text = asString(item.Text).split(/\s+/).filter(Boolean).join(' ');
  if (!text || item.StartTime == null) return null;
  const start = ms(item.StartTime);
  let next: number | null = null;
  for (const f of following) {
    if (isRecord(f) && f.StartTime != null) {
      next = ms(f.StartTime);
      break;
    }
  }
  const end = Math.max(
    item.EndTime != null ? ms(item.EndTime) : next !== null && next > start ? next : start + 5000,
    start + 1,
  );
  return newLine({
    start,
    end,
    agent: item.OppositeAligned ? 'v2' : 'v1',
    syllables: spread(text, start, end),
    approx: true,
  });
}

/** Printable characters only (no control or bidi marks), capped. */
function name(raw: unknown): string {
  const printable = Array.from(typeof raw === 'string' ? raw : '')
    .filter((c) => c === ' ' || /[\p{L}\p{M}\p{N}\p{P}\p{S}]/u.test(c))
    .join('')
    .trim();
  const chars = Array.from(printable);
  return chars.length <= NAME_MAX ? printable : `${chars.slice(0, NAME_MAX - 1).join('')}…`;
}

/** `source` comes from the network: a key like `constructor` must not resolve to an inherited property. */
function sourceLabel(source: string): string | undefined {
  return Object.hasOwn(SOURCES, source) ? SOURCES[source] : undefined;
}

function credit(body: JsonObject): string {
  const source = asString(body.source);
  if (source === 'spicy_lyrics') {
    const attribution = isRecord(body.UploadAttribution) ? body.UploadAttribution : {};
    const who = (key: string): string => {
      const entry = attribution[key];
      return name(isRecord(entry) ? entry.username : undefined);
    };
    const uploader = who('Uploader');
    const maker = who('Maker');
    const parts = [
      uploader ? `uploaded by ${uploader}` : '',
      maker ? `made by ${maker}` : '',
    ].filter(Boolean);
    return `Spicy Lyrics${parts.length > 0 ? ` · ${parts.join(', ')}` : ''}`;
  }
  return sourceLabel(source) ?? 'Spicy Lyrics';
}

function attribution(body: JsonObject): LyricsAttribution {
  const out: { provider: string; source?: string; uploader?: CreditPerson; maker?: CreditPerson } =
    { provider: 'Spicy Lyrics' };
  const source = sourceLabel(asString(body.source));
  if (source) out.source = source;
  if (body.source !== 'spicy_lyrics' || !isRecord(body.UploadAttribution)) return out;
  for (const [field, target] of [
    ['Uploader', 'uploader'],
    ['Maker', 'maker'],
  ] as const) {
    const entry = body.UploadAttribution[field];
    if (!isRecord(entry)) continue;
    const displayName = name(entry.username);
    if (!displayName) continue;
    const person: { name: string; url?: string } = { name: displayName };
    try {
      const url = new URL(asString(entry.url));
      if (url.protocol === 'https:' && !url.username && !url.password) person.url = url.href;
    } catch {
      // A name remains a valid credit when its optional profile URL is malformed.
    }
    out[target] = person;
  }
  return out;
}

function writers(body: JsonObject): string[] {
  const raw = body.SongWriters;
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, WRITERS_MAX)
    .map((entry) => name(isRecord(entry) ? (entry.name ?? entry.username) : entry))
    .filter(Boolean);
}

function extractBody(raw: unknown): JsonObject | null {
  if (!isRecord(raw)) return null;
  if ('Body' in raw) return isRecord(raw.Body) ? raw.Body : null;
  const rawType = raw.Type ?? raw.type;
  if (typeof rawType !== 'string') return null;
  return {
    Type: rawType,
    source: raw.source,
    Content: raw.Content ?? raw.content ?? raw.lines,
    UploadAttribution: raw.UploadAttribution ?? raw.uploadAttribution,
    SongWriters: raw.SongWriters ?? raw.songWriters ?? raw.writers,
  };
}

export interface SpicyTrackIds {
  readonly spotify?: string;
  readonly appleMusic?: string;
  readonly isrc?: string;
}

const resolvedIdsMap = new WeakMap<Lyrics, SpicyTrackIds>();

export function spicyResolvedIds(lyrics: Lyrics): SpicyTrackIds | undefined {
  return resolvedIdsMap.get(lyrics);
}

function extractResolvedIds(raw: unknown, fallback: string): SpicyTrackIds {
  const out: { spotify?: string; appleMusic?: string; isrc?: string } = {};
  const spotify = resolvedSpotifyId(raw, SPOTIFY_ID_RE.test(fallback) ? fallback : '');
  if (SPOTIFY_ID_RE.test(spotify)) out.spotify = spotify;
  const idsObj =
    isRecord(raw) && isRecord(raw.ids)
      ? raw.ids
      : isRecord(raw) && isRecord(raw.Body) && isRecord(raw.Body.ids)
        ? raw.Body.ids
        : null;
  if (idsObj) {
    const am = asString(
      idsObj.appleMusic ?? idsObj.apple_music ?? idsObj.AppleMusic ?? idsObj.apple ?? idsObj.itunes,
    ).trim();
    if (/^\d{4,20}$/.test(am)) out.appleMusic = am;
    const isrc = asString(idsObj.isrc ?? idsObj.ISRC)
      .trim()
      .toUpperCase();
    if (/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc)) out.isrc = isrc;
  }
  return out;
}

function resolvedSpotifyId(raw: unknown, fallback: string): string {
  if (!isRecord(raw)) return fallback;
  const direct = asString(raw.id).trim();
  if (SPOTIFY_ID_RE.test(direct)) return direct;
  const ids = isRecord(raw.ids) ? raw.ids : null;
  const fromIds = ids ? asString(ids.spotify).trim() : '';
  if (SPOTIFY_ID_RE.test(fromIds)) return fromIds;
  return fallback;
}

function staticText(item: JsonObject): string {
  const direct = asString(item.Text ?? item.text)
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
  if (direct) return direct;
  if (isRecord(item.Lead)) {
    return asArray(item.Lead.Syllables)
      .filter(isRecord)
      .map((s) => asString(s.Text ?? s.text).trim())
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

/** Untimed static lyrics fallback, used when no synced lyrics exist for the track. */
export function spicyStaticToLyrics(raw: unknown): Lyrics | null {
  const body = extractBody(raw);
  if (body?.Type !== 'Static') return null;
  const texts = asArray(body.Content).filter(isRecord).map(staticText).filter(Boolean);
  if (texts.length === 0) return null;
  const lines = texts.map((text, index) => {
    const start = index * STATIC_LINE_MS;
    const end = start + STATIC_LINE_MS;
    return newLine({
      start,
      end,
      syllables: spread(text, start, end),
      approx: true,
    });
  });
  return newLyrics(lines, {
    syncType: 'static',
    source: asString(body.source),
    credit: credit(body),
    attribution: attribution(body),
    writers: writers(body),
  });
}

/** Response of the API as lyrics; null for no usable timing (a `Static` lyric has none, so LRCLIB may do better). */
export function spicyToLyrics(raw: unknown): Lyrics | null {
  const body = extractBody(raw);
  if (!body || (body.Type !== 'Syllable' && body.Type !== 'Line')) return null;
  const items = asArray(body.Content).filter(isRecord);
  const lines: Line[] = [];
  items.forEach((item, n) => {
    try {
      const line =
        body.Type === 'Syllable' || 'Lead' in item
          ? syllableLine(item)
          : textLine(item, items.slice(n + 1));
      if (line) lines.push(line);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      // a malformed line does not sink the whole lyric
    }
  });
  if (lines.length === 0) return null;
  lines.sort((a, b) => a.start - b.start);
  return newLyrics(lines, {
    source: asString(body.source),
    credit: credit(body),
    attribution: attribution(body),
    writers: writers(body),
  });
}

export interface SpicyOptions extends SpicyClientOptions {
  client?: SpicyLyricsClient;
}

export class SpicyLyricsProvider implements LyricsProvider {
  private readonly client: SpicyLyricsClient;

  constructor(options: SpicyOptions = {}) {
    this.client = options.client ?? new SpicyLyricsClient(options);
  }

  async fetch(query: TrackQuery): Promise<Lyrics | null> {
    const trackId = (query.spotifyId ?? query.trackId ?? '').trim();
    if (!isValidSpicyTrackId(trackId)) return null;
    const raw = await this.client.fetch(trackId);
    if (!raw) return null;
    const lyrics = spicyToLyrics(raw) ?? spicyStaticToLyrics(raw);
    if (lyrics) {
      const ids = extractResolvedIds(raw, trackId);
      lyrics.delivery = { provider: 'spicy', trackId: ids.spotify ?? trackId };
      resolvedIdsMap.set(lyrics, ids);
    }
    return lyrics;
  }

  /** Asks for a known track to see whether the key is accepted. Throws `spicyKeyRejected` if it is not. */
  async checkKey(): Promise<void> {
    await this.client.checkKey();
  }
}
