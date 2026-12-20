import { readFileSync, writeFileSync } from 'node:fs';
import cpx from 'cpx2';
import postcss from 'postcss';
import nested from 'postcss-nested';

const foliate = '../../packages/foliate-js';
const dist = `${foliate}/node_modules/pdfjs-dist`;
const dest = 'public/vendor/pdfjs';

cpx.copySync(`${dist}/legacy/build/pdf.worker.min.mjs`, dest);
cpx.copySync(`${dist}/wasm/*`, dest);
cpx.copySync(`${dist}/{cmaps,standard_fonts}/*`, dest);

const processor = postcss([nested()]);
for (const file of ['annotation_layer_builder.css', 'text_layer_builder.css']) {
  const from = `${foliate}/vendor/pdfjs/${file}`;
  const result = await processor.process(readFileSync(from, 'utf8'), { from, map: false });
  writeFileSync(`${dest}/${file}`, result.css);
}
