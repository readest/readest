export interface ParsedDataUrl {
  bytes: Uint8Array;
  mimeType: string;
}

/**
 * Decode a `data:` URL into raw bytes plus its MIME type. Used to turn the
 * in-memory image shown in the gallery viewer back into a file for the
 * share / export flow.
 */
export function dataUrlToBytes(dataUrl: string): ParsedDataUrl {
  const match = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(dataUrl);
  if (!match) {
    throw new Error('Not a data URL');
  }
  const mimeType = match[1] || 'application/octet-stream';
  const isBase64 = !!match[2];
  const data = match[3] ?? '';
  if (isBase64) {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return { bytes, mimeType };
  }
  // Non-base64 data URLs hold percent-encoded text (e.g. inline SVG).
  return { bytes: new TextEncoder().encode(decodeURIComponent(data)), mimeType };
}

/** Derive a file extension from an image MIME type (e.g. image/svg+xml -> svg). */
export function imageExtensionFromMime(mimeType: string): string {
  const subtype = (mimeType.split('/')[1] || 'png').toLowerCase();
  const base = subtype.split('+')[0]!;
  return base === 'jpeg' ? 'jpg' : base;
}

/** Re-encode an image as PNG, the one image type every clipboard accepts. */
export async function imageToPng(image: Blob): Promise<Blob> {
  if (image.type === 'image/png') return image;
  const url = URL.createObjectURL(image);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d')!.drawImage(img, 0, 0);
    return await new Promise((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Failed to encode PNG')))),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Pixel size an image is scaled to so its longest edge fits `maxEdge`. */
export function noteImageTargetSize(
  width: number,
  height: number,
  maxEdge: number,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** MIME types `compressNoteImage` can re-encode. SVG and GIF are returned
 * untouched: re-encoding an SVG loses its vector form, and a GIF its
 * animation. */
export function isCompressibleNoteImageMime(mimeType: string): boolean {
  return mimeType === 'image/jpeg' || mimeType === 'image/png' || mimeType === 'image/webp';
}

const canvasToBlob = (
  canvas: HTMLCanvasElement,
  type: string,
  quality: number,
): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), type, quality));

const decodeNoteImage = async (
  blob: Blob,
): Promise<{ width: number; height: number; draw: (canvas: HTMLCanvasElement) => void } | null> => {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (canvas) =>
          canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height),
      };
    } catch {
      return null;
    }
  }
  if (typeof document === 'undefined') return null;
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    // jsdom never resolves an image decode, and a corrupt file never does
    // either — time out instead of hanging the caller.
    await Promise.race([
      img.decode(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('decode timeout')), 5000)),
    ]);
    return {
      width: img.naturalWidth,
      height: img.naturalHeight,
      draw: (canvas) => canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height),
    };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
};

/**
 * Shrink a note image to the approved limits (long edge ≤ `maxEdge`, size
 * ≤ `maxBytes`) and return the result, or the original blob when it already
 * fits, cannot be decoded, or re-encoding would not make it smaller. Never
 * throws: a compression failure must not block adding the image.
 *
 * JPEG/WebP get a second pass at a smaller edge and quality when the first
 * still exceeds `maxBytes`; a PNG that still exceeds it after resizing is
 * converted to JPEG, which is the only way to honour the cap without
 * dropping the image.
 */
export async function compressNoteImage(
  blob: Blob,
  options: { maxEdge?: number; quality?: number; maxBytes?: number } = {},
): Promise<Blob> {
  const { maxEdge = 1600, quality = 0.82, maxBytes = 2 * 1024 * 1024 } = options;
  if (!isCompressibleNoteImageMime(blob.type)) return blob;
  if (blob.size <= maxBytes) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const size = getImageSize(bytes);
    if (!size || Math.max(size.width, size.height) <= maxEdge) return blob;
  }
  try {
    const decoded = await decodeNoteImage(blob);
    if (!decoded) return blob;
    const target = noteImageTargetSize(decoded.width, decoded.height, maxEdge);
    const encodeType = blob.type === 'image/png' ? 'image/png' : blob.type;
    const encode = async (width: number, height: number, type: string, q: number) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      decoded.draw(canvas);
      return canvasToBlob(canvas, type, q);
    };
    let out = await encode(target.width, target.height, encodeType, quality);
    if (out && out.size > maxBytes && blob.type !== 'image/png') {
      const smaller = noteImageTargetSize(target.width, target.height, 1200);
      out = (await encode(smaller.width, smaller.height, encodeType, 0.65)) ?? out;
    }
    if (out && out.size > maxBytes && blob.type === 'image/png') {
      const smaller = noteImageTargetSize(target.width, target.height, 1200);
      out = (await encode(smaller.width, smaller.height, 'image/jpeg', 0.7)) ?? out;
    }
    // Re-encoding a PNG that fits after resize can still grow it (flat
    // colours compress worse through canvas); keep whichever is smaller.
    if (!out || out.size >= blob.size) return blob;
    return out;
  } catch {
    return blob;
  }
}

