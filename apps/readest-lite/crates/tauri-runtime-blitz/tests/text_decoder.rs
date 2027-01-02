//! `TextDecoder` and `TextDecoderStream` in web.js, on bytes that arrive in pieces. X-Ray's reply
//! is streamed, and the AI SDK reads it through a `TextDecoderStream`; Lite had none, so Update
//! X-Ray failed with "Failed to process successful response" (#10284). Expected values are
//! Chromium's.

use blitz_dom::DocumentConfig;
use blitz_qjs_script::QjsDocument;

fn run(script: &str) -> Vec<String> {
    let mut doc = QjsDocument::from_html("<html><body></body></html>", DocumentConfig::default());
    doc.eval(
        include_str!("../../../vendor/web-streams-polyfill/polyfill.es2018.min.js"),
        "streams.js",
    );
    // webview.rs decodes with `String::from_utf8_lossy`; here bytes that aren't UTF-8 are one U+FFFD.
    doc.eval(
        "globalThis.__tauri = {
          storageLoad() {}, sessionLoad() {},
          utf8Decode(buf) {
            const hex = [...new Uint8Array(buf)].map((b) => '%' + b.toString(16).padStart(2, '0'));
            try {
              return decodeURIComponent(hex.join(''));
            } catch {
              return '\u{fffd}';
            }
          },
        };",
        "stub",
    );
    doc.eval(include_str!("../src/web.js"), "web.js");
    doc.eval(
        // "é“漢😀!": characters of 2, 3, 3 and 4 bytes, and one of 1
        "const text = 'é“漢😀!';
        const bytes = new Uint8Array([
          0xc3, 0xa9, 0xe2, 0x80, 0x9c, 0xe6, 0xbc, 0xa2, 0xf0, 0x9f, 0x98, 0x80, 0x21]);
        const pieces = (n) => {
          const out = [];
          for (let i = 0; i < bytes.length; i += n) out.push(bytes.subarray(i, i + n));
          return out;
        };",
        "bytes",
    );
    doc.eval(script, "test");
    doc.run_jobs();
    assert_eq!(doc.take_js_errors(), Vec::<String>::new());
    doc.take_messages()
        .into_iter()
        .filter_map(|m| m.strip_prefix("log: ").map(str::to_owned))
        .collect()
}

#[test]
fn a_character_split_between_two_pieces_is_read_whole() {
    let logs = run("for (const n of [1, 2, 3, 4, 5, 13]) {
          const d = new TextDecoder();
          let s = '';
          for (const p of pieces(n)) s += d.decode(p, { stream: true });
          s += d.decode();
          console.log(n, s === text ? 'whole' : s);
        }
        const d = new TextDecoder();
        console.log(d.decode(bytes) === text, d.decode(bytes.buffer) === text, d.decode() === '');
        // one that never ends, and the decoder used again
        console.log(d.decode(bytes.subarray(0, 4), { stream: true }) + '|' + d.decode() + '|' + d.decode(bytes.subarray(0, 2)));");
    assert_eq!(
        logs,
        [
            "1 whole",
            "2 whole",
            "3 whole",
            "4 whole",
            "5 whole",
            "13 whole",
            "true true true",
            "é|\u{fffd}|é"
        ]
    );
}

#[test]
fn a_streamed_reply_is_read_as_text() {
    let logs = run("const read = async (chunks) => {
          const stream = new ReadableStream({
            start(c) {
              for (const p of chunks) c.enqueue(p);
              c.close();
            },
          }).pipeThrough(new TextDecoderStream());
          const out = [];
          const reader = stream.getReader();
          for (let r = await reader.read(); !r.done; r = await reader.read()) out.push(r.value);
          return out;
        };
        (async () => {
          for (const n of [1, 3, 13]) {
            const out = await read(pieces(n));
            console.log(n, out.join('') === text, out.every((s) => s.length > 0));
          }
          console.log((await read([bytes.subarray(0, 3)])).join('|'));
        })();");
    assert_eq!(
        logs,
        ["1 true true", "3 true true", "13 true true", "é|\u{fffd}"]
    );
}
