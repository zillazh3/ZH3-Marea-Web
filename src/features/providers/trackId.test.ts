import { describe, expect, it } from 'vitest';
import { isValidSpicyTrackId, parseTrackIdentifier } from './trackId';

const SPOTIFY_ID = '7KNmIjcmGJIBrhP2s5Vioe';

describe('parseTrackIdentifier', () => {
  it('parses Spotify track URLs locally including localized paths and query params', () => {
    expect(parseTrackIdentifier(`https://open.spotify.com/track/${SPOTIFY_ID}?si=abc123`)).toEqual({
      kind: 'spotify',
      id: SPOTIFY_ID,
    });
    expect(parseTrackIdentifier(`https://open.spotify.com/intl-es/track/${SPOTIFY_ID}/`)).toEqual({
      kind: 'spotify',
      id: SPOTIFY_ID,
    });
    expect(parseTrackIdentifier(`https://open.spotify.com/album/${SPOTIFY_ID}`)).toBeNull();
  });

  it('parses Spotify track URIs locally', () => {
    expect(parseTrackIdentifier(`spotify:track:${SPOTIFY_ID}`)).toEqual({
      kind: 'spotify',
      id: SPOTIFY_ID,
    });
    expect(parseTrackIdentifier(`SPOTIFY:TRACK:${SPOTIFY_ID}`)).toEqual({
      kind: 'spotify',
      id: SPOTIFY_ID,
    });
    expect(parseTrackIdentifier('spotify:album:123')).toBeNull();
  });

  it('parses and normalizes ISRCs with or without hyphens or prefix', () => {
    expect(parseTrackIdentifier('us-rc1-76-07839')).toEqual({
      kind: 'isrc',
      id: 'USRC17607839',
    });
    expect(parseTrackIdentifier('isrc: MXUM71800123')).toEqual({
      kind: 'isrc',
      id: 'MXUM71800123',
    });
  });

  it('parses Apple Music track URLs', () => {
    expect(
      parseTrackIdentifier('https://music.apple.com/mx/album/cancion/123456?i=987654321'),
    ).toEqual({
      kind: 'apple_music',
      id: '987654321',
    });
    expect(parseTrackIdentifier('https://music.apple.com/us/song/test-song/987654321')).toEqual({
      kind: 'apple_music',
      id: '987654321',
    });
    expect(parseTrackIdentifier('1440857781')).toEqual({
      kind: 'apple_music',
      id: '1440857781',
    });
  });

  it('returns null for free-text title/artist queries and short 4-digit years', () => {
    expect(parseTrackIdentifier('Marea alta Nadia Coral')).toBeNull();
    expect(parseTrackIdentifier('1989 Taylor Swift')).toBeNull();
    expect(parseTrackIdentifier('1989')).toBeNull();
    expect(parseTrackIdentifier('')).toBeNull();
  });
});

describe('isValidSpicyTrackId', () => {
  it('accepts Spotify track ids, normalized ISRCs, and Apple Music numeric ids', () => {
    expect(isValidSpicyTrackId(SPOTIFY_ID)).toBe(true);
    expect(isValidSpicyTrackId('USRC17607839')).toBe(true);
    expect(isValidSpicyTrackId('1440857781')).toBe(true);
    expect(isValidSpicyTrackId('short')).toBe(false);
    expect(isValidSpicyTrackId('not an id')).toBe(false);
  });
});
