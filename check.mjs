import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const dir='.tmp/test-'+Date.now();
mkdirSync(dir,{recursive:true});
console.log(dir);
const browser=await chromium.launch({channel:'msedge',headless:true});
const context=await browser.newContext({offline:true,acceptDownloads:true,viewport:{width:1440,height:900}});
const page=await context.newPage();
page.setDefaultTimeout(10000);
const network=[],errors=[];
context.on('request',r=>{if(/^https?:/.test(r.url())) network.push(r.url())});
page.on('pageerror',e=>{console.error(e);errors.push(e.name)});
page.on('console',m=>console.log(m.type(),m.text().slice(0,180)));
const input=page.locator('#picker');
const click=selector=>page.locator(selector).click();
const capture=name=>page.screenshot({path:dir+'/'+name+'.png',fullPage:true});
const file=(buffer,name='测试.pdf')=>({name,mimeType:'application/pdf',buffer:Buffer.from(buffer)});
try {
  await page.setContent('<meta charset="utf-8"><h1>轻页转换测试</h1><p>中文合同 &amp; English 2026</p><p style="break-before:page">第二页</p>');
  const pdf=await page.pdf({format:'A4'});
  const img=await page.evaluate(()=>{
    const c=document.createElement('canvas');c.width=1500;c.height=2000;
    const ctx=c.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,1500,2000);
    ctx.fillStyle='black';ctx.font='54px "Microsoft YaHei"';
    ctx.fillText('中文文档测试',120,200);
    ctx.fillText('OFFLINE TEST 2026',120,310);
    return c.toDataURL();
  });
  const source=await PDFDocument.create();
  const png=await source.embedPng(img);
  source.addPage([600,800]).drawImage(png,{x:0,y:0,width:600,height:800});
  const scan=await source.save();
  const multi=await PDFDocument.create();
  const first=multi.addPage([595,842]);
  first.drawText('Photo on first page',{x:50,y:730,size:18});
  first.drawImage(await multi.embedPng(img),{x:80,y:350,width:210,height:280});
  multi.addPage([595,842]);
  const extra=await multi.save();
  writeFileSync(dir+'/text.pdf',pdf);
  writeFileSync(dir+'/scan.pdf',scan);
  await page.goto(pathToFileURL(resolve(process.env.HTML || 'index.html')).href);
  await capture('home');
  await page.setViewportSize({width:390,height:844});
  await capture('mobile');
  await page.setViewportSize({width:1280,height:800});
  assert.equal(await page.locator('#choose').isEnabled(),true);
  await input.setInputFiles([file('invalid','bad.pdf'),file(pdf)]);
  await page.waitForFunction(()=>!document.querySelector('#start').disabled && document.querySelector('#message').textContent.includes('bad.pdf'));
  assert.equal(await page.locator('.row').count(),1);
  await click('.filename');
  await page.waitForSelector('#paper canvas');
  await click('#next');
  await page.waitForSelector('#paper canvas');
  await click('#preview .head button');
  await page.fill('.range input','2-1');
  await click('#start');
  assert.match(await page.innerText('#message'),/页码不正确/);
  await page.fill('.range input','1,1');
  await click('#start');
  async function getDownload(prefix='') {
    const event=page.waitForEvent('download',{timeout:30000});
    await click('#download');
    const download=await event;
    const path=dir+'/'+prefix+download.suggestedFilename();
    await download.saveAs(path);
    return JSZip.loadAsync(readFileSync(path));
  }
  // Repeat the automatic download manually to exercise both controls.
  const single=await getDownload();
  const xml=await single.file('word/document.xml').async('text');
  console.log(xml.match(/<w:t .*?<\/w:t>/g));
  assert.match(xml,/中文合同/);assert.doesNotMatch(xml,/第二页/);
  await input.setInputFiles([file(scan),file(extra,'图片.pdf')]);
  await page.waitForFunction(()=>document.querySelectorAll('.row').length===3 && !document.querySelector('#start').disabled);
  await page.locator('.range input').first().fill('');
  await capture('queue');
  const incoming=page.waitForEvent('download',{timeout:60000});
  await click('#start');
  await page.waitForFunction(()=>!document.querySelector('#start').disabled,null,{timeout:60000});
  console.log(await page.innerText('#queue'));
  await capture('result');
  const dl=await incoming;
  assert.match(dl.suggestedFilename(),/zip$/);
  const zip=await JSZip.loadAsync(await dl.createReadStream().then(async stream=>{
    const chunks=[];for await (const chunk of stream) chunks.push(chunk);return Buffer.concat(chunks);
  }));
  assert.deepEqual(Object.keys(zip.files),['测试.docx','测试 (2).docx','图片.docx']);
  for(const [i,name] of Object.keys(zip.files).entries()){
    const doc=await zip.file(name).async('nodebuffer');
    writeFileSync(dir+'/'+i+'.docx',doc);
    const part=await JSZip.loadAsync(doc);
    const xml=await part.file('word/document.xml').async('text');
    console.log(name,xml.match(/<w:t .*?<\/w:t>/g));
    if (i===0) {assert.match(xml,/pageBreakBefore/);assert.match(xml,/第二页/)}
    if (i===1) {assert.match(xml,/2026/);assert.match(xml,/中文/)}
    if (i===2) assert.equal(Object.keys(part.files).filter(k=>k.endsWith('.jpg')).length,2);
  }
  await page.locator('.link').first().click();
  await click('#next');
  assert.match(await page.innerText('#paper'),/第二页/);
  await click('#preview .head button');
  await click('#fresh');
  await page.waitForSelector('#empty');

  // With unequal page counts the last PDF must not limit earlier documents.
  const long=file(pdf,'两页.pdf'), short=file(scan,'扫描.pdf');
  for (const pair of [[long,short],[short,long]]) {
    await input.setInputFiles(pair);
    await page.waitForSelector('.row:nth-child(2)');
    await page.uncheck('#auto');
    await click('#start');
    await page.waitForSelector('#download',{timeout:30000});
    const batch=await getDownload(pair[0]===long?'long-first-':'short-first-');
    const expected=pair.map(f=>f.name.replace('.pdf','.docx'));
    assert.deepEqual(Object.keys(batch.files),expected);
    for (const name of expected) {
      const doc=await JSZip.loadAsync(await batch.file(name).async('nodebuffer'));
      const body=await doc.file('word/document.xml').async('text');
      if (name==='两页.docx') {
        assert.match(body,/中文合同/);
        assert.match(body,/第二页/);
        assert.equal(body.match(/<w:pageBreakBefore\/>/g)?.length,1);
      } else assert.match(body,/2026/);
    }
    assert.ok(await page.isHidden('#message'));
    await page.getByRole('button',{name:'两页.pdf',exact:true}).click();
    await page.waitForSelector('#paper canvas');
    await click('#next');
    await page.waitForSelector('#paper canvas');
    assert.equal(await page.innerText('.nav span'),'2 / 2');
    await click('#preview .head button');
    await click('#fresh');
  }
  await input.setInputFiles(file(pdf));
  await page.waitForSelector('.filename');
  assert.deepEqual(network,[]);
  assert.deepEqual(errors,[]);
  console.log('PASS offline conversions');
} finally {await browser.close()}
