// SPDX-License-Identifier: AGPL-3.0-only
//
// Approved public pictures, keyed by the released style ids. Null keeps the named text swatch
// for the two examples whose people or avatars are not approved for repository binaries.

export const WEBSITE_STYLE_IMAGES: Readonly<Record<string, string | null>> = {
  'clean-minimal': null,
  'warm-friendly': null,
  'bold-energetic': '/website-styles/bold-energetic.jpg',
  'premium-refined': '/website-styles/premium-refined.jpg',
  'earthy-natural': '/website-styles/earthy-natural.jpg',
};
