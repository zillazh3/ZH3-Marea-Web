import { cleanArtist, cleanTitle } from '@/shared/trackNormalize';

const FEATURE_BRACKETS = /\s*[([](?:feat\.?|ft\.?|featuring)\s+([^)\]]+)[)\]]/gi;
const FEATURE_INLINE = /\s+(?:feat\.?|ft\.?|featuring)\s+([^()[\]]+)/gi;
const CREDIT_SEPARATOR = /\s*(?:,|;)\s*|\s+(?:&|\/|x|feat\.?|ft\.?|featuring)\s+/i;
const QUALIFIER_SUFFIX = /(?:\(([^()]+)\)|\[([^[\]]+)\]|\s+[-–—]\s+([^-–—]+))$/;
const RECORDING_LABEL =
  /^(?:live(?: (?:at|in|from) .+)?|acoustic|unplugged|sped up|slowed(?: (?:and )?reverb)?|reverb|instrumental|karaoke|cover|demo|acapella|extended(?: mix)?|vip(?: mix)?|radio edit|reprise|(?:.+ )?remix(?: .+)?)$/;
const ALBUM_EDITION_SUFFIX =
  /\s+((?:19\d{2}|20\d{2}) remaster(?:ed)?|remaster(?:ed)?(?: (?:19\d{2}|20\d{2}))?|deluxe edition|explicit version|clean version)$/i;

