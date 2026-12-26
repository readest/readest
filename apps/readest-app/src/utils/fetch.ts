import { getAccessToken } from './access';

/**
 * `timeout` covers the wait for the response headers. A body that stalls after
 * them never ends on its own, so a caller that others wait for sets
 * `bodyTimeout` too. Aborting a body that has been read does nothing.
 */
export const fetchWithTimeout = (
  url: string,
  options: RequestInit = {},
  timeout = 10000,
  bodyTimeout?: number,
) => {
  const controller = new AbortController();
  const abort = () => controller.abort('Request timed out');
  const id = setTimeout(abort, timeout);

  return fetch(url, {
    ...options,
    signal: controller.signal,
  }).finally(() => {
    clearTimeout(id);
    if (bodyTimeout) setTimeout(abort, bodyTimeout);
  });
};

export const fetchWithAuth = async (url: string, options: RequestInit, timeout?: number) => {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('Not authenticated');
  }
  const headers = {
    ...options.headers,
    Authorization: `Bearer ${token}`,
  };

  const init = { ...options, headers };
  const response = await (timeout
    ? fetchWithTimeout(url, init, timeout, timeout)
    : fetch(url, init));

  if (!response.ok) {
    const errorData = await response.json();
    console.error('Error:', errorData.error || response.statusText);
    throw new Error(errorData.error || 'Request failed');
  }

  return response;
};
