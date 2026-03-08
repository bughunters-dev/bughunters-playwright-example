import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';

/**
 * Fast local pixel comparison — avoids AI API call when images are identical.
 * Returns the number of differing pixels, or -1 if image dimensions differ.
 */
export function fastPixelMatch(baselineBuffer: Buffer, currentBuffer: Buffer): number {
  const imgA = PNG.sync.read(baselineBuffer);
  const imgB = PNG.sync.read(currentBuffer);

  if (imgA.width !== imgB.width || imgA.height !== imgB.height) {
    return -1; // dimension mismatch — let AI handle it
  }

  return pixelmatch(imgA.data, imgB.data, null, imgA.width, imgA.height);
}
