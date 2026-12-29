import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';

const dir='.tmp/queue-'+Date.now();
mkdirSync(dir,{recursive:true});
console.log(dir);
const browser=await chromium.launch({channel:'msedge'});
const page=await browser.newPage({offline:true,acceptDownloads:true,viewport:{width:1280,height:900}});
page.setDefaultTimeout(10000);
const errors=[],downloads=[];
page.on('request',r=>{if (/^https?:/.test(r.url())) errors.push(r.url())});
page.on('pageerror',e=>errors.push(e.message));
page.on('download',d=>downloads.push(d.suggestedFilename()));
const row=i=>page.locator('#list .row').nth(i);
const click=selector=>page.locator(selector).click();
const calls=()=>page.evaluate(()=>window.testCalls);
const state=(i,value)=>page.waitForFunction(([i,value])=>
  document.querySelectorAll('#list .row')[i]?.dataset.state===value,[i,value]);
const ready=()=>page.waitForFunction(()=>!document.querySelector('#start').disabled &&
  document.querySelectorAll('#list .row').length===3);
const gate=()=>page.waitForFunction(()=>typeof window.releasePage==='function');
const release=()=>page.evaluate(()=>{window.releasePage();delete window.releasePage});

async function file(name,marker,count=1) {
  const doc=await PDFDocument.create();
  for (let n=1;n<=count;n++) doc.addPage().drawText(marker+'-'+n,{x:50,y:700});
  return {name:name+'.pdf',mimeType:'application/pdf',buffer:Buffer.from(await doc.save())};
}
async function setup(files,waitAt,failAt=0) {
  await page.goto(pathToFileURL(process.env.HTML || 'index.html').href);
  // Hold a specific page until the UI action finishes, independent of machine speed.
  await page.evaluate(({waitAt,failAt})=>{
    const extract=window.extract;
    window.testCalls=[];
    window.extract=async (pdfPage,...args)=>{
      const n=window.testCalls.push(pdfPage.pageNumber);
      if (waitAt.includes(n)) await new Promise(resolve=>{window.releasePage=resolve});
      if (n===failAt) throw new Error('Test conversion failure');
      return extract(pdfPage,...args);
    };
  },{waitAt,failAt});
  await page.setInputFiles('#picker',files);
  await ready();
}
async function save(button,name) {
  const [download]=await Promise.all([page.waitForEvent('download'),button.click()]);
  await download.saveAs(dir+'/'+name);
  return JSZip.loadAsync(readFileSync(dir+'/'+name),{checkCRC32:true});
}
async function verifyBatch(secondPages=[]) {
  const zip=await save(page.locator('#download'),'batch-'+secondPages.length+'.zip');
  const expected={'同名.docx':['Alpha-1']};
  if (secondPages.length) expected['同名 (2).docx']=secondPages;
  expected['末尾.docx']=['Gamma-1'];
  assert.deepEqual(Object.keys(zip.files),Object.keys(expected));
  for (const [name,pages] of Object.entries(expected)) {
    const doc=await JSZip.loadAsync(await zip.file(name).async('nodebuffer'),{checkCRC32:true});
    const xml=await doc.file('word/document.xml').async('text');
    assert.deepEqual(xml.match(/(?:Alpha|Beta|Gamma)-\d+/g),pages);
    assert.equal(xml.match(/<w:pageBreakBefore\/>/g)?.length || 0,pages.length-1);
  }
}
async function cancelPacking() {
  // Pause the actual ZIP stream after its first chunk, once only.
  await page.evaluate(()=>{
    const read=FileReader.prototype.readAsArrayBuffer;
    window.archiveReads=0;
    FileReader.prototype.readAsArrayBuffer=function(blob) {
      window.archiveReads++;
      return read.call(this,blob);
    };
    const pack=window.zipBlob;
    window.zipBlob=(zip,...args)=>{
      window.zipBlob=pack;
      const generate=zip.generateInternalStream.bind(zip);
      zip.generateInternalStream=options=>{
        const stream=generate(options);
        let first=true;
        stream.on('data',()=>{
          if (!first) return;
          first=false;
          stream.pause();
          window.resumeZip=()=>stream.resume();
        });
        return stream;
      };
      return pack(zip,...args);
    };
  });
  await click('#download');
  await page.waitForFunction(()=>typeof window.resumeZip==='function');
  assert.equal(await page.evaluate(()=>window.archiveReads),1,'Read only the first Word file before cancellation');
  await click('#cancel');
  await page.evaluate(()=>{window.resumeZip();delete window.resumeZip});
  await ready();
  assert.equal(await page.evaluate(()=>window.archiveReads),1,'Cancellation must skip later files');
  assert.match(await page.locator('#message').innerText(),/已取消打包/);
  for (const i of [0,1,2]) await state(i,'done');
}
async function narrow(name) {
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Horizontal overflow');
  await page.screenshot({path:dir+'/'+name+'.png',fullPage:true});
  await page.setViewportSize({width:1280,height:900});
}

