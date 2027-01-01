// Web APIs a Tauri page needs that blitz-qjs-script's bootstrap.js does not provide: fetch (to the
// webview's custom-scheme handlers, which is how Tauri's IPC and asset protocols are reached, and
// to http(s) URLs, net.rs),
// Headers/Request/Response, URL/URLSearchParams, TextEncoder/TextDecoder/TextDecoderStream,
// crypto.getRandomValues, structuredClone, and window.ipc.postMessage. Rust ops live on `__tauri`
// (webview.rs).
(() => {
  const t = globalThis.__tauri;
  const define = (o, props) => {
    for (const [k, v] of Object.entries(props))
      Object.defineProperty(o, k, { value: v, writable: true, configurable: true });
  };

  class TextEncoder {
    get encoding() {
      return 'utf-8';
    }
    encode(s = '') {
      return new Uint8Array(t.utf8Encode(String(s)));
    }
  }
  // How many bytes at the end of `b` start a UTF-8 character whose other bytes aren't there yet.
  const unfinished = (b) => {
    for (let n = 1; n <= 3 && n <= b.length; n++) {
      const c = b[b.length - n];
      if (c >= 0xc0) return (c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : 2) > n ? n : 0;
      if (c < 0x80) return 0;
    }
    return 0;
  };
  class TextDecoder {
    constructor(label = 'utf-8') {
      this.encoding = String(label).toLowerCase();
      this._rest = new Uint8Array(0); // the start of a character a streamed chunk ended in
    }
    decode(buf = new ArrayBuffer(0), { stream = false } = {}) {
      let ab = ArrayBuffer.isView(buf)
        ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
        : buf;
      const n = this._rest.length;
      if (n) {
        const joined = new Uint8Array(n + ab.byteLength);
        joined.set(this._rest);
        joined.set(new Uint8Array(ab), n);
        ab = joined.buffer;
      }
      const end = ab.byteLength - (stream ? unfinished(new Uint8Array(ab)) : 0);
      this._rest = new Uint8Array(ab.slice(end));
      return t.utf8Decode(end < ab.byteLength ? ab.slice(0, end) : ab);
    }
  }

  const parseQuery = (s) => {
    const dec = (s) => decodeURIComponent(s.replace(/\+/g, ' '));
    const list = [];
    for (const part of s.replace(/^\?/, '').split('&')) {
      if (!part) continue;
      const i = part.indexOf('=');
      list.push(i < 0 ? [dec(part), ''] : [dec(part.slice(0, i)), dec(part.slice(i + 1))]);
    }
    return list;
  };
  // application/x-www-form-urlencoded: only *-._ and alphanumerics stay, space is '+'.
  const formEncode = (s) =>
    encodeURIComponent(s)
      .replace(/[!'()~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
      .replace(/%20/g, '+');
  // A URL's searchParams (`_url`) writes every change back to the URL's query.
  class URLSearchParams {
    constructor(init = '') {
      this._list = [];
      this._url = null;
      if (typeof init === 'string') this._list = parseQuery(init);
      else if (init)
        for (const [k, v] of Symbol.iterator in init ? init : Object.entries(init))
          this._list.push([String(k), String(v)]);
    }
    _update() {
      this._url?._set('search', this.toString());
    }
    get size() {
      return this._list.length;
    }
    get(k) {
      const e = this._list.find(([n]) => n === k);
      return e ? e[1] : null;
    }
    getAll(k) {
      return this._list.filter(([n]) => n === k).map(([, v]) => v);
    }
    has(k, v) {
      return this._list.some(([n, x]) => n === k && (v === undefined || x === String(v)));
    }
    set(k, v) {
      const i = this._list.findIndex(([n]) => n === k);
      if (i < 0) this._list.push([k, String(v)]);
      else {
        this._list = this._list.filter(([n], j) => n !== k || j <= i);
        this._list[i] = [k, String(v)];
      }
      this._update();
    }
    append(k, v) {
      this._list.push([k, String(v)]);
      this._update();
    }
    delete(k, v) {
      this._list = this._list.filter(([n, x]) => n !== k || (v !== undefined && x !== String(v)));
      this._update();
    }
    sort() {
      this._list.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      this._update();
    }
    // Live, as in browsers: entries deleted by the callback are skipped.
    forEach(f, self) {
      for (let i = 0; i < this._list.length; i++)
        f.call(self, this._list[i][1], this._list[i][0], this);
    }
    entries() {
      return this._list[Symbol.iterator]();
    }
    keys() {
      return this._list.map(([k]) => k)[Symbol.iterator]();
    }
    values() {
      return this._list.map(([, v]) => v)[Symbol.iterator]();
    }
    [Symbol.iterator]() {
      return this.entries();
    }
    toString() {
      return this._list.map(([k, v]) => `${formEncode(k)}=${formEncode(v)}`).join('&');
    }
  }

  const URL_PARTS = [
    'href',
    'protocol',
    'username',
    'password',
    'host',
    'hostname',
    'port',
    'pathname',
    'search',
    'hash',
    'origin',
  ];
  const parseUrl = (href, base) => {
    const p = t.parseUrl(String(href), base === undefined ? null : String(base));
    if (!p) throw new TypeError(`Invalid URL: ${href}`);
    return p;
  };
  const blobTypes = new Map(); // blob: URL -> its Blob's type
  // The parsed parts stay in one array (`URL_PARTS` order): one property per URL object.
  class URL {
    constructor(href, base) {
      this._p = parseUrl(href, base);
      this._sp = null;
    }
    static canParse(href, base) {
      return !!t.parseUrl(String(href), base === undefined ? null : String(base));
    }
    // Blob URLs keep their bytes in the runtime (blobPut), where Blitz's loads and fetch read them.
    static createObjectURL(blob) {
      const url = `blob:${location.origin}/${crypto.randomUUID()}`;
      blobTypes.set(url, blob.type);
      // A subclass that keeps its bytes elsewhere (readest-app's NativeFile) is stored once read.
      if (blob.arrayBuffer === Blob.prototype.arrayBuffer) t.blobPut(url, blob._buf);
      else blob.arrayBuffer().then((b) => blobTypes.has(url) && t.blobPut(url, b));
      return url;
    }
    static revokeObjectURL(url) {
      blobTypes.delete(String(url));
      t.blobDel(String(url));
    }
    // The WHATWG setters, in Rust (`setUrl`).
    _set(part, value) {
      const p = t.setUrl(this.href, part, String(value));
      if (!p) throw new TypeError(`Invalid URL: ${value}`);
      this._p = p;
      if (this._sp) this._sp._list = parseQuery(this.search);
    }
    get searchParams() {
      if (!this._sp) {
        this._sp = new URLSearchParams(this.search);
        this._sp._url = this;
      }
      return this._sp;
    }
    toString() {
      return this.href;
    }
    toJSON() {
      return this.href;
    }
  }
  // Every part but origin is writable, as in browsers (strict-mode code assigns them).
  URL_PARTS.forEach((k, i) =>
    Object.defineProperty(URL.prototype, k, {
      get() {
        return this._p[i];
      },
      set:
        k === 'origin'
          ? undefined
          : function (v) {
              this._set(k, v);
            },
    }),
  );

  class Headers {
    constructor(init) {
      this._map = new Map();
      if (init instanceof Headers) init.forEach((v, k) => this.append(k, v));
      else if (Array.isArray(init)) for (const [k, v] of init) this.append(k, v);
      else if (init) for (const k of Object.keys(init)) this.append(k, init[k]);
    }
    append(k, v) {
      k = String(k).toLowerCase();
      const o = this._map.get(k);
      this._map.set(k, o === undefined ? String(v) : o + ', ' + v);
    }
    set(k, v) {
      this._map.set(String(k).toLowerCase(), String(v));
    }
    get(k) {
      const v = this._map.get(String(k).toLowerCase());
      return v === undefined ? null : v;
    }
    has(k) {
      return this._map.has(String(k).toLowerCase());
    }
    delete(k) {
      this._map.delete(String(k).toLowerCase());
    }
    forEach(f, self) {
      for (const [k, v] of this._map) f.call(self, v, k, this);
    }
    entries() {
      return this._map.entries();
    }
    keys() {
      return this._map.keys();
    }
    values() {
      return this._map.values();
    }
    [Symbol.iterator]() {
      return this._map.entries();
    }
  }

  // Blob/File over one ArrayBuffer. As in browsers, type/size/name/lastModified are prototype
  // getters (state in _fields), so subclasses can override them (readest-app's NativeFile does).
  const partBytes = (p) => {
    if (p instanceof Blob) return new Uint8Array(p._buf);
    if (p instanceof ArrayBuffer) return new Uint8Array(p);
    if (ArrayBuffer.isView(p)) return new Uint8Array(p.buffer, p.byteOffset, p.byteLength);
    return new Uint8Array(t.utf8Encode(String(p)));
  };
  class Blob {
    constructor(parts = [], opts = {}) {
      const bytes = [...parts].map(partBytes);
      const all = new Uint8Array(bytes.reduce((n, b) => n + b.length, 0));
      let o = 0;
      for (const b of bytes) {
        all.set(b, o);
        o += b.length;
      }
      this._buf = all.buffer;
      this._type = String(opts.type || '').toLowerCase();
    }
    get type() {
      return this._type;
    }
    get size() {
      return this._buf.byteLength;
    }
    slice(a = 0, b = this.size, type = '') {
      return new Blob([this._buf.slice(a, b)], { type });
    }
    arrayBuffer() {
      return Promise.resolve(this._buf.slice(0));
    }
    bytes() {
      return Promise.resolve(new Uint8Array(this._buf.slice(0)));
    }
    text() {
      return Promise.resolve(t.utf8Decode(this._buf));
    }
    stream() {
      return bytesStream(this.arrayBuffer());
    }
  }
  // FileReader over a Blob's bytes (readest-app turns blob: images into data: URLs with it).
  class FileReader extends EventTarget {
    constructor() {
      super();
      this.readyState = 0;
      this.result = null;
      this.error = null;
    }
    _read(blob, as) {
      this.readyState = 1;
      this.result = null;
      blob
        .arrayBuffer()
        .then(
          (buf) => {
            this.result = as(buf);
            this.readyState = 2;
            this._fire('load');
          },
          (e) => {
            this.error = e;
            this.readyState = 2;
            this._fire('error');
          },
        )
        .then(() => this._fire('loadend'));
    }
    _fire(type) {
      const e = new Event(type);
      this.dispatchEvent(e);
      this[`on${type}`]?.call(this, e);
    }
    readAsArrayBuffer(blob) {
      this._read(blob, (buf) => buf);
    }
    readAsText(blob) {
      this._read(blob, (buf) => t.utf8Decode(buf));
    }
    readAsDataURL(blob) {
      const type = blob.type || 'application/octet-stream';
      this._read(blob, (buf) => `data:${type};base64,${t.base64(buf)}`);
    }
  }
  // A one-chunk ReadableStream of an ArrayBuffer promise.
  const bytesStream = (bufPromise) =>
    new ReadableStream({
      async pull(c) {
        c.enqueue(new Uint8Array(await bufPromise));
        c.close();
      },
    });
  const readAll = async (stream) => {
    const reader = stream.getReader();
    const chunks = [];
    for (let r = await reader.read(); !r.done; r = await reader.read())
      chunks.push(partBytes(r.value));
    return new Blob(chunks)._buf;
  };
  class File extends Blob {
    constructor(parts, name, opts = {}) {
      super(parts, opts);
      this._name = String(name);
      this._lastModified = opts.lastModified ?? Date.now();
    }
    get name() {
      return this._name;
    }
    get lastModified() {
      return this._lastModified;
    }
  }

  const toBuffer = (body) => {
    if (body === undefined || body === null) return null;
    if (typeof body === 'string') return t.utf8Encode(body);
    if (body instanceof Blob) return body._buf.slice(0);
    if (body instanceof ArrayBuffer) return body;
    if (ArrayBuffer.isView(body))
      return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
    if (body instanceof URLSearchParams) return t.utf8Encode(body.toString());
    return t.utf8Encode(String(body));
  };

  // The body is bytes, or a ReadableStream read to the end on first use (zip.js's BlobWriter
  // is `new Response(readable).blob()`).
  class Response {
    constructor(body = null, init = {}) {
      this._stream = body instanceof ReadableStream ? body : null;
      this._buf = this._stream ? null : toBuffer(body) || new ArrayBuffer(0);
      this.status = init.status === undefined ? 200 : init.status;
      this.statusText = init.statusText || '';
      this.headers = new Headers(init.headers);
      this.ok = this.status >= 200 && this.status < 300;
      this.url = init.url || '';
      this.bodyUsed = false;
    }
    get body() {
      return this._stream || bytesStream(Promise.resolve(this._buf));
    }
    arrayBuffer() {
      this.bodyUsed = true;
      return this._stream ? readAll(this._stream) : Promise.resolve(this._buf);
    }
    bytes() {
      return this.arrayBuffer().then((b) => new Uint8Array(b));
    }
    text() {
      return this.arrayBuffer().then((b) => t.utf8Decode(b));
    }
    json() {
      return this.text().then(JSON.parse);
    }
    blob() {
      const type = this.headers.get('content-type') || '';
      return this.arrayBuffer().then((b) => new Blob([b], { type }));
    }
    clone() {
      if (this._stream) {
        const [a, b] = this._stream.tee();
        this._stream = a;
        return new Response(b, this);
      }
      return new Response(this._buf.slice(0), {
        status: this.status,
        statusText: this.statusText,
        headers: this.headers,
        url: this.url,
      });
    }
  }

  class Request {
    constructor(input, init = {}) {
      this.url = input instanceof Request ? input.url : String(input);
      this.method = (
        init.method || (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      this.headers = new Headers(
        init.headers || (input instanceof Request ? input.headers : undefined),
      );
      this.body =
        init.body === undefined ? (input instanceof Request ? input.body : null) : init.body;
      this.signal = init.signal || null;
    }
    // The bytes @tauri-apps/plugin-http's fetch sends.
    arrayBuffer() {
      return Promise.resolve(toBuffer(this.body) || new ArrayBuffer(0));
    }
  }

  let leaving = false;
  const pending = new Map();
  function fetch(input, init = {}) {
    const req = input instanceof Request && !init.method ? input : new Request(input, init);
    const url = new URL(req.url, location.href).href;
    if (url.startsWith('blob:')) {
      const bytes = t.blobGet(url);
      if (!bytes) return Promise.reject(new TypeError(`Failed to fetch ${url}`));
      const headers = { 'content-type': blobTypes.get(url) || '' };
      return Promise.resolve(new Response(bytes, { headers, url }));
    }
    const headers = [];
    req.headers.forEach((v, k) => headers.push(k, v));
    if (!req.headers.has('origin')) headers.push('origin', t.origin);
    // A browser's agent, not ureq's: Readest's device list names a device by it.
    if (!req.headers.has('user-agent')) headers.push('user-agent', navigator.userAgent);
    return new Promise((resolve, reject) => {
      const id = t.fetchId();
      pending.set(id, { resolve, reject, url });
      const err = t.fetch(id, url, req.method, headers, toBuffer(req.body));
      if (err) {
        pending.delete(id);
        reject(new TypeError(err));
      }
    });
  }

  class FormData {
    // With a form, HTML's entry list for it: its named, enabled controls' values in tree order
    // (checked boxes, selected options; buttons only as the submitter). No files.
    constructor(form, submitter) {
      this._list = [];
      if (form == null) return;
      for (const el of form.ownerDocument.querySelectorAll('input, select, textarea, button')) {
        const name = el.getAttribute('name');
        if (el.form !== form || !name) continue;
        if (el.hasAttribute('disabled') || el.closest('fieldset[disabled]')) continue;
        const tag = el.localName;
        const type = (el.getAttribute('type') || '').toLowerCase();
        if (tag === 'button' || (tag === 'input' && /^(submit|image|reset|button)$/.test(type))) {
          if (el === submitter) this.append(name, el.getAttribute('value') ?? '');
        } else if (type === 'checkbox' || type === 'radio') {
          if (el.checked) this.append(name, el.getAttribute('value') ?? 'on');
        } else if (tag === 'select') {
          const i = el.selectedIndex;
          [...el.options].forEach((o, k) => {
            if (el.multiple ? o.selected : k === i) this.append(name, o.value);
          });
        } else if (type !== 'file') {
          this.append(name, el.value);
        }
      }
    }
    append(k, v) {
      this._list.push([String(k), v]);
    }
    set(k, v) {
      this.delete(k);
      this.append(k, v);
    }
    get(k) {
      const e = this._list.find(([n]) => n === k);
      return e ? e[1] : null;
    }
    getAll(k) {
      return this._list.filter(([n]) => n === k).map(([, v]) => v);
    }
    has(k) {
      return this._list.some(([n]) => n === k);
    }
    delete(k) {
      this._list = this._list.filter(([n]) => n !== k);
    }
    forEach(f, self) {
      for (const [k, v] of this._list) f.call(self, v, k, this);
    }
    entries() {
      return this._list[Symbol.iterator]();
    }
    keys() {
      return this._list.map(([k]) => k)[Symbol.iterator]();
    }
    values() {
      return this._list.map(([, v]) => v)[Symbol.iterator]();
    }
    [Symbol.iterator]() {
      return this.entries();
    }
  }

  // No network sockets here: a WebSocket that fails to connect (error + close on the next tick), so
  // clients that only need the class to exist (Supabase realtime) construct and back off.
  class WebSocket extends EventTarget {
    constructor(url) {
      super();
      this.url = String(url);
      this.readyState = 0;
      this.protocol = '';
      this.extensions = '';
      this.bufferedAmount = 0;
      this.binaryType = 'blob';
      setTimeout(() => {
        this.readyState = 3;
        const err = new Event('error');
        if (this.onerror) this.onerror(err);
        this.dispatchEvent(err);
        const close = new Event('close');
        close.code = 1006;
        close.reason = 'no network in this runtime';
        close.wasClean = false;
        if (this.onclose) this.onclose(close);
        this.dispatchEvent(close);
      }, 0);
    }
    send() {
      throw new Error('WebSocket is not connected');
    }
    close() {
      this.readyState = 3;
    }
  }
  Object.assign(WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });

  // Web Storage. localStorage (`persist`) starts from what the runtime kept for this origin and
  // is written back once at the end of each task that changes it. sessionStorage stays in memory,
  // and the runtime keeps it while the window loads another page.
  class Storage {
    constructor(kept, persist = false) {
      let m = new Map();
      try {
        m = new Map(Object.entries(JSON.parse(kept ?? '{}')));
      } catch {}
      define(this, { _m: m, _persist: persist, _saving: false });
    }
    _changed() {
      if (!this._persist || this._saving) return;
      this._saving = true;
      Promise.resolve().then(() => {
        this._saving = false;
        t.storageSave(this._json());
      });
    }
    _json() {
      return JSON.stringify(Object.fromEntries(this._m));
    }
    get length() {
      return this._m.size;
    }
    key(i) {
      return [...this._m.keys()][i] ?? null;
    }
    getItem(k) {
      const v = this._m.get(String(k));
      return v === undefined ? null : v;
    }
    setItem(k, v) {
      this._m.set(String(k), String(v));
      this._changed();
    }
    removeItem(k) {
      if (this._m.delete(String(k))) this._changed();
    }
    clear() {
      if (!this._m.size) return;
      this._m.clear();
      this._changed();
    }
  }

  class DOMException extends Error {
    constructor(message = '', name = 'Error') {
      super(message);
      this.name = name;
    }
  }
  class AbortSignal extends EventTarget {
    constructor() {
      super();
      this.aborted = false;
      this.reason = undefined;
      this.onabort = null;
    }
    throwIfAborted() {
      if (this.aborted) throw this.reason;
    }
    _abort(reason = new DOMException('signal is aborted without reason', 'AbortError')) {
      if (this.aborted) return;
      this.aborted = true;
      this.reason = reason;
      const ev = new Event('abort');
      this.onabort?.(ev);
      this.dispatchEvent(ev);
    }
    static abort(reason) {
      const s = new AbortSignal();
      s._abort(reason);
      return s;
    }
    static timeout(ms) {
      const s = new AbortSignal();
      setTimeout(() => s._abort(new DOMException('signal timed out', 'TimeoutError')), ms);
      return s;
    }
    static any(signals) {
      const s = new AbortSignal();
      for (const o of signals) {
        if (o.aborted) s._abort(o.reason);
        else o.addEventListener('abort', () => s._abort(o.reason), { once: true });
      }
      return s;
    }
  }
  class AbortController {
    constructor() {
      this.signal = new AbortSignal();
    }
    abort(reason) {
      this.signal._abort(reason);
    }
  }

  // CompressionStream/DecompressionStream ("deflate", "deflate-raw", "gzip") on Rust's zlib: the
  // chunks are kept and (de)compressed in one native call when the stream ends.
  const zlibStream = (compress, format) => {
    const f = String(format);
    if (!['deflate', 'deflate-raw', 'gzip'].includes(f))
      throw new TypeError(`Unsupported compression format: '${f}'`);
    const chunks = [];
    const { readable, writable } = new TransformStream({
      transform(chunk) {
        chunks.push(new Uint8Array(partBytes(chunk)));
      },
      flush(controller) {
        const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
        let o = 0;
        for (const c of chunks) {
          all.set(c, o);
          o += c.length;
        }
        chunks.length = 0;
        const out = t.zlib(compress, f, all.buffer);
        if (!out) throw new TypeError(`Invalid ${f} data`);
        controller.enqueue(new Uint8Array(out));
      },
    });
    return { readable, writable };
  };
  class CompressionStream {
    constructor(format) {
      Object.assign(this, zlibStream(true, format));
    }
  }
  class DecompressionStream {
    constructor(format) {
      Object.assign(this, zlibStream(false, format));
    }
  }

  class TextDecoderStream {
    constructor(label) {
      const decoder = new TextDecoder(label);
      const decode = (controller, ...args) => {
        const text = decoder.decode(...args);
        if (text) controller.enqueue(text);
      };
      const { readable, writable } = new TransformStream({
        transform: (chunk, controller) => decode(controller, chunk, { stream: true }),
        flush: (controller) => decode(controller),
      });
      Object.assign(this, { readable, writable });
    }
  }

  define(globalThis, {
    DOMException,
    AbortSignal,
    AbortController,
    CompressionStream,
    DecompressionStream,
    Storage,
    localStorage: new Storage(t.storageLoad(), true),
    sessionStorage: new Storage(t.sessionLoad()),
    Blob,
    File,
    FileReader,
    FormData,
    WebSocket,
    TextEncoder,
    TextDecoder,
    TextDecoderStream,
    URL,
    URLSearchParams,
    Headers,
    Request,
    Response,
    fetch,
    crypto: {
      getRandomValues(a) {
        const bytes = new Uint8Array(t.random(a.byteLength));
        new Uint8Array(a.buffer, a.byteOffset, a.byteLength).set(bytes);
        return a;
      },
      randomUUID() {
        const b = new Uint8Array(t.random(16));
        b[6] = (b[6] & 0x0f) | 0x40;
        b[8] = (b[8] & 0x3f) | 0x80;
        const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
      },
    },
    // Structured clone of plain data, typed arrays and ArrayBuffers (no Map/Set/Date/cycles).
    structuredClone(v) {
      if (v === null || typeof v !== 'object') return v;
      if (v instanceof ArrayBuffer) return v.slice(0);
      if (ArrayBuffer.isView(v)) return new v.constructor(v);
      if (Array.isArray(v)) return v.map(globalThis.structuredClone);
      const o = {};
      for (const k of Object.keys(v)) o[k] = globalThis.structuredClone(v[k]);
      return o;
    },
    // `location.reload()` and the like: the runtime loads a page of the app once this task is over.
    __loadPage(url) {
      if (new URL(url).origin !== location.origin)
        return console.warn(`location: cannot load a page outside the app (${url})`);
      if (leaving) return;
      leaving = true;
      for (const type of ['beforeunload', 'pagehide']) window.dispatchEvent(new Event(type));
      t.sessionSave(sessionStorage._json());
      t.navigate(url);
    },
    // Keeps what the screen shows while the page works on the next one, until called with false or
    // for 10 seconds. Input is left out meanwhile. Each change is a refresh on e-ink.
    __blitzHoldScreen: (on) => t.holdScreen(on),
    // What wry gives a page for Tauri's postMessage IPC fallback.
    ipc: { postMessage: (s) => t.postMessage(String(s)) },
    // Called by the runtime when a custom-scheme handler or the network answers: (id, status, [k, v, ...], ArrayBuffer).
    __tauriFetchDone(id, status, headers, body) {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      const h = new Headers();
      for (let i = 0; i < headers.length; i += 2) h.append(headers[i], headers[i + 1]);
      p.resolve(new Response(body, { status, headers: h, url: p.url }));
    },
    // A network error, rejected as a browser does (with the cause, which a browser keeps to itself).
    __tauriFetchFailed(id, message) {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      p.reject(new TypeError(`Failed to fetch ${p.url}: ${message}`));
    },
  });
})();
