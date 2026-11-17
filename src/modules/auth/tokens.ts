import { createHash, randomBytes } from "node:crypto";

/** 256 bits of randomness as 43 URL-safe characters. */
export const newToken = (): string => randomBytes(32).toString("base64url");

/** Only the hash of a token is ever stored, so a database leak does not leak usable tokens. */
export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** Cheap shape check so garbage cookies never reach the database. */
export const looksLikeToken = (value: string): boolean => TOKEN_SHAPE.test(value);
