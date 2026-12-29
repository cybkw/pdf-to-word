import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';

// Uncompressed PDF comments give each page a distinct, predictable byte range.
const doc=await PDFDocument.create();
const padding='%'+'.'.repeat(640*1024)+'\n';
for (let i=1;i<=9;i++) {
  const sheet=doc.addPage();
  sheet.node.addContentStream(doc.context.register(doc.context.stream(padding)));
  sheet.drawText('Sheet-'+i,{x:60,y:720});
}
const buffer=Buffer.from(await doc.save());
const browser=await chromium.launch({channel:'msedge'});
try {
  const page=await browser.newPage({offline:true,acceptDownloads:true});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if (/^https?:/.test(r.url())) errors.push(r.url())});
  await page.goto(pathToFileURL(process.env.HTML || 'index.html').href);
  await page.evaluate(()=>{
    const active=new Set(),slice=File.prototype.slice;
    const stats=window.readStats={bytes:[0,0],failed:false,peak:0,workers:0};
    window.Worker=class extends Worker {
      constructor(...args) {
        super(...args);
        active.add(this);
        stats.peak=Math.max(stats.peak,stats.workers=active.size);
      }
      terminate() {
        active.delete(this);
        stats.workers=active.size;
        super.terminate();
      }
    };
    File.prototype.arrayBuffer=async()=>{throw Error('Unexpected whole-file read')};
    File.prototype.slice=function(begin,end) {
      const piece=slice.call(this,begin,end),first=this.name==='A.pdf';
      stats.bytes[first?0:1]+=piece.size;
      // Fail the first document after opening, while decoding the selected page.
      if (first && !stats.failed && begin>this.size/4 && begin<this.size*3/4) {
        stats.failed=true;
        piece.arrayBuffer=async()=>{throw Error('Simulated range failure')};
      }
      return piece;
    };
  });
  const stats=()=>page.evaluate(()=>window.readStats);
  await page.setInputFiles('#picker',['A.pdf','B.pdf'].map(name=>({name,mimeType:'application/pdf',buffer})));
  const ranges=page.locator('#list .range input');
  await ranges.nth(0).fill('5');
  await ranges.nth(1).fill('6');
  await page.uncheck('#auto');
  const initial=await stats();
  assert.equal(initial.failed,false);
  assert.ok(initial.bytes.every(n=>n>0 && n<buffer.length/4));
  await page.click('#start');
  await page.waitForSelector('.row[data-state="failed"] + .row[data-state="done"]');
  const partial=await stats();
  assert.ok(partial.failed);
  assert.ok(partial.bytes[1]>initial.bytes[1] && partial.bytes[1]<buffer.length);
  await page.click('.row[data-state="failed"] .retry-job');
  await page.waitForSelector('.row[data-state="done"] + .row[data-state="done"]');
  const retried=await stats();
  assert.equal(retried.bytes[1],partial.bytes[1]);
  assert.ok(retried.bytes[0]>partial.bytes[0] && retried.bytes[0]-partial.bytes[0]<buffer.length);
  assert.equal(retried.peak,1);
  await page.waitForFunction(()=>window.readStats.workers===0);
  const [download]=await Promise.all([page.waitForEvent('download'),page.click('#download')]);
  const zip=await JSZip.loadAsync(readFileSync(await download.path()),{checkCRC32:true});
  for (const [name,n] of [['A.docx',5],['B.docx',6]]) {
    const word=await JSZip.loadAsync(await zip.file(name).async('nodebuffer'),{checkCRC32:true});
    const xml=await word.file('word/document.xml').async('text');
    assert.deepEqual(xml.match(/Sheet-\d+/g),['Sheet-'+n]);
  }
  // A released PDF can be reopened on demand for the original-page preview.
  await page.locator('.filename').first().click();
  await page.waitForSelector('#paper canvas');
  assert.equal((await stats()).workers,1);
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>!document.querySelector('#next').onclick);
  await page.click('#fresh');
  await page.waitForFunction(()=>window.readStats.workers===0);
  assert.deepEqual(errors,[]);
  console.log('PASS offline range reads, failure recovery, worker cleanup, DOCX pages',
    {size:buffer.length,initial:initial.bytes,selected:retried.bytes[0]-partial.bytes[0]});
} finally {await browser.close()}
