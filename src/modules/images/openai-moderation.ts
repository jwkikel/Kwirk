import sharp from "sharp";
import type { AdvisoryScanner } from "./scan";

// Advisory image screening with OpenAI's moderation endpoint (model omni-moderation-latest, which
// accepts images and is free to use with an API key). It only ever *flags*: the result is shown to
// moderators and sorts the submission to the top of the queue; a person still makes every decision.
//
// Privacy: the image is sent to OpenAI. Say so in your privacy policy.

const ENDPOINT = "https://api.openai.com/v1/moderations";
const MODEL = "omni-moderation-latest";
const TIMEOUT_MS = 8000;

interface ModerationResponse {
  results?: Array<{ flagged?: boolean; categories?: Record<string, boolean> }>;
}

export function createOpenAiScanner(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  endpoint: string = ENDPOINT,
): AdvisoryScanner {
  return {
    async flags(data: Buffer): Promise<string[]> {
      // The API doesn't need full resolution; a smaller JPEG is faster and well under its size limit.
      const jpeg = await sharp(data).resize(1024, 1024, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#fff" }).jpeg({ quality: 80 }).toBuffer();
      const res = await fetchImpl(endpoint, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: MODEL,
          input: [{ type: "image_url", image_url: { url: `data:image/jpeg;base64,${jpeg.toString("base64")}` } }],
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`moderation request failed (${res.status})`);
      const body = (await res.json()) as ModerationResponse;
      const result = body.results?.[0];
      if (!result) throw new Error("moderation response had no result");
      // Report the category names (never the image or scores) so moderators know what to look for.
      return Object.entries(result.categories ?? {})
        .filter(([, hit]) => hit)
        .map(([name]) => name)
        .sort();
    },
  };
}
