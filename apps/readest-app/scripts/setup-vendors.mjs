import { appendFileSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import cpx from 'cpx2';
import './setup-pdfjs.mjs';

cpx.copySync(
  'node_modules/onnxruntime-web/dist/{ort.{wasm,webgpu}.bundle.min.mjs,ort-wasm-simd-threaded{,.asyncify}.{mjs,wasm}}',
  'public/vendor/onnxruntime',
);
const licenses = 'public/vendor/licenses';
cpx.copySync('vendor-notices/*.{md,txt}', licenses);
// The web package omits the upstream notices. Keep offline builds self contained.
const notices = 'ONNXRUNTIME-ThirdPartyNotices.txt';
writeFileSync(`${licenses}/${notices}`, gunzipSync(readFileSync(`vendor-notices/${notices}.gz`)));

const source = 'node_modules/tesseract.js-core';
const target = 'public/vendor/tesseract';
mkdirSync(`${target}/core`, { recursive: true });
mkdirSync(`${target}/dist`, { recursive: true });
copyFileSync(`${source}/LICENSE`, `${target}/core/LICENSE`);
for (const file of ['LICENSE.md', 'dist/worker.min.js', 'dist/worker.min.js.LICENSE.txt']) {
  copyFileSync(`node_modules/tesseract.js/${file}`, `${target}/${file}`);
}

// Tesseract.js 7 doesn't await core initialization. Report a rejected WASM load
// like any other failed job and close workers that never reached the caller.
appendFileSync(`${target}/dist/worker.min.js`, `
const send = self.postMessage.bind(self);
let loading;
self.postMessage = message => {
  const { action, status } = message;
  if (action === 'load') loading = status === 'progress' ? message : null;
  // Readest never reinitializes a worker. Don't send the models back after loading.
  if (action === 'loadLanguage' && status === 'resolve')
    for (const language of message.data) language.data = undefined;
  // Only line text, confidence and geometry cross into the reader.
  if (action === 'recognize' && status === 'resolve')
    for (const block of message.data.blocks ?? [])
      for (const paragraph of block.paragraphs ?? [])
        for (const line of paragraph.lines ?? []) delete line.words;
  send(message);
  if (status === 'reject' && ['load', 'loadLanguage', 'initialize'].includes(action)) self.close();
};
self.addEventListener('unhandledrejection', event => {
  if (!loading) return;
  event.preventDefault();
  self.postMessage({ ...loading, status: 'reject', data: String(event.reason) });
});
`);

// The core resolves its binary relative to the worker. A blob has no base URL.
for (const flavor of ['', '-simd', '-relaxedsimd']) {
  const name = `tesseract-core${flavor}-lstm`;
  const script = `${target}/core/${name}.wasm.js`;
  copyFileSync(`${source}/${name}.wasm`, `${target}/dist/${name}.wasm`);
  copyFileSync(`${source}/${name}.js`, script);
  appendFileSync(script, `
if (self.location.protocol === 'blob:') {
  const init = TesseractCore;
  self.TesseractCore = options => init({ ...options, locateFile: file => self.origin + '/vendor/tesseract/dist/' + file });
}
`);
}
