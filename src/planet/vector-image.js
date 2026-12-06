const vectorImages = new WeakSet();
export const isVectorImage = (image) => vectorImages.has(image);

// Keep the decoded SVG image. Chromium's ImageBitmap conversion changes the
// antialiased text pixels, including colored fringes around translucent halos.
// Uploading this image directly also avoids an extra bitmap allocation/copy.
export async function vectorImage(bytes, valid = () => true) {
  if (!bytes || !valid()) return null;
  const url = URL.createObjectURL(new Blob([bytes], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (!valid()) return null;
    vectorImages.add(image);
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}
