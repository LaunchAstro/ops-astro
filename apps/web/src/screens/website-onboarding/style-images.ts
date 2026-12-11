// SPDX-License-Identifier: AGPL-3.0-only
//
// Approved picture sources, keyed by the released style ids. Null keeps the named text swatch
// until a separately reviewed asset supplies a source. No external image is loaded by default.

export const WEBSITE_STYLE_IMAGES: Readonly<Record<string, string | null>> = {
  'clean-minimal': null,
  'warm-friendly': null,
  'bold-energetic': null,
  'premium-refined': null,
  'earthy-natural': null,
};
