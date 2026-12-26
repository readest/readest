// A file to upload: its bytes, or the absolute path of the file on this
// device. A file already on disk goes up from there: on Android, bytes handed
// to native code cross as one JSON number per byte, and a long chapter's
// audio took the app past its memory (#8979).
export type BookDataBody = ArrayBuffer | { localPath: string };

// A place a book's data files sync to: one per enabled file-sync backend,
// plus Readest Cloud for books uploaded there. Every destination holds the
// same layout, `<book dir>/<kind>/<name>`, and files are content-named and
// immutable, so a listed name already has the right bytes.
export interface BookDataDestination {
  /** 'readest' or the file-sync backend kind, for logs. */
  readonly id: string;
  /**
   * File names in the book's kind folder; empty for a missing folder, throws on
   * other errors. Null when this destination does not hold the book itself, so
   * the book's data does not go there either.
   */
  list(bookHash: string, kind: string): Promise<Set<string> | null>;
  /** A file's bytes, or null when it is missing or unreadable. */
  read(bookHash: string, kind: string, name: string): Promise<ArrayBuffer | null>;
  /** Upload one file. Throws on failure (quota, network, auth). */
  write(
    bookHash: string,
    kind: string,
    name: string,
    body: BookDataBody,
    contentType: string,
  ): Promise<void>;
}
