import type { AppService } from '@/types/system';
import { md5 } from '@/utils/md5';

export const seriesCoverPath = (name: string) => `comic-cover-${md5(name.trim())}.jpg`;

export async function saveSeriesCover(service: AppService, path: string, page: HTMLImageElement) {
  await page.decode();
  const scale = Math.min(1, 512 / Math.max(page.naturalWidth, page.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(page.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(page.naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Cannot draw cover');
  context.fillStyle = 'white';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(page, 0, 0, canvas.width, canvas.height);
  const cover = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.9),
  );
  if (!cover) throw new Error('Cannot save cover');
  await service.writeFile(path, 'Data', await cover.arrayBuffer());
  localStorage.setItem(path, '1');
}
