// A scenario's `pick` and `save`, shared by both runners: what the system file picker returns, a
// list of paths per opening, in order (Import Font, a texture, a dictionary), and what its Save As
// returns, a path per saving (Create Backup, an export). invoke() sends plugin:dialog|open and
// |save as a fetch() to Tauri's ipc protocol; that fetch is answered here, as the dialog plugin
// answers, and the app goes on as after a real one.
globalThis.__parityPick = (lists, saves = []) => {
  if (!lists.length && !saves.length) return;
  const fetch0 = window.fetch;
  const answers = { open: lists, save: saves };
  const n = { open: 0, save: 0 };
  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : (input?.url ?? String(input));
    const m = url.match(
      /^(?:ipc:\/\/localhost|https?:\/\/ipc\.localhost)\/plugin%3Adialog%7C(open|save)\b/,
    );
    if (m && answers[m[1]].length) {
      const list = answers[m[1]];
      console.log(
        'PARITY-IPC ' + JSON.stringify({ cmd: `plugin:dialog|${m[1]}`, ok: true, error: null }),
      );
      return new Response(JSON.stringify(list[Math.min(n[m[1]]++, list.length - 1)]), {
        headers: { 'Tauri-Response': 'ok', 'Content-Type': 'application/json' },
      });
    }
    return fetch0.call(this, input, init);
  };
};
