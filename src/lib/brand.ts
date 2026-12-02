// The product's public name. This is the ONE place to change it: page titles, the home page, email
// subjects and bodies, the guidelines and privacy pages, the download filename and the reserved
// display name all read from here. (Tests read it too, so they never hard-code the name.)
//
// Renaming the product is a one-line edit below, plus the domain and sender address in your
// settings. Do NOT rename the internal identifiers listed in README, "Renaming the product": the
// browser database for guests' drafts, the database lock keys, the Compose project, image and volume
// names. They are invisible to visitors, and changing them after launch loses data.
//
// Pure constants, so this file is safe to import from server code, client code and tests alike.

export const SITE_NAME = "MegaFlair";

/** One short line describing the product, used as the page description. */
export const SITE_TAGLINE = "Decorate images with flair and share them.";

/**
 * A lower-case form with only letters and digits, safe in file names and comparisons
 * ("Some-Name!" becomes "somename").
 */
export const SITE_SLUG = SITE_NAME.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** The browser tab title for a page: "Gallery · <site name>" (used by tests; pages use the layout template). */
export const titleFor = (page: string): string => `${page} · ${SITE_NAME}`;
