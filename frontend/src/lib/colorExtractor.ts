/**
 * Extract dominant colors from an image file using canvas pixel sampling.
 *
 * The algorithm scales the image down to a small canvas, quantizes each
 * non-transparent pixel into buckets, and returns the most frequent
 * colors as hex strings (excluding near-white and near-black).
 */
export async function extractColors(
    file: File,
    maxColors = 5,
): Promise<string[]> {
    const img = await createImageBitmap(file);

    // Scale down for fast sampling
    const size = 100;
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext('2d');
    if (!ctx) return [];

    ctx.drawImage(img, 0, 0, size, size);

    const imageData = ctx.getImageData(0, 0, size, size);
    const pixels = imageData.data;

    // Count quantized color buckets
    const colorMap = new Map<string, number>();
    for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i];
        const g = pixels[i + 1];
        const b = pixels[i + 2];
        const a = pixels[i + 3];

        // Skip transparent pixels
        if (a < 128) continue;

        // Quantize to reduce color space
        const qr = Math.round(r / 32) * 32;
        const qg = Math.round(g / 32) * 32;
        const qb = Math.round(b / 32) * 32;

        // Skip near-white and near-black
        const brightness = (qr + qg + qb) / 3;
        if (brightness > 240 || brightness < 15) continue;

        const key = `${qr},${qg},${qb}`;
        colorMap.set(key, (colorMap.get(key) || 0) + 1);
    }

    // Sort by frequency, take top N
    const sorted = [...colorMap.entries()].sort((a, b) => b[1] - a[1]);

    return sorted.slice(0, maxColors).map(([key]) => {
        const [r, g, b] = key.split(',').map(Number);
        return (
            '#' +
            [r, g, b]
                .map((c) => Math.min(255, c).toString(16).padStart(2, '0'))
                .join('')
        );
    });
}
