// A scenario's `pick`, shared by both runners: what the system file picker returns, a list of paths
// per opening, in order (Import Font, a texture, a dictionary). invoke() sends plugin:dialog|open as
// a fetch() to Tauri's ipc protocol; that fetch is answered here, as the dialog plugin answers a
// pick, and the app goes on as after a real one.
globalThis.__parityPick = (lists) => {
  if (!lists.length) return;
  const fetch0 = window.fetch;
  let n = 0;
  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : (input?.url ?? String(input));
    if (/^(?:ipc:\/\/localhost|https?:\/\/ipc\.localhost)\/plugin%3Adialog%7Copen\b/.test(url)) {
      console.log(
        'PARITY-IPC ' + JSON.stringify({ cmd: 'plugin:dialog|open', ok: true, error: null }),
      );
      return new Response(JSON.stringify(lists[Math.min(n++, lists.length - 1)]), {
        headers: { 'Tauri-Response': 'ok', 'Content-Type': 'application/json' },
      });
    }
    return fetch0.call(this, input, init);
  };
};
