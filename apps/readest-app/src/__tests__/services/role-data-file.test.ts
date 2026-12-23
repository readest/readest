import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppService } from '@/types/system';
import type { EnvConfigType } from '@/services/environment';
import {
  _resetRoleDataFileForTest,
  cachedGlobalRoleData,
  loadGlobalRoleData,
  saveGlobalRoleData,
  ROLE_DATA_FILENAME,
} from '@/services/tts/roleDataFile';

const makeEnv = (files: Record<string, string>) => {
  const written: Record<string, string> = { ...files };
  const appService = {
    readFile: vi.fn(async (filename: string) => {
      if (filename in written) return written[filename];
      throw new Error('missing');
    }),
    writeFile: vi.fn(async (filename: string, _base: string, data: string) => {
      written[filename] = data;
    }),
  } as unknown as AppService;
  const envConfig = {
    getAppService: async () => appService,
  } as unknown as EnvConfigType;
  return { envConfig, appService, written };
};

describe('roleDataFile', () => {
  beforeEach(() => _resetRoleDataFileForTest());

  it('loads the registry from its own file under Data', async () => {
    const { envConfig } = makeEnv({
      [ROLE_DATA_FILENAME]: JSON.stringify({
        tables: [{ id: 't1', title: 'Cast', characters: [{ id: 'c1', name: '洛伊' }] }],
      }),
    });
    const config = await loadGlobalRoleData(envConfig);
    expect(config.tables?.[0]?.characters[0]?.name).toBe('洛伊');
    expect(cachedGlobalRoleData()).toBe(config);
  });

  it('falls back to .bak when the main file is corrupt and restores it', async () => {
    const { envConfig, appService, written } = makeEnv({
      [ROLE_DATA_FILENAME]: '{broken',
      [`${ROLE_DATA_FILENAME}.bak`]: JSON.stringify({
        tables: [{ id: 't2', title: 'Backup' }],
      }),
    });
    const config = await loadGlobalRoleData(envConfig);
    expect(config.tables?.map((t) => t.id)).toEqual(['t2']);
    expect(appService.writeFile).toHaveBeenCalledWith(
      ROLE_DATA_FILENAME,
      'Data',
      JSON.stringify(config),
    );
    expect(written[ROLE_DATA_FILENAME]).toBe(JSON.stringify(config));
  });

  it('writes .bak first and queued saves keep the latest config', async () => {
    const { envConfig, appService, written } = makeEnv({});
    await loadGlobalRoleData(envConfig);
    const first = { tables: [{ id: 'a', title: 'A', updatedAt: 1, characters: [] }] };
    const second = { tables: [{ id: 'b', title: 'B', updatedAt: 2, characters: [] }] };
    saveGlobalRoleData(envConfig, first);
    saveGlobalRoleData(envConfig, second);
    await vi.waitFor(() => expect(written[ROLE_DATA_FILENAME]).toBeDefined());
    expect(written[`${ROLE_DATA_FILENAME}.bak`]).toBe(JSON.stringify(second));
    expect(written[ROLE_DATA_FILENAME]).toBe(JSON.stringify(second));
    expect(appService.writeFile).toHaveBeenCalledTimes(4);
  });
});
