// Node 26 defines global `localStorage`/`sessionStorage` getters that return
// undefined unless the process runs with --localstorage-file. They shadow the
// DOM storage the test environment provides, so tests that call localStorage.*
// crash. Publish jsdom's real Storage through an iframe (its Storage class too,
// so tests that spy on Storage.prototype keep working), falling back to an
// in-memory Storage where the DOM has none. Node-environment tests keep the
// absence of storage they had before, so their save/restore paths still fail
// the way the app expects.
function memoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => [...store.keys()][index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  } as Storage;
}

function installDomStorage(): boolean {
  if (typeof document === 'undefined') return false;
  const iframe = document.createElement('iframe');
  iframe.style.display = 'none';
  document.documentElement.appendChild(iframe);
  const win = iframe.contentWindow as (Window & typeof globalThis) | null;
  if (!win?.localStorage || !win.Storage) return false;
  Object.defineProperty(globalThis, 'Storage', {
    value: win.Storage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: win.localStorage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: win.sessionStorage,
    configurable: true,
    writable: true,
  });
  return true;
}

if (
  typeof globalThis.localStorage === 'undefined' &&
  typeof document !== 'undefined' &&
  !installDomStorage()
) {
  Object.defineProperty(globalThis, 'localStorage', {
    value: memoryStorage(),
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: memoryStorage(),
    configurable: true,
    writable: true,
  });
}

// jsdom does not implement the CSS namespace; foliate-js TTS uses CSS.escape
// (mark[name="…"] lookups). Provide the standard polyfill so those paths work.
const globalWithCSS = globalThis as { CSS?: { escape?: (value: string) => string } };
if (!globalWithCSS.CSS) globalWithCSS.CSS = {};
if (typeof globalWithCSS.CSS.escape !== 'function') {
  globalWithCSS.CSS.escape = (value: string): string => {
    const string = String(value);
    const length = string.length;
    const firstCodeUnit = string.charCodeAt(0);
    let result = '';
    let index = -1;
    while (++index < length) {
      const codeUnit = string.charCodeAt(index);
      if (codeUnit === 0x0000) {
        result += '�';
      } else if (
        (codeUnit >= 0x0001 && codeUnit <= 0x001f) ||
        codeUnit === 0x007f ||
        (index === 0 && codeUnit >= 0x0030 && codeUnit <= 0x0039) ||
        (index === 1 && codeUnit >= 0x0030 && codeUnit <= 0x0039 && firstCodeUnit === 0x002d)
      ) {
        result += '\\' + codeUnit.toString(16) + ' ';
      } else if (index === 0 && length === 1 && codeUnit === 0x002d) {
        result += '\\' + string.charAt(index);
      } else if (
        codeUnit >= 0x0080 ||
        codeUnit === 0x002d ||
        codeUnit === 0x005f ||
        (codeUnit >= 0x0030 && codeUnit <= 0x0039) ||
        (codeUnit >= 0x0041 && codeUnit <= 0x005a) ||
        (codeUnit >= 0x0061 && codeUnit <= 0x007a)
      ) {
        result += string.charAt(index);
      } else {
        result += '\\' + string.charAt(index);
      }
    }
    return result;
  };
}

// jsdom's Blob has no stream(); every WebView the app runs in does.
if (typeof Blob !== 'undefined' && !Blob.prototype.stream) {
  const { arrayBuffer } = Blob.prototype;
  Blob.prototype.stream = function (this: Blob) {
    return new ReadableStream({
      pull: async (controller) => {
        controller.enqueue(new Uint8Array(await arrayBuffer.call(this)));
        controller.close();
      },
    });
  } as Blob['stream'];
}

// matchMedia mock
if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

// jsdom reports these unimplemented methods to its virtual console even when
// the calling test passes. Tests that need media behavior replace them locally.
if (typeof HTMLMediaElement !== 'undefined') {
  HTMLMediaElement.prototype.play = () => Promise.resolve();
  HTMLMediaElement.prototype.pause = () => {};
  HTMLMediaElement.prototype.load = () => {};
}

// Unit tests never reach the Readest Voice API: a controller built for a
// signed-out reader would otherwise fetch the voice catalog over the network.
// Nor the app's own origin: happy-dom resolves a relative URL such as i18n's
// /locales/en/translation.json against http://localhost:3000 and connects,
// so a running dev server would answer. It fails here as Node's fetch fails
// on a relative URL under jsdom. Tests that exercise a request spy on fetch
// themselves.
if (typeof globalThis.fetch === 'function') {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/tts/readest')) {
      return Promise.resolve(Response.json({ error: 'NOT_CONFIGURED' }, { status: 503 }));
    }
    if (
      url.startsWith('/') ||
      (typeof location !== 'undefined' && url.startsWith(location.origin))
    ) {
      return Promise.reject(new TypeError(`Failed to parse URL from ${url}`));
    }
    return realFetch(input, init);
  };
}
