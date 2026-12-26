// @vitest-environment node
import { runSemanticContract, type ProviderScenario } from '../../file/providerSemanticContract';
import {
  createDropboxProvider,
  type FetchFn,
} from '@/services/sync/providers/dropbox/DropboxProvider';

runSemanticContract('Dropbox', (): ProviderScenario => {
  let status = 200;
  let body = '';
  const fetchFn = (async () =>
    new Response(body, {
      status,
      headers: { 'Content-Type': 'application/json' },
    })) as unknown as FetchFn;
  return {
    makeProvider: () =>
      createDropboxProvider({ getAccessToken: async () => 'T' }, fetchFn, {
        sleep: () => Promise.resolve(),
      }),
    stageAbsent: () => {
      status = 409;
      body = JSON.stringify({ error_summary: 'path/not_found/..', error: { '.tag': 'path' } });
    },
    stageAuthFailure: () => {
      status = 401;
      body = JSON.stringify({ error_summary: 'invalid_access_token/..' });
    },
  };
});
