import type { Layer, ProjectDocument } from "./document";
import { MAX_EFFECTS, MAX_LAYERS, MAX_TEXT_LENGTH } from "./limits";

// Pure document operations. Each returns a new document (or the same one if the op is a no-op or
// would exceed a limit). IDs are passed in so these stay deterministic and testable.

type Transform = Layer["transform"];

const baseTransform = (x: number, y: number): Transform => ({
  x,
  y,
  rotation: 0,
  scaleX: 1,
  scaleY: 1,
  opacity: 1,
});

export function addStamp(
  doc: ProjectDocument,
  p: { id: string; assetId: string; x: number; y: number },
): ProjectDocument {
  if (doc.layers.length >= MAX_LAYERS) return doc;
  const layer: Layer = { type: "stamp", id: p.id, assetId: p.assetId, transform: baseTransform(p.x, p.y) };
  return { ...doc, layers: [...doc.layers, layer] };
}

export function addText(
  doc: ProjectDocument,
  p: { id: string; text: string; x: number; y: number },
): ProjectDocument {
  if (doc.layers.length >= MAX_LAYERS) return doc;
  const layer: Layer = {
    type: "text",
    id: p.id,
    text: p.text.slice(0, MAX_TEXT_LENGTH),
    fontSize: 48,
    color: "#ffffff",
    transform: baseTransform(p.x, p.y),
  };
  return { ...doc, layers: [...doc.layers, layer] };
}

export function updateTransform(
  doc: ProjectDocument,
  id: string,
  patch: Partial<Transform>,
): ProjectDocument {
  return {
    ...doc,
    layers: doc.layers.map((l) => (l.id === id ? { ...l, transform: { ...l.transform, ...patch } } : l)),
  };
}

export function updateText(
  doc: ProjectDocument,
  id: string,
  patch: { text?: string; fontSize?: number; color?: string },
): ProjectDocument {
  return {
    ...doc,
    layers: doc.layers.map((l) => {
      if (l.id !== id || l.type !== "text") return l;
      return {
        ...l,
        text: patch.text !== undefined ? patch.text.slice(0, MAX_TEXT_LENGTH) : l.text,
        fontSize:
          patch.fontSize !== undefined ? Math.min(400, Math.max(8, patch.fontSize)) : l.fontSize,
        color: patch.color ?? l.color,
      };
    }),
  };
}

export function removeLayer(doc: ProjectDocument, id: string): ProjectDocument {
  if (!doc.layers.some((l) => l.id === id)) return doc;
  return { ...doc, layers: doc.layers.filter((l) => l.id !== id) };
}

/** "up" moves toward the front (higher index = drawn later). */
export function moveLayer(doc: ProjectDocument, id: string, dir: "up" | "down"): ProjectDocument {
  const i = doc.layers.findIndex((l) => l.id === id);
  const j = dir === "up" ? i + 1 : i - 1;
  if (i < 0 || j < 0 || j >= doc.layers.length) return doc;
  const layers = [...doc.layers];
  const a = layers[i];
  const b = layers[j];
  if (!a || !b) return doc;
  layers[i] = b;
  layers[j] = a;
  return { ...doc, layers };
}

/** One instance per effect type; adding an already-present effect is a no-op. */
export function addEffect(
  doc: ProjectDocument,
  p: { id: string; assetId: string; params: Record<string, unknown> },
): ProjectDocument {
  if (doc.effects.length >= MAX_EFFECTS) return doc;
  if (doc.effects.some((e) => e.assetId === p.assetId)) return doc;
  return { ...doc, effects: [...doc.effects, { id: p.id, assetId: p.assetId, params: p.params }] };
}

export function setEffectParams(
  doc: ProjectDocument,
  assetId: string,
  params: Record<string, unknown>,
): ProjectDocument {
  return {
    ...doc,
    effects: doc.effects.map((e) =>
      e.assetId === assetId ? { ...e, params: { ...e.params, ...params } } : e,
    ),
  };
}

export function removeEffect(doc: ProjectDocument, assetId: string): ProjectDocument {
  if (!doc.effects.some((e) => e.assetId === assetId)) return doc;
  return { ...doc, effects: doc.effects.filter((e) => e.assetId !== assetId) };
}
