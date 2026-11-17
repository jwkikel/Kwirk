import "@/lib/zod-client"; // must come first: see the note in that file
import { z } from "zod";
import { MAX_EFFECTS, MAX_IMAGE_DIMENSION, MAX_LAYERS, MAX_TEXT_LENGTH } from "./limits";

// Shape of PROJECT.document. Shared by the client editor and the API so both validate identically.
// Bump `schemaVersion` and add a migration step whenever this changes incompatibly.

const transform = z.object({
  x: z.number(),
  y: z.number(),
  rotation: z.number().default(0),
  scaleX: z.number().default(1),
  scaleY: z.number().default(1),
  opacity: z.number().min(0).max(1).default(1),
});

const stampLayer = z.object({
  type: z.literal("stamp"),
  id: z.string(),
  assetId: z.string().uuid(),
  transform,
});

const textLayer = z.object({
  type: z.literal("text"),
  id: z.string(),
  text: z.string().max(MAX_TEXT_LENGTH),
  fontSize: z.number().positive(),
  color: z.string(),
  transform,
});

export const layerSchema = z.discriminatedUnion("type", [stampLayer, textLayer]);

/** An effect applied to the base image, referencing an `assets` row of kind "effect". */
export const effectInstanceSchema = z.object({
  id: z.string(),
  assetId: z.string().uuid(),
  params: z.record(z.string(), z.unknown()).default({}),
});

export const projectDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  canvas: z.object({
    width: z.number().int().positive().max(MAX_IMAGE_DIMENSION),
    height: z.number().int().positive().max(MAX_IMAGE_DIMENSION),
  }),
  layers: z.array(layerSchema).max(MAX_LAYERS),
  effects: z.array(effectInstanceSchema).max(MAX_EFFECTS),
});

export type ProjectDocument = z.infer<typeof projectDocumentSchema>;
export type Layer = z.infer<typeof layerSchema>;

export const emptyDocument = (width: number, height: number): ProjectDocument => ({
  schemaVersion: 1,
  canvas: { width, height },
  layers: [],
  effects: [],
});
