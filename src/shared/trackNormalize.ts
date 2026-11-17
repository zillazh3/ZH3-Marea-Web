const NOISE_WORDS = new Set([
  'official',
  'oficial',
  'lyric',
  'lyrics',
  'letra',
  'con',
  'video',
  'music',
  'audio',
  'visualizer',
  'visualizador',
  'clip',
  'hd',
  '4k',
  'hq',
]);

const FEAT_BRACKET_RE = /\s*[([](?:feat\.?|ft\.?|featuring)\s+([^)\]]+)[)\]]/gi;
const FEAT_INLINE_RE = /(?:^|\s)(?:feat\.?|ft\.?|featuring)\s+([^([]+?)(?=\s*(?:[([].*|$))/gi;
const BRACKET_SEGMENT_RE = /\s*([[(])([^)\]]+)([)\]])/g;
const LEADING_ARTIST_SEP_RE = /^(.+?)\s+[-–—]\s+(.+)$/;

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function normalizeForCompare(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isNoiseBracket(inner: string): boolean {
  const words = normalizeForCompare(inner).split(' ').filter(Boolean);
  if (words.length === 0) return true;
  return words.every((w) => NOISE_WORDS.has(w));
}

function stripLeadingArtist(title: string, artist: string): string {
  const match = LEADING_ARTIST_SEP_RE.exec(title);
  if (!match) return title;
  const prefix = match[1]?.trim() ?? '';
  const rest = match[2]?.trim() ?? '';
  if (!prefix || !rest) return title;

  const normPrefix = normalizeForCompare(prefix);
  const normArtist = normalizeForCompare(artist);
  if (!normPrefix || !normArtist) return title;

  const primaryArtist = normalizeForCompare(artist.split(/[,&/]|\b(?:feat|ft|x)\b/i)[0] ?? '');
  if (normPrefix === normArtist || (primaryArtist !== '' && normPrefix === primaryArtist)) {
    return rest;
  }
  return title;
}

function collapseFeatureSegments(title: string): string {
  const seen = new Map<string, string>();
  const recordFeature = (rawName: string): void => {
    const cleanedName = collapseWhitespace(rawName);
    const key = normalizeForCompare(cleanedName);
    if (key && !seen.has(key)) {
      seen.set(key, cleanedName);
    }
  };

  const bracketMatches = [...title.matchAll(FEAT_BRACKET_RE)];
  const hasBracketFeat = bracketMatches.length > 0;
  for (const match of bracketMatches) {
    if (match[1]) recordFeature(match[1]);
  }

  let working = title.replace(FEAT_BRACKET_RE, '');
  const inlineMatches = [...working.matchAll(FEAT_INLINE_RE)];
  const featCount = bracketMatches.length + inlineMatches.length;

  if (featCount >= 2 || hasBracketFeat) {
    working = working.replace(FEAT_INLINE_RE, '');
    for (const match of inlineMatches) {
      if (match[1]) recordFeature(match[1]);
    }
  } else {
    return collapseWhitespace(working);
  }

  working = collapseWhitespace(working);
  if (seen.size === 0) return working;

  const features = [...seen.values()].map((name) => `(feat. ${name})`).join(' ');
  const trailingVersion = /^(.+?)(\s*[([][^)\]]+[)\]])$/.exec(working);
  if (trailingVersion?.[1] && trailingVersion[2]) {
    return collapseWhitespace(`${trailingVersion[1]} ${features}${trailingVersion[2]}`);
  }
  return collapseWhitespace(`${working} ${features}`);
}

/** Cleans an artist string by collapsing whitespace and trimming. */
export function cleanArtist(artist: string): string {
  return collapseWhitespace(artist);
}

/**
 * Normalizes a track title for display and matching:
 * - strips a leading "Artist - " prefix when it repeats `artist`
 * - strips pure noise inside brackets/parentheses (Lyric Video, Official Audio, HD, 4K, etc.)
 * - preserves version markers (Remix, Live, Acoustic, Sped Up, Slowed, Instrumental, Remastered, etc.)
 * - collapses duplicated feat./ft. segments into one "(feat. X)"
 */
export function cleanTitle(title: string, artist = ''): string {
  let out = collapseWhitespace(title);
  if (!out) return '';

  if (artist.trim()) {
    out = stripLeadingArtist(out, artist);
  }

  out = out.replace(BRACKET_SEGMENT_RE, (full, _open: string, inner: string) =>
    isNoiseBracket(inner) ? '' : full,
  );

  out = collapseFeatureSegments(out);
  return collapseWhitespace(out);
}

/**
 * Accent-stripped, lowercase, punctuation-free key for grouping and matching.
 * Preserves version markers (Remix, Sped Up, Live, etc.) so variants do not merge with originals.
 */
export function matchKey(artist: string, title: string): string {
  const cleanedArtist = cleanArtist(artist);
  const cleanedTitle = cleanTitle(title, cleanedArtist);
  const artistKey = normalizeForCompare(cleanedArtist);
  const titleKey = normalizeForCompare(cleanedTitle);
  return `${artistKey}|${titleKey}`;
}

export interface TrackGroup<T> {
  readonly key: string;
  readonly primary: T;
  readonly variants: readonly T[];
}

/**
 * Groups items by `matchKey(artist, title)` and picks the best primary variant per group
 * (lowest `rank`, breaking ties by original source order).
 */
export function groupTrackResults<T>(
  items: readonly T[],
  describe: (item: T) => { readonly title: string; readonly artist: string; readonly rank: number },
): TrackGroup<T>[] {
  const groups = new Map<string, { item: T; rank: number; index: number }[]>();
  items.forEach((item, index) => {
    const info = describe(item);
    const key = matchKey(info.artist, info.title);
    const bucket = groups.get(key);
    const entry = { item, rank: info.rank, index };
    if (bucket) bucket.push(entry);
    else groups.set(key, [entry]);
  });

  const result: TrackGroup<T>[] = [];
  for (const [key, bucket] of groups.entries()) {
    bucket.sort((a, b) => a.rank - b.rank || a.index - b.index);
    const first = bucket[0];
    if (!first) continue;
    result.push({
      key,
      primary: first.item,
      variants: bucket.slice(1).map((entry) => entry.item),
    });
  }
  return result;
}
