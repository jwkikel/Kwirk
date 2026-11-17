import { describe, expect, it } from "vitest";
import { BUILTIN_EFFECTS, BUILTIN_STAMPS, defaultParams, effectParamsSchema } from "./builtin-assets";
import { emptyDocument, projectDocumentSchema } from "./document";
import { MAX_EFFECTS, MAX_LAYERS, MAX_TEXT_LENGTH } from "./limits";
import {
  addEffect,
  addStamp,
  addText,
  moveLayer,
  removeEffect,
  removeLayer,
  setEffectParams,
  updateText,
  updateTransform,
} from "./ops";

const stamp = BUILTIN_STAMPS[0]!;
const doc0 = () => emptyDocument(800, 600);
const valid = (d: unknown) => expect(projectDocumentSchema.safeParse(d).success).toBe(true);

describe("layer ops", () => {
  it("adds stamps and text that stay schema-valid", () => {
    let d = addStamp(doc0(), { id: "s1", assetId: stamp.id, x: 10, y: 20 });
    d = addText(d, { id: "t1", text: "hello", x: 5, y: 5 });
    expect(d.layers.map((l) => l.id)).toEqual(["s1", "t1"]);
    valid(d);
  });

  it("does not mutate the input document", () => {
    const d = doc0();
    addStamp(d, { id: "s1", assetId: stamp.id, x: 0, y: 0 });
    expect(d.layers).toHaveLength(0);
  });

  it("enforces the layer limit", () => {
    let d = doc0();
    for (let i = 0; i < MAX_LAYERS + 5; i++) {
      d = addStamp(d, { id: `s${i}`, assetId: stamp.id, x: 0, y: 0 });
    }
    expect(d.layers).toHaveLength(MAX_LAYERS);
  });

  it("updates transforms of the right layer only", () => {
    let d = addStamp(doc0(), { id: "a", assetId: stamp.id, x: 0, y: 0 });
    d = addStamp(d, { id: "b", assetId: stamp.id, x: 0, y: 0 });
    d = updateTransform(d, "b", { x: 50, rotation: 90 });
    expect(d.layers[0]!.transform.x).toBe(0);
    expect(d.layers[1]!.transform).toMatchObject({ x: 50, rotation: 90, scaleX: 1 });
  });

  it("clamps and truncates text edits, and ignores non-text layers", () => {
    let d = addText(doc0(), { id: "t", text: "x", x: 0, y: 0 });
    d = addStamp(d, { id: "s", assetId: stamp.id, x: 0, y: 0 });
    d = updateText(d, "t", { text: "y".repeat(MAX_TEXT_LENGTH + 50), fontSize: 9999 });
    const t = d.layers[0]!;
    expect(t.type === "text" && t.text.length).toBe(MAX_TEXT_LENGTH);
    expect(t.type === "text" && t.fontSize).toBe(400);
    expect(updateText(d, "s", { text: "nope" })).toEqual(d);
    valid(d);
  });

  it("removes and reorders layers", () => {
    let d = doc0();
    for (const id of ["a", "b", "c"]) d = addStamp(d, { id, assetId: stamp.id, x: 0, y: 0 });
    d = moveLayer(d, "a", "up");
    expect(d.layers.map((l) => l.id)).toEqual(["b", "a", "c"]);
    d = moveLayer(d, "c", "up"); // already at front
    expect(d.layers.map((l) => l.id)).toEqual(["b", "a", "c"]);
    d = moveLayer(d, "b", "down"); // already at back
    expect(d.layers.map((l) => l.id)).toEqual(["b", "a", "c"]);
    d = removeLayer(d, "a");
    expect(d.layers.map((l) => l.id)).toEqual(["b", "c"]);
    expect(removeLayer(d, "missing")).toBe(d);
  });
});

describe("effect ops", () => {
  const blur = BUILTIN_EFFECTS.find((e) => e.slug === "blur")!;

  it("adds one instance per effect type", () => {
    let d = addEffect(doc0(), { id: "e1", assetId: blur.id, params: defaultParams(blur) });
    d = addEffect(d, { id: "e2", assetId: blur.id, params: {} });
    expect(d.effects).toHaveLength(1);
    valid(d);
  });

  it("merges params and removes effects", () => {
    let d = addEffect(doc0(), { id: "e1", assetId: blur.id, params: { radius: 8 } });
    d = setEffectParams(d, blur.id, { radius: 20 });
    expect(d.effects[0]!.params).toEqual({ radius: 20 });
    d = removeEffect(d, blur.id);
    expect(d.effects).toHaveLength(0);
  });

  it("enforces the effect limit", () => {
    let d = doc0();
    for (let i = 0; i < MAX_EFFECTS + 3; i++) {
      d = addEffect(d, { id: `e${i}`, assetId: `00000000-0000-4000-8000-${i.toString(16).padStart(12, "0")}`, params: {} });
    }
    expect(d.effects).toHaveLength(MAX_EFFECTS);
  });
});

describe("built-in catalogue", () => {
  it("has unique, schema-valid ids", () => {
    const ids = [...BUILTIN_STAMPS, ...BUILTIN_EFFECTS].map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      const d = addStamp(doc0(), { id: "x", assetId: id, x: 0, y: 0 });
      valid(d);
    }
  });

  it("has defaults within each effect's own parameter schema", () => {
    for (const spec of BUILTIN_EFFECTS) {
      expect(effectParamsSchema(spec).safeParse(defaultParams(spec)).success).toBe(true);
    }
  });

  it("rejects out-of-range params", () => {
    const blur = BUILTIN_EFFECTS.find((e) => e.slug === "blur")!;
    expect(effectParamsSchema(blur).safeParse({ radius: 9999 }).success).toBe(false);
    expect(effectParamsSchema(blur).safeParse({}).success).toBe(false);
  });
});

describe("document schema", () => {
  it("rejects oversized canvases and unknown layer types", () => {
    expect(projectDocumentSchema.safeParse(emptyDocument(5000, 100)).success).toBe(false);
    const bad = { ...doc0(), layers: [{ type: "script", id: "x" }] };
    expect(projectDocumentSchema.safeParse(bad).success).toBe(false);
  });
});
