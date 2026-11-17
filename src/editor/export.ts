import type Konva from "konva";
import { fitSnapshot } from "./snapshot";

/** Render the stage at the document's full resolution, without selection handles. */
export function renderStageToBlob(stage: Konva.Stage, canvasWidth: number): Promise<Blob> {
  return render(stage, canvasWidth / stage.width());
}

/** Render a small preview whose longest side is `maxSide` pixels. */
export function renderStageThumbnail(stage: Konva.Stage, maxSide = 320): Promise<Blob> {
  return render(stage, maxSide / Math.max(stage.width(), stage.height()));
}

/**
 * Render the picture that gets submitted: full resolution when it fits the upload limit, smaller
 * or re-encoded when it does not. This exact image is what moderators review and what is published.
 */
export function renderSnapshot(stage: Konva.Stage, canvasWidth: number): Promise<Blob> {
  return fitSnapshot((scale, mimeType) => render(stage, (canvasWidth * scale) / stage.width(), mimeType));
}

async function render(stage: Konva.Stage, pixelRatio: number, mimeType = "image/png"): Promise<Blob> {
  const transformers = stage.find("Transformer");
  transformers.forEach((t) => t.visible(false));
  try {
    const blob = await stage.toBlob({ pixelRatio, mimeType, quality: 0.92 });
    if (!(blob instanceof Blob)) throw new Error("Export failed");
    return blob;
  } finally {
    transformers.forEach((t) => t.visible(true));
  }
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
