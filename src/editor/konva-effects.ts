import Konva from "konva";
import type { Filter } from "konva/lib/Node";
import { BUILTIN_EFFECTS, type EffectSpec, effectParamsSchema } from "./builtin-assets";
import { getEffect, registerEffect } from "./effects";

// Browser-only: maps each built-in effect onto a Konva filter. Importing this module registers them.

type Params = Record<string, unknown>;

const num = (p: Params, key: string, fallback: number) =>
  typeof p[key] === "number" ? (p[key] as number) : fallback;

const filters: Record<EffectSpec["slug"], { filter: Filter; attrs?: (p: Params) => Params }> = {
  grayscale: { filter: Konva.Filters.Grayscale },
  sepia: { filter: Konva.Filters.Sepia },
  invert: { filter: Konva.Filters.Invert },
  blur: { filter: Konva.Filters.Blur, attrs: (p) => ({ blurRadius: num(p, "radius", 8) }) },
  brighten: { filter: Konva.Filters.Brighten, attrs: (p) => ({ brightness: num(p, "amount", 0.2) }) },
  contrast: { filter: Konva.Filters.Contrast, attrs: (p) => ({ contrast: num(p, "amount", 25) }) },
  pixelate: { filter: Konva.Filters.Pixelate, attrs: (p) => ({ pixelSize: num(p, "size", 8) }) },
};

for (const spec of BUILTIN_EFFECTS) {
  if (getEffect(spec.id)) continue; // survives hot reloads
  const { filter, attrs } = filters[spec.slug];
  registerEffect({
    id: spec.id,
    label: spec.label,
    paramsSchema: effectParamsSchema(spec),
    apply({ target }, params) {
      const node = target as Konva.Image;
      node.filters([...(node.filters() ?? []), filter]);
      if (attrs) for (const [k, v] of Object.entries(attrs(params))) node.setAttr(k, v);
    },
  });
}
