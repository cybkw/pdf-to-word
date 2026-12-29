import {readFileSync,writeFileSync} from 'node:fs';
import JSZip from 'jszip';
const zip=new JSZip();
for (const file of ['LICENSE','index.html','app.js','convert.js','paragraphs.js','tables.js','style.css','papers.svg',
  'assets/pdf.js','assets/zip.js','assets/ocr.js','assets/NOTICE.txt']) {
  zip.file(file,readFileSync(file));
}
writeFileSync('pdf-to-word-offline.zip',await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'}));
