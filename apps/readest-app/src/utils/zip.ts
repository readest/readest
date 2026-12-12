import { Configuration } from '@zip.js/zip.js';

export const configureZip = async (configuration?: Partial<Configuration>) => {
  const { configure } = await import('@zip.js/zip.js');
  configure({
    useWebWorkers: false,
    useCompressionStream: false,
    ...(configuration ? configuration : {}),
  });
};

const MIN_WINDOW = 128 * 1024;
const MAX_WINDOW = 4 * 1024 * 1024;
const CACHE_BYTES = 16 * 1024 * 1024;

type ZipReaderSource = InstanceType<typeof import('@zip.js/zip.js').Reader<Blob>>;
type ReadRange = (start: number, end: number) => Promise<ArrayBuffer>;
let ReadAheadReader: (new (blob: Blob, read: ReadRange) => ZipReaderSource) | null = null;

// Native and remote files read ranges directly; slicing them builds a Blob
// per read.
const rangeReader = (blob: Blob): ReadRange => {
  const file = blob as Blob & {
    readData?: (start: number, end: number) => Promise<ArrayBuffer>;
    fetchRange?: (start: number, endInclusive: number) => Promise<ArrayBuffer>;
  };
  if (typeof file.readData === 'function') return (start, end) => file.readData!(start, end);
  if (typeof file.fetchRange === 'function')
    return (start, end) => file.fetchRange!(start, end - 1);
  return (start, end) => blob.slice(start, end).arrayBuffer();
};

type Window = { start: number; end: number; bytes: Promise<Uint8Array> };

// Reads a book file through a few cached windows. A window grows while reads
// move forward. Each read costs about the same whatever its size, and zip.js
// reads an entry as a header plus 64 KB chunks, so a book read in order
// takes a few large reads instead of several per entry.
export const createZipBlobReader = async (blob: Blob): Promise<ZipReaderSource> => {
  if (!ReadAheadReader) {
    const { Reader } = await import('@zip.js/zip.js');
    ReadAheadReader = class extends Reader<Blob> {
      #read: ReadRange;
      #windows: Window[] = [];
      #last: Window | null = null;
      #span = MIN_WINDOW;

      constructor(source: Blob, read: ReadRange) {
        super(source);
        this.#read = read;
        this.size = source.size;
      }

      #load(start: number, end: number) {
        return this.#read(start, end).then((buffer) => new Uint8Array(buffer));
      }

      #open(offset: number, end: number): Window {
        const last = this.#last;
        const forward = last && offset >= last.start && offset <= last.end + MIN_WINDOW;
        this.#span = forward ? Math.min(this.#span * 2, MAX_WINDOW) : MIN_WINDOW;
        const windowEnd = Math.min(this.size, Math.max(offset + this.#span, end));
        const window = { start: offset, end: windowEnd, bytes: this.#load(offset, windowEnd) };
        window.bytes.catch(() => this.#drop(window));
        this.#last = window;
        this.#windows.unshift(window);
        let cached = 0;
        this.#windows = this.#windows.filter((w, i) => {
          cached += w.end - w.start;
          return i === 0 || cached <= CACHE_BYTES;
        });
        return window;
      }

      #drop(window: Window) {
        this.#windows = this.#windows.filter((w) => w !== window);
        if (this.#last === window) this.#last = null;
      }

      override async readUint8Array(offset: number, length: number): Promise<Uint8Array> {
        const end = Math.min(offset + length, this.size);
        if (end <= offset) return new Uint8Array(0);
        if (length > MAX_WINDOW) return this.#load(offset, end);
        const window =
          this.#windows.find((w) => offset >= w.start && end <= w.end) ?? this.#open(offset, end);
        const bytes = await window.bytes;
        // A copy, since zip.js may transfer the returned buffer.
        return bytes.slice(offset - window.start, end - window.start);
      }
    };
  }
  return new ReadAheadReader(blob, rangeReader(blob));
};
