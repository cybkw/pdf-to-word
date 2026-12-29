import { readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync } from 'node:fs';
import { transformSync } from 'esbuild';

mkdirSync('assets', { recursive: true });
const read = file => readFileSync('node_modules/' + file, 'utf8');
const encode = file => readFileSync('node_modules/' + file).toString('base64');
const pdf = 'pdfjs-dist/';
const ocr = 'tesseract.js/dist/';
// Classic scripts and Blob workers keep file:// usable without a local server.
const result = transformSync(read(pdf + 'build/pdf.mjs'), {
  format: 'iife', globalName: 'pdfjsLib', minify: true,
  define: { 'import.meta.url': 'location.href' }
});
const data = {};
const notices = ['pdfjs-dist/LICENSE','tesseract.js/LICENSE.md','tesseract.js-core/LICENSE',
  'jszip/LICENSE.markdown',ocr+'tesseract.min.js.LICENSE.txt',ocr+'worker.min.js.LICENSE.txt'];
for (const folder of ['cmaps','standard_fonts','wasm']) {
  const dir = pdf + folder + '/';
  for (const name of readdirSync('node_modules/' + dir)) {
    if (name.startsWith('LICENSE')) notices.push(dir + name);
    else if (!name.endsWith('.js')) data[name] = encode(dir + name);
  }
}
writeFileSync('assets/pdf.js', result.code + '\nconst pdfFiles=' + JSON.stringify(data)
  + ';\nconst pdfSource=' + JSON.stringify(transformSync(read(pdf + 'build/pdf.worker.mjs'), {
    format:'iife', minify:true, define:{'import.meta.url':'location.href'}
  }).code) + ';');
copyFileSync('node_modules/jszip/dist/jszip.min.js', 'assets/zip.js');
const models = {};
for (const lang of ['chi_sim','eng']) {
  models[lang] = encode('@tesseract.js-data/'+lang+'/4.0.0_best_int/'+lang+'.traineddata.gz');
}
// Tesseract 6 expects model objects for loading, then language codes for initialization.
const worker = `self.addEventListener('message', ({data}) => {
  if (data.action === 'initialize') data.payload.langs = data.payload.langs.map(l => l.code);
});\n` + read('tesseract.js-core/tesseract-core-simd-lstm.wasm.js')+'\n;\n'+read(ocr+'worker.min.js');
writeFileSync('assets/ocr.js', read(ocr+'tesseract.min.js')+'\n;window.ocrPack='+
  JSON.stringify({ models, worker })+';');
writeFileSync('assets/NOTICE.txt', 'PDF.js, Tesseract.js, Tesseract Core, chi_sim and eng trained data (Apache 2.0), JSZip (MIT)\n'+
  notices.map(file => '\n--- '+file+' ---\n'+read(file)).join('\n'));
