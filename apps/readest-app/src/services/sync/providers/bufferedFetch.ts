import { fetch as tauriFetch } from '@tauri-apps/plugin-http';

/**
 * Tauri's http plugin keeps each response, and the connection under it, until
 * its body is read to the end or cancelled. A sync request whose body nobody
 * reads (a PUT's reply, a 404, a 503 dropped before a retry) would hold a
 * socket, and a library-sized sync runs out of file descriptors (#8740).
 *
 * So the body is read here, whatever the status, and the caller gets a
 * response backed by the bytes in memory. Sync requests carry metadata,
 * covers and configs only: book files go through `tauriUpload`/`tauriDownload`.
 */
export const bufferBody = async (res: Response): Promise<Response> => {
  if (!res.body) return res;
  const body = await res.arrayBuffer();
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
};

/** The plugin's `fetch`, with every response read in full by {@link bufferBody}. */
export const bufferedTauriFetch: typeof tauriFetch = async (input, init) =>
  bufferBody(await tauriFetch(input, init));
