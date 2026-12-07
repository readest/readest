// A scenario's `books`, shared by both runners: the files reach the library as files dropped on
// the window (Tauri's drag-drop event, which readest-app's useDragDropImport imports from), once
// the library page has shown for 3 s, once per home. Readest opens nothing for a drop, so the
// library starts with these books and no reader.
globalThis.__parityDropBooks = (paths) => {
  if (!paths.length || globalThis.__parityDropping) return;
  globalThis.__parityDropping = true;
  const done = () => {
    try {
      return localStorage.getItem('parityBooksDropped') === '1';
    } catch {
      return false;
    }
  };
  let since = 0;
  const timer = setInterval(() => {
    if (done()) return clearInterval(timer);
    if (!document.querySelector('.library-page')) return void (since = 0);
    since ||= Date.now();
    if (Date.now() - since < 3000) return;
    clearInterval(timer);
    try {
      localStorage.setItem('parityBooksDropped', '1');
    } catch {}
    window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
      event: 'tauri://drag-drop',
      payload: { paths, position: { x: 100, y: 100 } },
    });
  }, 250);
};
