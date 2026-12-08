import { expect } from 'vitest';
import type { BookDataDestination } from '@/services/sync/bookData/types';

// One device's Cache folder, in memory.
export const device = () => {
  const files = new Map<string, string | ArrayBuffer>();
  const app = {
    files,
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
    async writeFile(path: string, _base: string, body: string | ArrayBuffer) {
      files.set(path, body);
    },
    async exists(path: string) {
      return files.has(path);
    },
    async createDir() {},
  };
  return app;
};

// A sync destination in memory, such as Readest Cloud or WebDAV.
export const cloud = () => {
  const files = new Map<string, ArrayBuffer>();
  const dest: BookDataDestination & { files: typeof files; failWrites: boolean } = {
    id: 'readest',
    files,
    failWrites: false,
    async list() {
      return new Set(files.keys());
    },
    async read(_hash, _kind, name) {
      return files.get(name) ?? null;
    },
    async write(_hash, kind, name, body) {
      expect(kind).toBe('translations');
      if (dest.failWrites) throw new Error('Network error');
      files.set(name, body);
    },
  };
  return dest;
};
