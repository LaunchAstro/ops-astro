// SPDX-License-Identifier: AGPL-3.0-only
// Only a newly drawn, square thumbnail ever reaches the staff directory.
export async function thumbnail(file: File): Promise<string> {
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 112;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas unavailable');
    const side = Math.min(image.width, image.height);
    context.fillStyle = 'white';
    context.fillRect(0, 0, 112, 112);
    context.drawImage(
      image,
      (image.width - side) / 2,
      (image.height - side) / 2,
      side,
      side,
      0,
      0,
      112,
      112,
    );
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    image.close();
  }
}
