import type { ZodTypeAny } from "zod";

// Effects sit behind this interface so heavy ones can move from Konva filters to
// PixiJS/WebGL later without changing the rest of the editor (docs/04-tech-stack.md).

export interface EffectContext {
  /** The rendering node for the base image. Typed loosely until the Konva wiring lands. */
  target: unknown;
}

export interface Effect<P = Record<string, unknown>> {
  /** Matches `assets.id` for kind "effect", or a stable slug mapped to it. */
  id: string;
  label: string;
  paramsSchema: ZodTypeAny;
  apply(ctx: EffectContext, params: P): void;
}

const registry = new Map<string, Effect>();

export function registerEffect(effect: Effect): void {
  if (registry.has(effect.id)) throw new Error(`Effect already registered: ${effect.id}`);
  registry.set(effect.id, effect);
}

export function getEffect(id: string): Effect | undefined {
  return registry.get(id);
}

export function listEffects(): Effect[] {
  return [...registry.values()];
}
