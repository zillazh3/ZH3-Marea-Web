import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioMasterClock } from './clock';
import type { DecodedAudio } from './local';

class FakeSource {
  buffer: unknown = null;
  readonly connect = vi.fn();
  readonly disconnect = vi.fn();
  readonly start = vi.fn();
  readonly stop = vi.fn();
}

class FakeContext {
  static current: FakeContext;
  state: 'running' | 'suspended' = 'suspended';
  currentTime = 0;
  readonly destination = {};
  readonly sources: FakeSource[] = [];
  private readonly pendingResumes: (() => void)[] = [];

  constructor() {
    FakeContext.current = this;
  }

  /** Stays pending until `finishResume()`, like a context the browser is still waking up. */
  resume(): Promise<void> {
    return new Promise((resolve) => {
      this.pendingResumes.push(resolve);
    });
  }

  finishResume(): void {
    this.state = 'running';
    for (const release of this.pendingResumes) release();
  }

  createBuffer(): { duration: number; copyToChannel: () => void } {
    return { duration: 30, copyToChannel: vi.fn() };
  }

  createBufferSource(): FakeSource {
    const source = new FakeSource();
    this.sources.push(source);
    return source;
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

const audio: DecodedAudio = {
  fileName: 'test.wav',
  sampleRate: 48_000,
  left: new Float32Array(8),
  right: new Float32Array(8),
  durationMs: 30_000,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AudioMasterClock', () => {
  it('does not start an orphaned source when play() is superseded while the context resumes', async () => {
    vi.stubGlobal('AudioContext', FakeContext);
    const clock = new AudioMasterClock();
    const first = clock.play(audio, 1000, 4000, 0, 0);
    const second = clock.play(audio, 1000, 4000, 0, 0);
    FakeContext.current.finishResume();
    await Promise.all([first, second]);

    const started = FakeContext.current.sources.filter((s) => s.start.mock.calls.length > 0);
    expect(started).toHaveLength(1);
    expect(started[0]?.stop).not.toHaveBeenCalled();
  });

  it('does not start playback after a pause that arrived while the context resumed', async () => {
    vi.stubGlobal('AudioContext', FakeContext);
    const clock = new AudioMasterClock();
    const pending = clock.play(audio, 1000, 4000, 0, 0);
    clock.pause();
    FakeContext.current.finishResume();
    await pending;

    expect(FakeContext.current.sources.some((s) => s.start.mock.calls.length > 0)).toBe(false);
  });

  it('plays the range from its file position on a running context', async () => {
    vi.stubGlobal('AudioContext', FakeContext);
    const clock = new AudioMasterClock();
    const pending = clock.play(audio, 1000, 4000, 500, 250);
    FakeContext.current.finishResume();
    await pending;

    const source = FakeContext.current.sources[0];
    expect(source?.start).toHaveBeenCalledWith(0, 1.75);
    FakeContext.current.currentTime = 2;
    expect(clock.currentClipOffsetMs()).toBe(2500);
  });
});
