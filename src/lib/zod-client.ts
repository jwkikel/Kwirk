import { z } from "zod";

// In the browser, never let Zod probe for `new Function`. It would compile faster validators, but
// our Content-Security-Policy forbids eval, and even a caught attempt is reported as a violation.
// The server keeps the faster path.
//
// Zod decides when each object schema is *constructed*, so this module must be imported before any
// module that builds schemas which the browser loads (document.ts and builtin-assets.ts do).
if (typeof window !== "undefined") z.config({ jitless: true });

export {};