export function normWords(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function fold(text: string): string {
  return normWords(text.replace(/['’]/g, '')).join(' ');
}

function releaseEdition(label: string): string | null {
  if (/^(?:(?:19|20)\d{2} )?remaster(?:ed)?(?: (?:19|20)\d{2})?$/.test(label)) {
    const year = /\d{4}/.exec(label)?.[0];
    return year ? 'remaster:' + year : 'remaster';
  }
  return /^(?:deluxe|explicit|clean)(?: edition| version)?$/.test(label)
    ? (label.split(' ')[0] ?? null)
    : null;
}

function splitLabels(text: string) {
  let base = text.trim();
  const editions = new Set<string>();
  const recordings = new Set<string>();
  for (let match = QUALIFIER_SUFFIX.exec(base); match; match = QUALIFIER_SUFFIX.exec(base)) {
    const label = fold(match[1] ?? match[2] ?? match[3] ?? '')
      .replace(/^en vivo\b/, 'live')
      .replace(/^acustic[oa]\b/, 'acoustic');
    const edition = releaseEdition(label);
    if (edition) editions.add(edition);
    else {
      const recording = label
        .replace(/ version$/, '')
        .replace(/^slowed and reverb$/, 'slowed reverb');
      if (!RECORDING_LABEL.test(recording)) break;
      recordings.add(recording);
    }
    base = base.slice(0, match.index).trim();
  }
  return { base, editions, recordings };
}

function editionKind(edition: string): string {
  return edition.split(':', 1)[0] ?? edition;
}

export function describeDeezerTrack(track: {
  readonly title: string;
  readonly artist: string;
  readonly album?: string;
  readonly durationSec?: number;
}) {
  const artist = cleanArtist(track.artist);
  const [primaryArtist = '', ...guests] = artist.split(CREDIT_SEPARATOR);
  const collectGuest = (_match: string, credit: string): string => {
    guests.push(...credit.split(CREDIT_SEPARATOR));
    return '';
  };
  const title = splitLabels(
    cleanTitle(track.title, artist).replace(FEATURE_BRACKETS, collectGuest),
  );
  const core = splitLabels(title.base.replace(FEATURE_INLINE, collectGuest));
  const album = splitLabels(track.album ?? '');
  if (album.base) {
    const label = ALBUM_EDITION_SUFFIX.exec(album.base)?.[1];
    const edition = label && releaseEdition(fold(label));
    if (edition) album.editions.add(edition);
  }
  const editions = new Set([...title.editions, ...core.editions]);
  for (const edition of album.editions) {
    if (![...editions].some((item) => editionKind(item) === editionKind(edition))) {
      editions.add(edition);
    }
  }

  const primary = fold(primaryArtist);
  return {
    title: fold(core.base),
    hasOtherQualifier: /[()[\]]|\s[-–—]\s/.test(core.base),
    primary,
    primaryArtist: primaryArtist.trim(),
    credits: new Set([primary, ...guests.map(fold)].filter(Boolean)),
    editions,
    recordings: new Set([...title.recordings, ...core.recordings, ...album.recordings]),
    durationSec: track.durationSec ?? 0,
  };
}

type Track = ReturnType<typeof describeDeezerTrack>;

function isOneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  let index = 0;
  while (index < shorter.length && shorter[index] === longer[index]) index += 1;
  if (shorter.length < longer.length) return shorter.slice(index) === longer.slice(index + 1);
  return (
    shorter.slice(index + 1) === longer.slice(index + 1) ||
    (shorter[index] === longer[index + 1] &&
      shorter[index + 1] === longer[index] &&
      shorter.slice(index + 2) === longer.slice(index + 2))
  );
}

function isMinorTypo(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const differences = a.flatMap((word, index) => {
    const other = b[index] ?? '';
    return word === other ? [] : [{ word, other }];
  });
  const pair = differences[0];
  if (differences.length !== 1 || !pair) return false;
  const { word, other } = pair;
  const minLength = a.length === 1 ? 5 : 4;
  return (
    Math.max(word.length, other.length) >= minLength &&
    Math.min(word.length, other.length) >= minLength - 1 &&
    !/\d/.test(word + other) &&
    isOneEdit(word, other)
  );
}

function titleSimilarity(query: Track, track: Track, canMatchPartial: boolean): number {
  if (query.title === track.title) return 1;
  if (query.hasOtherQualifier || track.hasOtherQualifier) return 0;
  const a = query.title.split(' ');
  const b = track.title.split(' ');
  if (a.length === b.length && [...a].sort().join(' ') === [...b].sort().join(' ')) return 0.94;
  if (isMinorTypo(a, b)) return 0.89;
  if (
    canMatchPartial &&
    a.length >= 2 &&
    a.length < b.length &&
    !/\b(?:part|pt|vol|volume|chapter|\d+)\b/.test(track.title) &&
    (' ' + track.title + ' ').includes(' ' + query.title + ' ')
  ) {
    return 0.86;
  }
  return 0;
}

function artistSimilarity(query: Track, track: Track, closeDuration: boolean): number {
  if (
    query.credits.size === track.credits.size &&
    [...query.credits].every((name) => track.credits.has(name))
  ) {
    return query.primary === track.primary ? 1 : 0.97;
  }
  if (query.credits.size > 1) return 0;
  if (query.primary === track.primary && closeDuration) return 0.9;
  if (track.credits.size === 1 && isMinorTypo(query.primary.split(' '), track.primary.split(' '))) {
    return 0.88;
  }
  return 0;
}

export function rankDeezerTrack(query: Track, track: Track) {
  if (!query.title || !query.primary || !track.title || !track.primary) return null;
  if (
    query.recordings.size !== track.recordings.size ||
    [...query.recordings].some((label) => !track.recordings.has(label))
  )
    return null;
  if (
    [...query.editions].some(
      (edition) =>
        ![...track.editions].some((value) => value === edition || editionKind(value) === edition),
    )
  )
    return null;
  const additionalEditions = [...track.editions].filter(
    (edition) => ![...query.editions].some((value) => editionKind(value) === editionKind(edition)),
  ).length;

  const hasDuration = query.durationSec > 0 && track.durationSec > 0;
  const durationDelta = hasDuration
    ? Math.abs(query.durationSec - track.durationSec)
    : Number.POSITIVE_INFINITY;
  const closeDuration = durationDelta <= 7;
  const title = titleSimilarity(query, track, closeDuration && query.primary === track.primary);
  const artist = artistSimilarity(query, track, closeDuration);
  if (title === 0 || artist === 0) return null;
  const exact = title === 1 && artist >= 0.97 && additionalEditions === 0;
  if (!exact && hasDuration && durationDelta > 15) return null;
  if (title < 0.94 && artist < 0.97) return null;
  let durationPenalty = 0;
  if (hasDuration) {
    if (durationDelta > 15) durationPenalty = 0.08;
    else if (durationDelta > 7) durationPenalty = 0.05;
    else if (durationDelta > 3) durationPenalty = 0.02;
  } else if (query.durationSec > 0) {
    durationPenalty = 0.04;
  }
  const score = title * 0.65 + artist * 0.35 - additionalEditions * 0.06 - durationPenalty;
  return { exact, score, durationDelta };
}
