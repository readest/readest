import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { unzipSync } from 'fflate';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { NodeAppService, nodeFileSystem } from '@/services/nodeAppService';
import { computeFontContentId } from '@/services/fontService';
import { computeTextureContentId } from '@/services/imageService';
import { getCoverFilename } from '@/utils/book';
import { partialMD5 } from '@/utils/md5';
import { getMigrations } from '@/services/database/migrations';
import { fsTests } from './suites/fs-tests';
import { libraryTests } from './suites/library-tests';
import { bookTests } from './suites/book-tests';

const FIXTURES_DIR = path.join(process.cwd(), 'src/__tests__/fixtures/data');

async function getBookFile(name: string): Promise<File> {
  const buf = await fsp.readFile(path.join(FIXTURES_DIR, name));
  return new File([buf], name);
}

describe('NodeAppService', () => {
  let tmpDir: string;
  let service: NodeAppService;

  beforeEach(async () => {
    tmpDir = await fsp.mkdtemp(path.join(tmpdir(), 'readest-node-'));
    service = new NodeAppService(tmpDir);
    await service.init();
  });

  afterEach(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  });

  it('hashes new imports without reopening them and keeps a custom cover on reimport', async ({
    onTestFinished,
  }) => {
    const epub = await fsp.readFile(path.join(FIXTURES_DIR, 'sample-table-layout.epub'));
    const assets = unzipSync(epub, {
      filter: ({ name }) =>
        name === 'OEBPS/Fonts/pronunciation.ttf' || name === 'OEBPS/Images/cover1.jpg',
    });
    const font = Object.assign(
      new File([assets['OEBPS/Fonts/pronunciation.ttf']!], 'pronunciation.ttf'),
      { close: vi.fn() },
    );
    const image = Object.assign(new File([assets['OEBPS/Images/cover1.jpg']!], 'cover1.jpg'), {
      close: vi.fn(),
    });
    const file = await getBookFile('sample-alice.epub');
    const open = vi.spyOn(nodeFileSystem, 'openFile');
    onTestFinished(() => open.mockRestore());

    const book = (await service.importBook(file, []))!;
    const face = await service.importFont(font);
    const texture = await service.importImage(image);
    expect(open).not.toHaveBeenCalled();
    expect(book.coverHash).toBe(await service.computeCoverHash(book));
    const customHash = await partialMD5(image);
    expect(face?.contentId).toBe(
      computeFontContentId(await partialMD5(font), font.size, font.name),
    );
    expect(texture?.contentId).toBe(computeTextureContentId(customHash, image.size, image.name));
    expect(font.close).not.toHaveBeenCalled();
    expect(image.close).not.toHaveBeenCalled();

    open.mockResolvedValueOnce(font).mockResolvedValueOnce(image);
    expect((await service.importFont(font.name))?.contentId).toBe(face?.contentId);
    expect((await service.importImage(image.name))?.contentId).toBe(texture?.contentId);
    expect(font.close).toHaveBeenCalledOnce();
    expect(image.close).toHaveBeenCalledOnce();

    await service.writeFile(getCoverFilename(book), 'Books', await image.arrayBuffer());
    await service.importBook(file, [book]);
    expect(book.coverHash).toBe(customHash);
  });

  it('should copy files from absolute path', async () => {
    const srcPath = path.join(tmpDir, 'source.txt');
    await fsp.writeFile(srcPath, 'copy me');
    await service.copyFile(srcPath, 'None', 'copied.txt', 'Data');
    const content = await service.readFile('copied.txt', 'Data', 'text');
    expect(content).toBe('copy me');
  });

  it('should save files via saveFile', async () => {
    const filepath = path.join(tmpDir, 'saved.txt');
    const result = await service.saveFile('saved.txt', 'saved content', { filePath: filepath });
    expect(result).toBe(true);
    const content = await fsp.readFile(filepath, 'utf-8');
    expect(content).toBe('saved content');
  });

  it('should set localBooksDir after init', () => {
    expect(service.localBooksDir).toBe(path.join(tmpDir, 'Readest', 'Books'));
  });

  it('should resolve file paths correctly', async () => {
    const resolved = await service.resolveFilePath('test.json', 'Books');
    expect(resolved).toBe(path.join(tmpDir, 'Readest', 'Books', 'test.json'));
  });

  it('should resolve empty path to prefix', async () => {
    const resolved = await service.resolveFilePath('', 'Data');
    expect(resolved).toBe(path.join(tmpDir, 'Readest'));
  });

  it('should switch to new root via setCustomRootDir', async () => {
    const newRoot = await fsp.mkdtemp(path.join(tmpdir(), 'readest-custom-'));
    try {
      await service.setCustomRootDir(newRoot);
      expect(service.localBooksDir).toBe(path.join(newRoot, 'Readest', 'Books'));
      await service.writeFile('test.txt', 'Settings', 'settings data');
      const content = await service.readFile('test.txt', 'Settings', 'text');
      expect(content).toBe('settings data');
    } finally {
      await fsp.rm(newRoot, { recursive: true, force: true });
    }
  });

  it('opens one database twice at once while its migrations are pending', async () => {
    const results = await Promise.allSettled([
      service.openDatabase('statistics', 'statistics.db', 'Data'),
      service.openDatabase('statistics', 'statistics.db', 'Data'),
    ]);
    const opened = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    try {
      expect(results.map((r) => (r.status === 'rejected' ? String(r.reason) : 'ok'))).toEqual([
        'ok',
        'ok',
      ]);
      const applied = await opened[0]!.select<{ name: string }>('SELECT name FROM __migrations');
      expect(applied.map((r) => r.name)).toEqual(getMigrations('statistics').map((m) => m.name));
    } finally {
      for (const db of opened) await db.close();
    }
  });

  it('should use system dirs when no customRootDir', async () => {
    const defaultService = new NodeAppService();
    const settingsPrefix = await defaultService.resolveFilePath('', 'Settings');
    expect(settingsPrefix).toBeTruthy();
    expect(path.isAbsolute(settingsPrefix)).toBe(true);
    expect(settingsPrefix.toLowerCase()).toContain('readest');
  });

  fsTests(() => service);
  libraryTests(() => service);
  bookTests(() => service, getBookFile);
});
