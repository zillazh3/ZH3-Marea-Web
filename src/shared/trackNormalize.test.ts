import { describe, expect, it } from 'vitest';
import { cleanArtist, cleanTitle, groupTrackResults, matchKey } from './trackNormalize';

describe('cleanTitle and cleanArtist', () => {
  it('strips leading Artist - prefix when it repeats the artist (case- and accent-insensitive)', () => {
    expect(cleanTitle('Humbe - fantasmas', 'Humbe')).toBe('fantasmas');
    expect(cleanTitle('HUMBE - fantasmas', 'Humbe')).toBe('fantasmas');
    expect(cleanArtist('  Humbe   ')).toBe('Humbe');
  });

  it('strips bracketed video/audio noise while keeping the rest of the title', () => {
    expect(cleanTitle('Humbe - Te Lo Prometo (Lyric Video)', 'Humbe')).toBe('Te Lo Prometo');
    expect(cleanTitle('HUMBE - TSQ (Lyric Video)', 'HUMBE')).toBe('TSQ');
    expect(cleanTitle('Faro [Official Music Video] [4K]', 'Nadia')).toBe('Faro');
    expect(cleanTitle('Olas (Video Oficial) (Con Letra)', 'Nadia')).toBe('Olas');
    expect(cleanTitle('Marea (Official Audio) [HD]', 'Nadia')).toBe('Marea');
  });

  it('collapses duplicated feat./ft. segments into one (feat. X)', () => {
    expect(cleanTitle('Muchachitos Feat. Humbe (feat. Humbe)', 'Muchachitos')).toBe(
      'Muchachitos (feat. Humbe)',
    );
    expect(cleanTitle('Muchachitos ft. Humbe (Feat. Humbe)', 'Muchachitos')).toBe(
      'Muchachitos (feat. Humbe)',
    );
  });

  it('preserves version markers such as Remix, Live, Acoustic, Sped Up, Slowed, Instrumental, Remastered', () => {
    expect(cleanTitle('KINTSUGI (Sped Up)', 'Humbe')).toBe('KINTSUGI (Sped Up)');
    expect(cleanTitle('Song (Remix) (Official Audio)', 'Artist')).toBe('Song (Remix)');
    expect(cleanTitle('Song (Live) [Lyric Video]', 'Artist')).toBe('Song (Live)');
    expect(cleanTitle('Song (Acoustic)', 'Artist')).toBe('Song (Acoustic)');
    expect(cleanTitle('Song (Slowed + Reverb)', 'Artist')).toBe('Song (Slowed + Reverb)');
    expect(cleanTitle('Song (Instrumental)', 'Artist')).toBe('Song (Instrumental)');
    expect(cleanTitle('Song (Remastered 2023)', 'Artist')).toBe('Song (Remastered 2023)');
  });

  it('does not strip dash prefixes that are part of a song title', () => {
    expect(cleanTitle('Part 1 - Intro', 'Humbe')).toBe('Part 1 - Intro');
  });
});

describe('matchKey', () => {
  it('yields identical keys regardless of artist casing or accents', () => {
    expect(matchKey('Humbe', 'fantasmas')).toBe(matchKey('HUMBE', 'Humbe - fantasmas'));
    expect(matchKey('Los Ñandúes', 'Año Nuevo')).toBe(matchKey('los nandues', 'ano nuevo'));
  });

  it('unifies the three KINTSUGI rows into one key', () => {
    const k1 = matchKey('Humbe', 'KINTSUGI');
    const k2 = matchKey('HUMBE', 'Humbe - KINTSUGI (Lyric Video)');
    const k3 = matchKey('Humbe', 'KINTSUGI [Official Audio]');
    expect(k1).toBe(k2);
    expect(k2).toBe(k3);
  });

  it('never merges a Sped Up or Remix variant with the original', () => {
    expect(matchKey('Humbe', 'KINTSUGI (Sped Up)')).not.toBe(matchKey('Humbe', 'KINTSUGI'));
    expect(matchKey('Humbe', 'KINTSUGI (Remix)')).not.toBe(matchKey('Humbe', 'KINTSUGI'));
  });
});

describe('groupTrackResults', () => {
  it('groups duplicates by matchKey and keeps the highest-ranked variant first, preserving all others', () => {
    const rows = [
      { id: 1, title: 'Humbe - KINTSUGI (Lyric Video)', artist: 'HUMBE', rank: 2 },
      { id: 2, title: 'KINTSUGI', artist: 'Humbe', rank: 1 },
      { id: 3, title: 'KINTSUGI [Official Audio]', artist: 'Humbe', rank: 0 },
      { id: 4, title: 'KINTSUGI (Sped Up)', artist: 'Humbe', rank: 1 },
    ];
    const groups = groupTrackResults(rows, (r) => r);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.primary.id).toBe(3);
    expect(groups[0]?.variants.map((v) => v.id)).toEqual([2, 1]);
    expect(groups[1]?.primary.id).toBe(4);
    expect(groups[1]?.variants).toEqual([]);
  });
});
