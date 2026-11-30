export const DT = 1 / 120;
export const LINE_ENTER = 0,
  WORD_ENTER = 1,
  WORD_ACTIVE = 2,
  WORD_EXIT = 3,
  LINE_EXIT = 4,
  BEAT = 5,
  MORPH_IDLE = 6;
export type KineticEvent = readonly [tick: number, kind: number, word: number, arg: number];
export const tickOf = (timeS: number, originS: number): number =>
  Math.max(0, Math.ceil((timeS - originS) / DT - 1e-9));
export function compileEvents(
  originS: number,
  words: readonly (readonly [number, number])[],
  lineEndS: number,
  leadS: number,
  bpm = 0,
  beatOffsetS = 0,
  morphIdleS = 0,
): KineticEvent[] {
  const events: KineticEvent[] = [[0, LINE_ENTER, -1, 0]];
  words.forEach(([b, e], w) => {
    const enter = Math.max(originS, b - leadS);
    events.push(
      [tickOf(enter, originS), WORD_ENTER, w, Math.max(0, b - enter)],
      [tickOf(b, originS), WORD_ACTIVE, w, 0],
      [tickOf(Math.max(b, e), originS), WORD_EXIT, w, 0],
    );
    if (morphIdleS > 0.2)
      for (let t = originS + morphIdleS; t < enter - 0.3; t += morphIdleS)
        events.push([tickOf(t, originS), MORPH_IDLE, w, 0]);
  });
  events.push([tickOf(lineEndS, originS), LINE_EXIT, -1, 0]);
  if (bpm > 0) {
    const step = 60 / bpm;
    for (
      let n = Math.ceil((originS - beatOffsetS) / step - 1e-9);
      beatOffsetS + n * step <= lineEndS;
      n++
    )
      events.push([tickOf(beatOffsetS + n * step, originS), BEAT, -1, n % 4 === 0 ? 1 : 0.6]);
  }
  return events.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
}
const MASK = (1n << 64n) - 1n;
export function mix64(z: bigint): bigint {
  z = (z + 0x9e3779b97f4a7c15n) & MASK;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK;
  return z ^ (z >> 31n);
}
export function seed64(...values: (number | bigint)[]): bigint {
  let z = 0x6a09e667f3bcc909n;
  for (const value of values) z = mix64((z & MASK) ^ (BigInt(value) & MASK));
  return z;
}
export const u01 = (z: bigint): number => Number(z >> 11n) / 9007199254740992;
