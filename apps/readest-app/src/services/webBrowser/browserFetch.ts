import { invoke } from '@tauri-apps/api/core';

interface BrowserResource {
  url: string;
  status: number;
  contentType: string;
  body: string;
}

function decodeBody(body: string) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(body);

  // Older WebViews: fill the byte buffer without collecting a character per byte.
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Native GET using the browser's persistent cookie store. Cookies never cross IPC. */
export async function browserFetch(url: string, init?: RequestInit): Promise<Response> {
  const signal = init?.signal;
  signal?.throwIfAborted();
  const resource = await new Promise<BrowserResource>((resolve, reject) => {
    const abort = () => reject(new DOMException('Request cancelled', 'AbortError'));
    signal?.addEventListener('abort', abort, { once: true });
    invoke<BrowserResource>('fetch_web_browser_resource', {
      url,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
    })
      .then(resolve, reject)
      .finally(() => signal?.removeEventListener('abort', abort));
  });
  signal?.throwIfAborted();
  const body = [204, 205, 304].includes(resource.status) ? null : decodeBody(resource.body);
  const response = new Response(body, {
    status: resource.status,
    headers: { 'content-type': resource.contentType },
  });
  Object.defineProperty(response, 'url', { value: resource.url });
  return response;
}
