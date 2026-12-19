import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { isLargeImage, processImage, DISPLAY_MAX, MAX_INPUT_PIXELS, THUMB_MAX } from './pipeline.js';
import { hasExif } from './exif.js';
import { makeJpegWithGps, makeJpegWithDateTaken, makePng } from '../../tests/fixtures.js';

describe('isLargeImage', () => {
  it('compares the pixel count with the threshold', async () => {
    const input = await makePng({ width: 64, height: 48 });
    expect(await isLargeImage(input, 64 * 48 - 1)).toBe(true);
    expect(await isLargeImage(input, 64 * 48)).toBe(false);
    expect(await isLargeImage(input)).toBe(false);
  });

  it('leaves an unreadable file to the pipeline', async () => {
    expect(await isLargeImage(Buffer.from('no image'))).toBe(false);
  });
});

describe('processImage', () => {
  it('produces two WebP variants', async () => {
    const { display, thumb } = await processImage(await makePng());
    expect((await sharp(display).metadata()).format).toBe('webp');
    expect((await sharp(thumb).metadata()).format).toBe('webp');
  });

  it('strips EXIF (and thus GPS) from both variants', async () => {
    const input = await makeJpegWithGps();
    expect(await hasExif(input)).toBe(true);

    const { display, thumb } = await processImage(input);
    expect(await hasExif(display)).toBe(false);
    expect(await hasExif(thumb)).toBe(false);
  });

  it('surfaces the capture date from an EXIF-bearing input', async () => {
    const { takenAt } = await processImage(await makeJpegWithDateTaken());
    expect(takenAt?.toISOString()).toBe('2026-05-01T10:00:00.000Z');
  });

  it('leaves takenAt undefined when the input carries no capture date', async () => {
    const { takenAt } = await processImage(await makePng());
    expect(takenAt).toBeUndefined();
  });

  it('downscales large images within the variant bounds', async () => {
    const big = await sharp({
      create: { width: 3000, height: 2000, channels: 3, background: '#888' },
    })
      .jpeg()
      .toBuffer();

    const { display, thumb, width, height } = await processImage(big);
    expect(width).toBe(DISPLAY_MAX);
    expect(height).toBe(Math.round((DISPLAY_MAX * 2000) / 3000));

    const thumbMeta = await sharp(thumb).metadata();
    expect(thumbMeta.width).toBe(THUMB_MAX);
    void display;
  });

  it('rejects an image with more pixels than the limit', async () => {
    const input = await makePng({ width: 64, height: 48 });
    await expect(processImage(input, 64 * 48 - 1)).rejects.toThrow(/pixel limit/);
    await expect(processImage(input, 64 * 48)).resolves.toMatchObject({ width: 64 });
  });

  it('accepts photos of 108-megapixel cameras by default', () => {
    expect(MAX_INPUT_PIXELS).toBeGreaterThanOrEqual(12_000 * 9_000);
  });

  it('does not enlarge images smaller than the bounds', async () => {
    const { width } = await processImage(await makePng({ width: 64, height: 48 }));
    expect(width).toBe(64);
  });
});
