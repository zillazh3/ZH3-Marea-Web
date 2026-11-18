import { afterEach, describe, expect, it, vi } from 'vitest';
import { demoLyrics } from '@/features/lyrics/demo';
import { newProject } from '@/features/projects/project';
import { player } from './player.svelte';
import { session } from './session.svelte';

afterEach(() => {
  session.close();
});

describe('player artwork state', () => {
  it('replaces metadata and artwork without resetting transport or its handler', () => {
    const onToggle = vi.fn();
    player.load(
      { title: 'First', artist: 'Artist', tone: 0, coverPngB64: 'old' },
      {
        playing: true,
        progress: 0.6,
        onToggle,
      },
    );
    player.updateTrack({
      title: 'Edited',
      artist: 'Artist',
      tone: 1,
      coverPngB64: 'new',
      coverUrl: 'https://example.test/cover.png',
    });
    expect(player.track?.coverPngB64).toBe('new');
    expect(player.track?.coverUrl).toBe('https://example.test/cover.png');
    expect(player.playing).toBe(true);
    expect(player.progress).toBe(0.6);
    player.togglePlaying();
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it('clears artwork and transport when the current session closes', () => {
    session.open(newProject({ title: 'Song', artist: 'Artist', lyrics: demoLyrics() }), 'saved');
    const onToggle = vi.fn();
    player.load(
      { title: 'Song', artist: 'Artist', tone: 0, coverPngB64: 'cover' },
      {
        playing: true,
        progress: 0.5,
        onToggle,
      },
    );
    session.close();
    expect(player.track).toBeNull();
    expect(player.playing).toBe(false);
    expect(player.progress).toBe(0);
    player.togglePlaying();
    expect(onToggle).not.toHaveBeenCalled();
  });
});
