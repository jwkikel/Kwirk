import "@/lib/zod-client"; // must come first: see the note in that file
import { z } from "zod";

// Built-in catalogue used by the guest editor, which makes no server calls. Ids are fixed so
// documents stay valid across sessions. When the `assets` table is seeded, reuse these ids.

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

export interface StampSpec {
  id: string;
  name: string;
  glyph: string;
}

export interface ParamSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
}

export interface EffectSpec {
  id: string;
  slug: "grayscale" | "sepia" | "invert" | "blur" | "brighten" | "contrast" | "pixelate";
  label: string;
  params: ParamSpec[];
}

const stampGlyphs: [string, string][] = [
  ["Star", "⭐"],
  ["Heart", "❤️"],
  ["Fire", "🔥"],
  ["Cool", "😎"],
  ["Party", "🎉"],
  ["Rainbow", "🌈"],
  ["Crown", "👑"],
  ["Boom", "💥"],
  ["Unicorn", "🦄"],
  ["Blossom", "🌸"],
  ["Bolt", "⚡"],
  ["Sparkles", "✨"],
];

export const BUILTIN_STAMPS: StampSpec[] = stampGlyphs.map(([name, glyph], i) => ({
  id: id(0x100 + i),
  name,
  glyph,
}));

export const BUILTIN_EFFECTS: EffectSpec[] = [
  { id: id(0x200), slug: "grayscale", label: "Grayscale", params: [] },
  { id: id(0x201), slug: "sepia", label: "Sepia", params: [] },
  { id: id(0x202), slug: "invert", label: "Invert", params: [] },
  {
    id: id(0x203),
    slug: "blur",
    label: "Blur",
    params: [{ key: "radius", label: "Radius", min: 1, max: 40, step: 1, default: 8 }],
  },
  {
    id: id(0x204),
    slug: "brighten",
    label: "Brightness",
    params: [{ key: "amount", label: "Amount", min: -1, max: 1, step: 0.05, default: 0.2 }],
  },
  {
    id: id(0x205),
    slug: "contrast",
    label: "Contrast",
    params: [{ key: "amount", label: "Amount", min: -100, max: 100, step: 5, default: 25 }],
  },
  {
    id: id(0x206),
    slug: "pixelate",
    label: "Pixelate",
    params: [{ key: "size", label: "Block size", min: 2, max: 40, step: 1, default: 8 }],
  },
];

export const STAMPS_BY_ID = new Map(BUILTIN_STAMPS.map((s) => [s.id, s]));
export const EFFECTS_BY_ID = new Map(BUILTIN_EFFECTS.map((e) => [e.id, e]));

/**
 * What the palette offers, given the server's list of active assets. Admins can retire an asset;
 * it then disappears from the palette but keeps working in projects that already use it, and
 * `inUse` keeps an applied effect visible so it can still be switched off. With no list (offline,
 * error, or an empty catalogue) everything is offered, so the editor never loses its tools.
 */
export function visibleAssets<T extends { id: string }>(
  items: readonly T[],
  activeIds: ReadonlySet<string> | null,
  inUse: ReadonlySet<string> = new Set(),
): T[] {
  if (!activeIds || activeIds.size === 0) return [...items];
  return items.filter((i) => activeIds.has(i.id) || inUse.has(i.id));
}

export function effectParamsSchema(spec: EffectSpec) {
  const shape: Record<string, z.ZodNumber> = {};
  for (const p of spec.params) shape[p.key] = z.number().min(p.min).max(p.max);
  return z.object(shape);
}

export function defaultParams(spec: EffectSpec): Record<string, number> {
  return Object.fromEntries(spec.params.map((p) => [p.key, p.default]));
}
