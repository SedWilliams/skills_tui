/**
 * The inside of a regular expression class for characters that always take one cell and never join a neighbor:
 * ASCII, Latin letters, punctuation, arrows, and box drawing. Nearly all text in the app is made of these, so the
 * modules here skip Unicode segmentation for it. fast.test.ts checks every character against string-width.
 */
export const NARROW = String.raw`\x20-\x7E\xA1-\xAC\xAE-\u02FF\u2010-\u2027\u2030-\u205E\u2190-\u2319\u2460-\u25FC`;