/** The MIME type of a JPEG, PNG, GIF, BMP or WebP image, read from its leading bytes. */
export function getImageMimeType(data: Uint8Array): string | null {
  const text = (start: number, end: number) => String.fromCharCode(...data.subarray(start, end));
  if (data[0] === 0xff && data[1] === 0xd8) return 'image/jpeg';
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (text(0, 4) === 'GIF8') return 'image/gif';
  if (text(0, 2) === 'BM') return 'image/bmp';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/**
 * Pixel size from the start of an image. For a partial JPEG, the caller
 * can resume with the bytes at the next marker instead of reading metadata.
 */
export function getImageSize(data: Uint8Array, jpeg?: { offset: number }) {
  const type = jpeg?.offset ? 'image/jpeg' : getImageMimeType(data);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const size = (width: number, height: number) => ({ width, height });
  if (type === 'image/jpeg') {
    // C4, C8 and CC are not frames. FF FF is fill before a marker.
    let i = jpeg?.offset ? 0 : 2;
    while (i + 9 <= data.length) {
      if (data[i] !== 0xff) return null;
      const marker = data[i + 1]!;
      if (marker === 0xff) i++;
      else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return size(view.getUint16(i + 7), view.getUint16(i + 5));
      } else i += 2 + view.getUint16(i + 2);
    }
    if (jpeg) jpeg.offset += i;
    return null;
  }
  if (type === 'image/png' && data.length >= 24)
    return size(view.getUint32(16), view.getUint32(20));
  if (type === 'image/gif' && data.length >= 10)
    return size(view.getUint16(6, true), view.getUint16(8, true));
  if (type === 'image/bmp' && data.length >= 26) {
    // A negative height marks rows stored top-down.
    return size(view.getInt32(18, true), Math.abs(view.getInt32(22, true)));
  }
  if (type !== 'image/webp' || data.length < 25) return null;
  const chunk = String.fromCharCode(...data.subarray(12, 16));
  if (chunk === 'VP8L') {
    const bits = view.getUint32(21, true);
    return size((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
  }
  if (data.length < 30) return null;
  if (chunk === 'VP8 ')
    return size(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
  if (chunk === 'VP8X')
    return size((view.getUint32(24, true) & 0xffffff) + 1, (view.getUint32(26, true) >>> 8) + 1);
  return null;
}

// Strictly increasing so two saves in the same millisecond still get distinct
// names.
let lastGalleryStamp = 0;

const pad = (value: number, width: number) => String(value).padStart(width, '0');

/**
 * A collision-free name for an image handed to the gallery. Android's MediaStore
 * neither overwrites an existing display name nor de-duplicates it consistently:
 * AOSP renames to `image (1).png`, while stricter OEM providers reject the row
 * outright. Naming each save ourselves keeps the insert independent of that.
 */
export function galleryFileName(filename: string, now = Date.now()): string {
  const dot = filename.lastIndexOf('.');
  const ext = dot > 0 ? filename.slice(dot) : '';
  lastGalleryStamp = Math.max(now, lastGalleryStamp + 1);
  const d = new Date(lastGalleryStamp);
  const date = `${d.getFullYear()}${pad(d.getMonth() + 1, 2)}${pad(d.getDate(), 2)}`;
  const time = `${pad(d.getHours(), 2)}${pad(d.getMinutes(), 2)}${pad(d.getSeconds(), 2)}`;
  return `readest-${date}-${time}-${pad(d.getMilliseconds(), 3)}${ext}`;
}

/**
 * Process book cover for Discord Rich Presence:
 * - Fit to 512x512 with transparent background
 * - Add Readest icon overlay at bottom right (10px padding)
 * - Return as JPEG blob
 */
export async function processDiscordCover(coverUrl: string, iconUrl: string): Promise<Blob> {
  const SIZE = 512;
  const ICON_WIDTH = 224;
  const ICON_HEIGHT = 182;
  const PADDING = 10;

  try {
    const coverResponse = await fetch(coverUrl);
    const coverBlob = await coverResponse.blob();
    const coverImg = new Image();
    coverImg.crossOrigin = 'anonymous';

    const iconResponse = await fetch(iconUrl);
    const iconBlob = await iconResponse.blob();
    const iconImg = new Image();
    iconImg.crossOrigin = 'anonymous';

    return new Promise((resolve, reject) => {
      let coverLoaded = false;
      let iconLoaded = false;

      const checkBothLoaded = () => {
        if (!coverLoaded || !iconLoaded) return;

        try {
          const canvas = document.createElement('canvas');
          const ctx = canvas.getContext('2d');

          if (!ctx) {
            reject(new Error('Failed to get canvas context'));
            return;
          }

          canvas.width = SIZE;
          canvas.height = SIZE;

          // Calculate cover dimensions to fit in 512x512
          const aspectRatio = coverImg.width / coverImg.height;
          let drawWidth, drawHeight, offsetX, offsetY;

          if (aspectRatio > 1) {
            // Wider than tall
            drawWidth = SIZE;
            drawHeight = SIZE / aspectRatio;
            offsetX = 0;
            offsetY = (SIZE - drawHeight) / 2;
          } else {
            // Taller than wide
            drawHeight = SIZE;
            drawWidth = SIZE * aspectRatio;
            offsetX = (SIZE - drawWidth) / 2;
            offsetY = 0;
          }

          // Draw cover image centered
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(coverImg, offsetX, offsetY, drawWidth, drawHeight);

          // Draw icon at bottom right
          ctx.drawImage(
            iconImg,
            SIZE - ICON_WIDTH - PADDING,
            SIZE - ICON_HEIGHT - PADDING,
            ICON_WIDTH,
            ICON_HEIGHT,
          );

          // Convert to JPEG blob
          canvas.toBlob(
            (blob) => {
              if (blob) {
                resolve(blob);
              } else {
                reject(new Error('Failed to create blob'));
              }
            },
            'image/jpeg',
            0.9,
          );
        } catch (error) {
          reject(new Error(`Failed to process cover: ${error}`));
        }
      };

      coverImg.onload = () => {
        coverLoaded = true;
        checkBothLoaded();
      };

      iconImg.onload = () => {
        iconLoaded = true;
        checkBothLoaded();
      };

      coverImg.onerror = () => reject(new Error('Failed to load cover image'));
      iconImg.onerror = () => reject(new Error('Failed to load icon image'));

      const coverObjectUrl = URL.createObjectURL(coverBlob);
      const iconObjectUrl = URL.createObjectURL(iconBlob);

      coverImg.src = coverObjectUrl;
      iconImg.src = iconObjectUrl;

      coverImg.onload = function () {
        URL.revokeObjectURL(coverObjectUrl);
        coverLoaded = true;
        checkBothLoaded();
      };

      iconImg.onload = function () {
        URL.revokeObjectURL(iconObjectUrl);
        iconLoaded = true;
        checkBothLoaded();
      };
    });
  } catch (error) {
    console.error('Error processing Discord cover:', error);
    throw error;
  }
}

export async function imageBlob(source: string | Blob): Promise<Blob> {
  if (typeof source !== 'string') return source;
  const response = await fetch(source);
  if (!response.ok) {
    throw new Error(`Failed to fetch image: ${response.status} ${response.statusText}`);
  }
  return response.blob();
}

export async function fetchImageAsBase64(
  source: string | Blob,
  options: {
    targetWidth?: number;
    format?: 'image/jpeg' | 'image/png' | 'image/webp';
    quality?: number;
  } = {},
): Promise<string> {
  const { targetWidth = 256, format = 'image/jpeg', quality = 0.85 } = options;
  const url = URL.createObjectURL(await imageBlob(source));
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to load image for scaling'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = Math.round((targetWidth * img.height) / img.width);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Failed to get canvas context');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL(format, quality);
  } finally {
    URL.revokeObjectURL(url);
  }
}
