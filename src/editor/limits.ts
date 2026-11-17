// Shared limits. The server enforces the same values on upload (docs/03-api-surface.md).

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_IMAGE_DIMENSION = 4096; // px, longest side after downscale
export const MAX_LAYERS = 200;
export const MAX_EFFECTS = 20;
export const MAX_TEXT_LENGTH = 200;
export const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
