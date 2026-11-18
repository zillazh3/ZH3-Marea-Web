export type TrackIdentifierKind = 'spotify' | 'isrc' | 'apple_music';

export interface ParsedTrackIdentifier {
  readonly kind: TrackIdentifierKind;
  readonly id: string;
}

export const SPOTIFY_ID_RE = /^[A-Za-z0-9]{22}$/;
const ISRC_RE = /^[A-Za-z]{2}[A-Za-z0-9]{3}\d{7}$/;
const APPLE_ID_RE = /^\d{4,20}$/;
const BARE_APPLE_ID_RE = /^\d{6,20}$/;
const SPOTIFY_URI_RE = /^spotify:track:([A-Za-z0-9]{22})$/i;

/** Validates any track identifier accepted by Spicy Lyrics (`/v1/lyrics/{id}`). */
export function isValidSpicyTrackId(value: string): boolean {
  const id = value.trim();
  return SPOTIFY_ID_RE.test(id) || ISRC_RE.test(id) || APPLE_ID_RE.test(id);
}

/**
 * Parses a pasted Spotify track URL/URI, ISRC, or Apple Music track URL locally with zero API calls.
 * Free-text song queries return `null`.
 */
export function parseTrackIdentifier(raw: string): ParsedTrackIdentifier | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const uriMatch = SPOTIFY_URI_RE.exec(trimmed);
  if (uriMatch?.[1] && SPOTIFY_ID_RE.test(uriMatch[1])) {
    return { kind: 'spotify', id: uriMatch[1] };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const host = url.hostname.toLowerCase();
      if (host === 'open.spotify.com' || host === 'play.spotify.com') {
        const segments = url.pathname.split('/').filter(Boolean);
        const trackIdx = segments.indexOf('track');
        const id = trackIdx >= 0 ? segments[trackIdx + 1] : undefined;
        if (id && SPOTIFY_ID_RE.test(id)) {
          return { kind: 'spotify', id };
        }
      }
      if (host === 'music.apple.com') {
        const paramId = url.searchParams.get('i')?.trim() ?? '';
        if (APPLE_ID_RE.test(paramId)) {
          return { kind: 'apple_music', id: paramId };
        }
        const segments = url.pathname.split('/').filter(Boolean);
        const songIdx = segments.indexOf('song');
        const last = songIdx >= 0 ? segments.at(-1) : undefined;
        if (last && APPLE_ID_RE.test(last)) {
          return { kind: 'apple_music', id: last };
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  const withoutPrefix = trimmed.replace(/^isrc:\s*/i, '');
  const compactIsrc = withoutPrefix.replace(/[\s-]+/g, '');
  if (ISRC_RE.test(compactIsrc) && !/\s{2,}/.test(withoutPrefix)) {
    return { kind: 'isrc', id: compactIsrc.toUpperCase() };
  }

  if (BARE_APPLE_ID_RE.test(trimmed)) {
    return { kind: 'apple_music', id: trimmed };
  }

  return null;
}