try {
  const files=[await file('同名','Alpha'),await file('同名','Beta',3),await file('末尾','Gamma')];
  await setup(files,[2,3]);
  await page.check('#auto');
  await click('#start');
  await gate();
  await state(0,'done');
  await state(1,'running');
  await state(2,'queued');
  await click('#pause');
  await release();
  await state(1,'paused');
  await narrow('paused');
  assert.deepEqual(await calls(),[1,1]);
  await click('#pause');
  await gate();
  assert.deepEqual(await calls(),[1,1,2]);
  await click('#pause');
  await release();
  await state(1,'paused');
  await click('#cancel');
  await state(1,'cancelled');
  await state(2,'cancelled');
  await ready();
  await state(0,'done');
  assert.deepEqual(await calls(),[1,1,2]);
  const saved=await save(row(0).locator('.save-job'),'first.docx');
  assert.match(await saved.file('word/document.xml').async('text'),/Alpha-1/);
  assert.deepEqual(downloads,['同名.docx'],'Cancelling must not auto-download partial results');

  await setup(files,[1],2);
  await page.uncheck('#auto');
  await click('#start');
  await gate();
  await row(1).locator('.cancel-job').click();
  await state(1,'cancelled');
  await release();
  await state(0,'done');
  await state(2,'failed');
  await ready();
  await page.screenshot({path:dir+'/partial.png',fullPage:true});
  assert.deepEqual(await calls(),[1,1]);
  await page.check('#auto');
  for (const i of [2,1]) {
    await row(i).locator('.retry-job').click();
    await state(i,'done');
    await ready();
  }
  await narrow('done');
  assert.deepEqual(await calls(),[1,1,1,1,2,3]);
  assert.deepEqual(downloads,['同名.docx'],'A single retry must not auto-download a new batch');
  await page.uncheck('#auto');
  await cancelPacking();
  const afterCancel=await save(row(2).locator('.save-job'),'after-cancel.docx');
  assert.match(await afterCancel.file('word/document.xml').async('text'),/Gamma-1/);
  assert.deepEqual(downloads,['同名.docx','末尾.docx'],'A cancelled ZIP must not download');
  await verifyBatch(['Beta-1','Beta-2','Beta-3']);
  await row(1).locator('.range input').fill('2');
  await click('#start');
  await state(1,'done');
  await ready();
  assert.deepEqual(await calls(),[1,1,1,1,2,3,2],'Only the changed document should be processed');
  await verifyBatch(['Beta-2']);

  // Exercise the ZIP32 limit without allocating a multi-gigabyte buffer.
  await page.evaluate(()=>{
    const pack=window.zipBlob;
    window.zipBlob=(zip,options,progress,files)=>{
      window.zipBlob=pack;
      files.set('large.docx',{size:0xffffffff});
      return pack(zip,options,progress,files);
    };
  });
  await click('#download');
  await ready();
  assert.match(await page.innerText('#message'),/超过 ZIP 容量/);
  for (const i of [0,1,2]) await state(i,'done');

  await setup(files,[2]);
  await page.uncheck('#auto');
  await click('#start');
  await gate();
  await state(0,'done');
  await state(1,'running');
  await state(2,'queued');
  const early=await save(row(0).locator('.save-job'),'while-running.docx');
  assert.match(await early.file('word/document.xml').async('text'),/Alpha-1/);
  await row(1).locator('.cancel-job').click();
  await release();
  await state(1,'cancelled');
  await state(2,'done');
  await ready();
  assert.deepEqual(await calls(),[1,1,1],'Cancelling a running file should skip its remaining pages');
  await verifyBatch();
  assert.deepEqual(errors,[]);
  console.log('PASS offline queue controls, selective retry, downloads and mobile layout');
} finally {await browser.close()}
