/**
 * Removes a file from the origin private file system right after its writable
 * was aborted or failed. Chromium gives the writable's lock back a moment after
 * that, and until then removeEntry refuses the file with
 * NoModificationAllowedError (#8480). Any other error is ignored, as a file that
 * is already gone needs no cleanup.
 */
export const removeEntryWhenUnlocked = async (dir: FileSystemDirectoryHandle, name: string) => {
  for (let tries = 0; tries < 50; tries++) {
    try {
      return await dir.removeEntry(name);
    } catch (error) {
      if ((error as DOMException).name !== 'NoModificationAllowedError') return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
};
