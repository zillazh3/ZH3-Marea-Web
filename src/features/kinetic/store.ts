import {
  clampParams,
  DEFAULT_PARAMS,
  type KineticParams,
  type Preset,
} from '@/engine/kinetic/params';
import { BUILTIN_PRESETS, getBuiltin } from '@/engine/kinetic/presets';
import { isRecord, type JsonObject } from '@/shared/json';

const STORAGE_KEY = 'marea.oleaje.v1';
const MAX_PRESETS = 200;
const MAX_BYTES = 256 * 1024;
export interface OleajeStore {
  enabled: boolean;
  presets: Preset[];
  assignments: Record<string, string>;
}
export interface OleajeOverrides {
  lines: Record<string, string>;
  words: Record<string, string>;
  defaultPreset?: string;
}
export function defaultOleajeStore(): OleajeStore {
  return { enabled: false, presets: [], assignments: {} };
}
export function getOleajePreset(store: OleajeStore, id: string): Preset | undefined {
  return getBuiltin(id) ?? store.presets.find((p) => p.id === id);
}
export function allOleajePresets(store: OleajeStore): readonly Preset[] {
  return [...BUILTIN_PRESETS, ...store.presets];
}
function newId(): string {
  return `u-${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`;
}
const PARAM_NAMES: Record<string, string> = {
  imp_strength: 'impStrength',
  morph_hold: 'morphHold',
  settle_s: 'settleS',
  active_gain: 'activeGain',
  release_s: 'releaseS',
  floor_em: 'floorEm',
  beat_offset_s: 'beatOffsetS',
};
function cleanParams(raw: object): KineticParams {
  const safe = Object.fromEntries(
    Object.entries(raw).filter(
      ([key, value]) =>
        Object.hasOwn(DEFAULT_PARAMS, key) &&
        (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'),
    ),
  );
  return clampParams(safe);
}
function parseStore(raw: unknown): OleajeStore {
  if (
    !isRecord(raw) ||
    (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) ||
    (raw.schema !== undefined && raw.schema !== 'marea.kinetic')
  )
    throw new Error('Invalid kinetic preset file.');
  if (!Array.isArray(raw.presets) || raw.presets.length > MAX_PRESETS)
    throw new Error('Invalid preset list.');
  const presets = raw.presets.map((value): Preset => {
    if (
      !isRecord(value) ||
      !isRecord(value.params) ||
      typeof value.name !== 'string' ||
      !value.name.trim()
    )
      throw new Error('A preset needs a name and parameters.');
    const params = Object.fromEntries(
      Object.entries(value.params).map(([key, val]) => [PARAM_NAMES[key] ?? key, val]),
    );
    return {
      id: typeof value.id === 'string' && value.id ? value.id : newId(),
      name: value.name.trim().slice(0, 80),
      description: typeof value.description === 'string' ? value.description.slice(0, 200) : '',
      params: cleanParams(params),
      builtin: false,
    };
  });
  if (new Set(presets.map((p) => p.id)).size !== presets.length)
    throw new Error('Duplicate preset ids.');
  const store = {
    enabled: raw.enabled === true,
    presets,
    assignments: {} as Record<string, string>,
  };
  if (isRecord(raw.assignments))
    for (const [category, id] of Object.entries(raw.assignments)) {
      if (typeof id === 'string' && (id === 'none' || getOleajePreset(store, id)))
        store.assignments[category] = id;
    }
  return store;
}
export function readOleajeStore(): OleajeStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? parseStore(JSON.parse(raw)) : defaultOleajeStore();
  } catch {
    return defaultOleajeStore();
  }
}
export function writeOleajeStore(store: OleajeStore): void {
  const normalized = parseStore({ ...store, schema: 'marea.kinetic', schemaVersion: 1 });
  if (normalized.presets.some((p) => getBuiltin(p.id)))
    throw new Error('Built-in presets are read-only.');
  const text = JSON.stringify({ ...normalized, schema: 'marea.kinetic', schemaVersion: 1 });
  if (new TextEncoder().encode(text).length > MAX_BYTES)
    throw new Error('Preset store is too large.');
  localStorage.setItem(STORAGE_KEY, text);
}
export function addOleajePreset(
  store: OleajeStore,
  name: string,
  params: KineticParams,
  description = '',
): OleajeStore {
  if (store.presets.length >= MAX_PRESETS) throw new Error('Too many presets.');
  return {
    ...store,
    presets: [
      ...store.presets,
      {
        id: newId(),
        name: name.trim().slice(0, 80) || 'Preset',
        description: description.slice(0, 200),
        params: cleanParams(params),
        builtin: false,
      },
    ],
  };
}
export function updateOleajePreset(
  store: OleajeStore,
  id: string,
  patch: Partial<Pick<Preset, 'name' | 'description' | 'params'>>,
): OleajeStore {
  if (!store.presets.some((p) => p.id === id)) throw new Error('Built-in presets are read-only.');
  return {
    ...store,
    presets: store.presets.map((p) =>
      p.id !== id
        ? p
        : {
            ...p,
            name: !patch.name?.trim() ? p.name : patch.name.trim().slice(0, 80),
            description: (patch.description ?? p.description).slice(0, 200),
            params: cleanParams({ ...(patch.params ?? p.params) }),
          },
    ),
  };
}
export function deleteOleajePreset(store: OleajeStore, id: string): OleajeStore {
  if (!store.presets.some((p) => p.id === id)) throw new Error('Built-in presets are read-only.');
  return {
    ...store,
    presets: store.presets.filter((p) => p.id !== id),
    assignments: Object.fromEntries(
      Object.entries(store.assignments).filter(([, value]) => value !== id),
    ),
  };
}
export function importOleajePresets(store: OleajeStore, text: string): OleajeStore {
  if (new TextEncoder().encode(text).length > MAX_BYTES)
    throw new Error('Preset file is too large.');
  const incoming = parseStore(JSON.parse(text));
  if (store.presets.length + incoming.presets.length > MAX_PRESETS)
    throw new Error('Too many presets.');
  return {
    ...store,
    presets: [...store.presets, ...incoming.presets.map((p) => ({ ...p, id: newId() }))],
  };
}
export function exportOleajePresets(store: OleajeStore, ids?: readonly string[]): string {
  const presets = ids
    ? ids.map((id) => {
        const p = getOleajePreset(store, id);
        if (!p) throw new Error('Unknown preset.');
        return p;
      })
    : store.presets;
  return JSON.stringify(
    {
      schema: 'marea.kinetic',
      schemaVersion: 1,
      presets: presets.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        params: Object.fromEntries(
          Object.entries(p.params).map(([key, value]) => [
            Object.entries(PARAM_NAMES).find(([, camel]) => camel === key)?.[0] ?? key,
            value,
          ]),
        ),
      })),
      assignments: ids ? {} : store.assignments,
    },
    null,
    2,
  );
}
function indexedMap(raw: unknown, word: boolean): Record<string, string> {
  return !isRecord(raw)
    ? {}
    : (Object.fromEntries(
        Object.entries(raw).filter(
          ([key, value]) =>
            (word ? /^\d+:\d+$/ : /^\d+$/).test(key) &&
            typeof value === 'string' &&
            value.length > 0 &&
            value !== 'inherit',
        ),
      ) as Record<string, string>);
}
export function readProjectOleaje(editor: JsonObject): OleajeOverrides {
  if (isRecord(editor.oleaje))
    return {
      lines: indexedMap(editor.oleaje.lines, false),
      words: indexedMap(editor.oleaje.words, true),
      ...(typeof editor.oleaje.defaultPreset === 'string'
        ? { defaultPreset: editor.oleaje.defaultPreset }
        : {}),
    };
  const legacy = editor.lyrics_visualization;
  return {
    lines: {},
    words: {},
    ...(isRecord(legacy) &&
    legacy.mode === 'oleaje' &&
    typeof legacy.oleaje_preset === 'string' &&
    getBuiltin(legacy.oleaje_preset)
      ? { defaultPreset: legacy.oleaje_preset }
      : {}),
  };
}
export function writeProjectOleaje(editor: JsonObject, overrides: OleajeOverrides): JsonObject {
  return {
    ...editor,
    oleaje: {
      lines: indexedMap(overrides.lines, false),
      words: indexedMap(overrides.words, true),
      ...(overrides.defaultPreset ? { defaultPreset: overrides.defaultPreset } : {}),
    },
  };
}
