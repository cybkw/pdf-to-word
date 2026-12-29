import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { chromium } from 'playwright-core';

const dir = '.tmp/modes-' + Date.now();
mkdirSync(dir, {recursive:true});
console.log(dir);
const browser = await chromium.launch({channel:'msedge'});
const page = await browser.newPage({offline:true, acceptDownloads:true, viewport:{width:1280,height:900}});
const network = [], errors = [];
page.on('request', r => { if (/^https?:|\/ocr\.js$/.test(r.url())) network.push(r.url()); });
page.on('pageerror', e => errors.push(e.message));
const zh = '项目组每周整理测试记录并核对数据来源，保留每一份样本的处理过程，方便后续人员重新检查转换结果并补充必要的说明。';
const en = 'The review team keeps the original files in a separate folder so that another editor can compare the exported document with each source page and confirm the result.';

async function sample() {
  await page.setContent('<meta charset="utf-8"><style>@page{size:A4;margin:42pt}body{margin:0;font:12pt/18pt Arial,"Microsoft YaHei";-webkit-print-color-adjust:exact}h1{font:bold 21pt Arial;color:#2457c5;text-align:center}</style>'+
    '<h1>Quarterly Review</h1><p>'+zh+'</p><p>'+en+'</p>1. 核对原件<br>2. 完成存档'+
    '<p>费用 <span style="color:#ad3951">320</span> 元，<i>draft</i></p>'+
    '<style>table{border-collapse:collapse}td{border:1px solid #333;padding:6px 18px}</style>'+
    '<table><tr><td>部门</td><td>金额</td></tr><tr><td>设计组</td><td>320</td></tr></table>');
  const pdf = await PDFDocument.load(await page.pdf({preferCSSPageSize:true,printBackground:true}));
  assert.equal(pdf.getPageCount(),1);
  const sheet = pdf.addPage([800,560]);
  const line = (x,y,u,v) => sheet.drawLine({start:{x,y},end:{x:u,y:v},thickness:1});
  for (const top of [480,260]) {
    // The second grid is missing part of an interior border. It must stay plain text.
    for (const x of [60,250,540,740]) line(x,top,x,top-(top===260 && x===250 ? 55 : 120));
    for (const y of [top,top-40,top-80,top-120]) line(60,y,740,y);
    const rows = [[top===480?'Item':'Broken','Owner','Count'],['Desk','Alex','12'],['Lamp','','5']];
    rows.forEach((row,i)=>row.forEach((text,j)=>{
      if (text) sheet.drawText(text,{x:[72,262,552][j],y:top-26-i*40,size:13});
    }));
  }
  pdf.addPage([595,842]); // Original-image mode must skip OCR even on a blank page.
  const path = dir+'/sample.pdf';
  writeFileSync(path,await pdf.save());
  return path;
}

async function convert(mode) {
  if (mode!=='smart') {
    await page.locator('label:has(input[name="mode"][value="'+mode+'"])').click();
    assert.ok(await page.isHidden('#download'));
    assert.ok(await page.isVisible('#start'));
  }
  assert.ok(await page.isChecked('input[name="mode"][value="'+mode+'"]'));
  if (mode==='image') await page.fill('.range input','');
  await page.click('#start');
  await page.waitForSelector('#download');
  const [dl] = await Promise.all([page.waitForEvent('download'),page.click('#download')]);
  const path = dir+'/'+mode+'.docx';
  await dl.saveAs(path);
  await page.screenshot({path:dir+'/'+mode+'.png',fullPage:true});
  const zip = await JSZip.loadAsync(readFileSync(path),{checkCRC32:true});
  const xml = await zip.file('word/document.xml').async('text');
  const data = await page.evaluate(source=>{
    const doc = new DOMParser().parseFromString(source,'application/xml');
    if (doc.querySelector('parsererror')) throw Error('Invalid document.xml');
    const nodes = (root,name)=>[...root.getElementsByTagName('w:'+name)];
    const text = root=>nodes(root,'t').map(t=>t.textContent).join('').trim();
    return {
      paragraphs:nodes(doc,'p').map(text),
      tables:nodes(doc,'tbl').map(tbl=>nodes(tbl,'tr').map(row=>nodes(row,'tc').map(text))),
      styled:nodes(doc,'r').some(r=>text(r).includes('Quarterly') && nodes(r,'b').length &&
        nodes(r,'color').some(c=>/^2457c5$/i.test(c.getAttribute('w:val')))),
      inline:nodes(doc,'r').some(r=>text(r)==='320' &&
        nodes(r,'color').some(c=>/^ad3951$/i.test(c.getAttribute('w:val')))),
      centered:nodes(doc,'p').some(p=>text(p)==='Quarterly Review' &&
        nodes(p,'jc').some(c=>c.getAttribute('w:val')==='center')),
      italic:nodes(doc,'r').some(r=>text(r)==='draft' && nodes(r,'i').length),
      tabStops:nodes(doc,'tabs').length,
      sizes:nodes(doc,'pgSz').map(s=>Number(s.getAttribute('w:w'))>Number(s.getAttribute('w:h'))),
      pictures:nodes(doc,'drawing').length
    };
  },xml);
  console.log(mode,data);
  if (mode==='image') {
    assert.equal(data.pictures,3);
    assert.equal(Object.keys(zip.files).filter(n=>/^word\/media\/.*\.jpg$/.test(n)).length,3);
    assert.deepEqual(data.sizes,[false,true,false]);
    assert.ok(data.paragraphs.every(t=>!t));
  } else {
    assert.equal(data.styled,mode==='smart','Expected blue bold title in smart mode');
    assert.equal(data.centered,mode==='smart');
    assert.equal(data.inline,mode==='smart');
    assert.ok(data.italic);
    assert.equal(data.tabStops,3);
    for (const t of [zh,en,'1. 核对原件','2. 完成存档']) assert.ok(data.paragraphs.includes(t),t);
    assert.deepEqual(data.tables,[
      [['部门','金额'],['设计组','320']],
      [['Item','Owner','Count'],['Desk','Alex','12'],['Lamp','','5']]
    ]);
    assert.ok(data.paragraphs.some(t=>t.includes('Broken')));
    assert.equal(data.paragraphs.filter(t=>t.includes('Item')).length,1);
  }
  await page.click('.row .link');
  if (mode==='image') await page.waitForSelector('#paper canvas');
  else assert.equal(await page.locator('#paper table td').nth(2).textContent(),'设计组');
  await page.click('#preview .head button');
}

try {
  const pdf = await sample();
  await page.goto(pathToFileURL(process.env.HTML || 'index.html').href);
  await page.setInputFiles('#picker',pdf);
  await page.setViewportSize({width:390,height:844});
  await page.waitForSelector('#modes');
  await page.screenshot({path:dir+'/mobile-modes.png',fullPage:true});
  assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
  await page.setViewportSize({width:1280,height:900});
  await page.uncheck('#auto');
  await page.fill('.range input','1-2');
  await page.click('.filename');
  await page.waitForSelector('#paper canvas');
  await page.click('#next');
  await page.waitForSelector('#paper canvas');
  await page.click('#preview .head button');
  for (const mode of ['smart','edit','image']) await convert(mode);
  assert.deepEqual(errors,[]);
  assert.deepEqual(network,[]);
  console.log('PASS offline conversion modes');
} finally { await browser.close(); }
