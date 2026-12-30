import { expect } from 'vitest';
import type { BookDataDestination } from '@/services/sync/bookData/types';

// One device's Books folder, in memory.
export const device = () => {
  const files = new Map<string, string | ArrayBuffer>();
  const app = {
    files,
    failWrites: false,
    async readDirectory(dir: string) {
      return [...files.keys()]
        .filter((path) => path.startsWith(`${dir}/`))
        .map((path) => ({ path: path.slice(dir.length + 1), size: 0 }));
    },
    async readFile(path: string) {
      const body = files.get(path);
      if (body === undefined) throw new Error(`missing ${path}`);
      return typeof body === 'string'
        ? (new TextEncoder().encode(body).buffer as ArrayBuffer)
        : body;
    },
    async writeFile(path: string, base: string, body: string | ArrayBuffer) {
      expect(base).toBe('Books');
      if (app.failWrites) throw new Error('Disk full');
      files.set(path, body);
    },
    async exists(path: string) {
      return files.has(path);
    },
    async createDir() {},
    readDir: (dir: string) => app.readDirectory(dir),
    async copyFile(from: string, _base: string, to: string) {
      files.set(to, files.get(from)!);
    },
  };
  return app;
};

// A sync destination in memory, such as Readest Cloud or WebDAV.
export const cloud = () => {
  const files = new Map<string, ArrayBuffer>();
  const dest: BookDataDestination & { files: typeof files; failWrites: boolean; lists: number } = {
    id: 'readest',
    files,
    failWrites: false,
    lists: 0,
    async list() {
      dest.lists++;
      return new Set(files.keys());
    },
    async read(_hash, _kind, name) {
      return files.get(name) ?? null;
    },
    async write(_hash, kind, name, body) {
      expect(kind).toBe('translations');
      if (dest.failWrites) throw new Error('Network error');
      files.set(name, body as ArrayBuffer);
    },
  };
  return dest;
};
