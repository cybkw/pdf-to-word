'use strict';
const binary = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
const workerURL = code => URL.createObjectURL(new Blob([code], {type:'text/javascript'}));
class LocalFiles {
  async fetch({filename, name}) {
    if (name) return {cMapData:binary(pdfFiles[name + '.bcmap']), isCompressed:true};
    return binary(pdfFiles[filename]);
  }
}
async function openPdf(file, ask) {
  const range = isLargePdf(file) ? new pdfjsLib.PDFDataRangeTransport(file.size, null) : null;
  const source = range
    ? {range, rangeChunkSize:256*1024, disableAutoFetch:true, disableStream:true}
    : {data:file instanceof Uint8Array ? file : new Uint8Array(await file.arrayBuffer())};
  // A failed range has no rejection callback in PDF.js. Keep its worker
  // isolated so we can terminate it without affecting other documents.
  const port = range ? pdfPort() : (pdfjsLib.GlobalWorkerOptions.workerPort ||= pdfPort());
  const worker = pdfjsLib.PDFWorker.create({port});
  const task = pdfjsLib.getDocument({...source, worker, isEvalSupported:false, useWorkerFetch:false,
    CMapReaderFactory:LocalFiles, StandardFontDataFactory:LocalFiles, WasmFactory:LocalFiles});
  task.onPassword = (provide, reason) => ask(reason === 2).then(value => {
    provide(value === null ? new Error('cancelled') : value);
  });
  if (!range) return task.promise.catch(async error => {await task.destroy(); throw error});

  const controller = new AbortController();
  const state = {signal:controller.signal, pending:0};
  pdfReads.set(task,state);
  async function dispose(error) {
    if (task.destroyed) return;
    range.abort();
    controller.abort(error);
    try {
      // PDF.js can wait indefinitely for a missing range during teardown.
      const done = task.destroy();
      if (error || state.pending) done.catch(()=>{});
      else await done;
    } finally {
      worker.destroy();
      port.terminate();
    }
  }
  range.abort = () => { file = null };
  range.requestDataRange = async (begin,end) => {
    if (!file) return;
    try {
      const data = await file.slice(begin,end).arrayBuffer();
      if (data.byteLength !== end-begin) throw Error('PDF 分片读取不完整');
      if (file) range.onDataRange(begin,new Uint8Array(data));
    } catch (error) {
      await dispose(error);
    }
  };
  try {
    const pdf = await withPdfRead(task,()=>task.promise);
    pdf.destroy = () => dispose();
    return pdf;
  } catch (error) {
    await dispose();
    throw error;
  }
}

function isLargePdf(file) {
  return file.size >= 2*1024*1024;
}
function pdfPort() {
  const url = workerURL(pdfSource);
  try {return new Worker(url)}
  finally {URL.revokeObjectURL(url)}
}
const pdfReads = new WeakMap();
async function withPdfRead(pdf, work) {
  const state = pdfReads.get(pdf.loadingTask || pdf);
  if (!state) return work();
  const {signal} = state;
  signal.throwIfAborted();
  const failure = Promise.withResolvers();
  const abort = () => failure.reject(signal.reason);
  signal.addEventListener('abort',abort);
  state.pending++;
  try {return await Promise.race([work(),failure.promise])}
  finally {
    state.pending--;
    signal.removeEventListener('abort',abort);
  }
}

function readPdfPage(pdf,number) {
  // PDF.js 5.4.624 checks a shared page limit synchronously in getPage().
  // Scope it to this document, restoring it before any async work can interleave.
  const mapper=pdfjsLib.PagesMapper?.instance;
  if (!mapper || mapper.pagesNumber===pdf.numPages) return pdf.getPage(number);
  const previous=mapper.pagesNumber;
  try {
    mapper.pagesNumber=pdf.numPages;
    return pdf.getPage(number);
  } finally {
    mapper.pagesNumber=previous;
  }
}

function pageNumbers(range, count) {
  if (!range.trim()) return Array.from({length:count},(_,i)=>i+1);
  const set = new Set();
  for (const part of range.split(/[,，]/)) {
    const match = part.trim().match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
    const a = Number(match?.[1]), b = Number(match?.[2] ?? a);
    if (!a || b<a || b>count) throw Error(`页码不正确，请填写 1 至 ${count} 之间的页码或范围`);
    for (let i=a;i<=b;i++) set.add(i);
  }
  return [...set].sort((a,b)=>a-b);
}
async function render(page, scale) {
  const size = page.getViewport({scale:1});
  scale = Math.min(scale, Math.sqrt(10000000/(size.width*size.height)), 6500/Math.max(size.width,size.height));
  const viewport = page.getViewport({scale});
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({canvasContext:canvas.getContext('2d'), viewport}).promise;
  return canvas;
}
let ocrWorker;
async function recognize(canvas) {
  if (!window.ocrPack) {
    await new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.onload=resolve;
      script.onerror=()=>reject(Error('缺少本地识别资源，请完整解压工具文件夹'));
      script.src='assets/ocr.js';
      document.head.append(script);
    });
  }
  if (!ocrWorker) {
    const url=workerURL(ocrPack.worker);
    try {
      const langs=Object.entries(ocrPack.models).map(([code,b64])=>({code,data:binary(b64)}));
      ocrWorker=await Tesseract.createWorker(langs,1,{workerPath:url, workerBlobURL:false,
        cacheMethod:'none',errorHandler:()=>{}});
      await ocrWorker.setParameters({tessedit_pageseg_mode:'3'});
    } finally {URL.revokeObjectURL(url)}
  }
  const {data}=await ocrWorker.recognize(canvas,{}, {text:true,blocks:true});
  const lines=[];
  let paraId=0;
  for (const block of data.blocks || []) for (const para of block.paragraphs) {
    paraId++;
    for (const line of para.lines) {
      const {x0,x1,y0,y1}=line.bbox;
      const text=line.text.trim().replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu,'');
      if (text) lines.push({text,x:x0,end:x1,y:y1,size:Math.max(10,(y1-y0)*1.1),paraId});
    }
  }
  if (!lines.length && data.text.trim()) {
    data.text.trim().split(/\n/).forEach((text,i)=>lines.push({text,x:0,y:50*i,size:36}));
  }
  return lines;
}

// TextContent can combine several paint operations into one string. Match
// glyphs in reading order so inline colour changes survive those joins.
function pageGraphics(list,view) {
  const ops=pdfjsLib.OPS, stack=[], boxes=[], spans=[];
  let matrix=view.transform, color, slanted=false, glyphs='';
  for (let i=0;i<list.fnArray.length;i++) {
    const op=list.fnArray[i],args=list.argsArray[i];
    if (op===ops.save || op===ops.paintFormXObjectBegin) {
      stack.push({matrix,color,slanted});
      if (op===ops.paintFormXObjectBegin && args[0]) matrix=pdfjsLib.Util.transform(matrix,args[0]);
    } else if (op===ops.restore || op===ops.paintFormXObjectEnd) {
      if (stack.length) ({matrix,color,slanted}=stack.pop());
    } else if (op===ops.transform) matrix=pdfjsLib.Util.transform(matrix,args);
    else if (op===ops.setFillRGBColor) color=/^#[0-9a-f]{6}$/i.test(args[0])?args[0].slice(1).toUpperCase():undefined;
    else if (op===ops.setFillColorN || op===ops.setFillTransparent) color=undefined;
    else if (op===ops.beginText) slanted=false;
    else if (op===ops.setTextMatrix) {
      const [a,b,c,d]=args[0];
      slanted=Math.abs(b)<.01 && Math.abs(c)>.12*Math.abs(d) && a!==0;
    } else if (op===ops.showText) {
      const text=args[0].map(g=>g?.unicode || '').join('').normalize('NFKC').replace(/\s/g,'');
      if (!text) continue;
      glyphs+=text;
      const last=spans.at(-1);
      if (last && last.color===color && last.slanted===slanted) last.end=glyphs.length;
      else spans.push({color,slanted,end:glyphs.length});
    } else if (op===ops.paintImageXObject || op===ops.paintInlineImageXObject) {
      const [a,b,c,d,e,f]=matrix;
      const x=Math.max(0,e+Math.min(0,a)+Math.min(0,c)), y=Math.max(0,f+Math.min(0,b)+Math.min(0,d));
      const w=Math.min(view.width-x,Math.abs(a)+Math.abs(c)),h=Math.min(view.height-y,Math.abs(b)+Math.abs(d));
      if (w>24 && h>24) boxes.push({x,y,w,h});
    }
  }

  let cursor=0, span=0;
  function styledRuns(text,style) {
    const normalized=text.normalize('NFKC');
    const key=normalized.replace(/\s/g,'');
    const offset=glyphs.slice(cursor,cursor+key.length+64).indexOf(key);
    if (offset<0 || !key) return [{...style,text}];
    cursor+=offset;
    // A single style normally covers the entire fragment. Only walk individual
    // characters if a style boundary or Unicode normalization requires it.
    if (!/^\s/.test(text)) while (spans[span]?.end<=cursor) span++;
    if (normalized===text && cursor+key.length<=spans[span]?.end) {
      const {color,slanted}=spans[span];
      cursor+=key.length;
      return [{...style,color,italic:style.italic || slanted,text}];
    }
    const runs=[];
    for (const c of text) {
      if (!/\s/u.test(c)) while (spans[span]?.end<=cursor) span++;
      const {color,slanted}=spans[span] || {};
      const italic=style.italic || slanted;
      const prev=runs.at(-1);
      if (prev && prev.color===color && prev.italic===italic) prev.text+=c;
      else runs.push({...style,color,italic,text:c});
      cursor+=c.normalize('NFKC').replace(/\s/g,'').length;
    }
    return runs;
  }
  return {boxes,styledRuns};
}

function fontStyle(font) {
  const name=(font?.name || '').replace(/^[A-Z]{6}\+/,'');
  const families=[
    [/yahei|微软雅黑/i,'Microsoft YaHei'],[/simsun|宋体/i,'宋体'],[/simhei|黑体/i,'黑体'],
    [/fangsong|仿宋/i,'仿宋'],[/kaiti|楷体/i,'楷体'],[/times|serif$/i,'Times New Roman'],
    [/courier|mono/i,'Courier New'],[/calibri/i,'Calibri'],[/arial|helvetica|sans/i,'Arial']
  ];
  return {font:families.find(([re])=>re.test(name))?.[1],
    bold:!!(font?.bold || font?.black || /bold|black|heavy|semibold|粗体/i.test(name)),
    italic:!!(font?.italic || /italic|oblique/i.test(name))};
}
function fragmentsOf(content,page,view,styledRuns) {
  const parts=[],styles=new Map();
  for (const it of content.items) {
    if (!it.str?.trim()) continue;
    const m=pdfjsLib.Util.transform(view.transform,it.transform);
    const size=Math.abs(m[3]) || Math.hypot(m[2],m[3]) || it.height || 11;
    if (!styles.has(it.fontName)) styles.set(it.fontName,fontStyle(
      page.commonObjs.has(it.fontName)?page.commonObjs.get(it.fontName):null));
    const style={...styles.get(it.fontName),size};
    parts.push({x:m[4],y:m[5],end:m[4]+it.width*view.scale*page.userUnit,
      size,runs:styledRuns(it.str,style)});
  }
  return parts;
}

function textLines(fragments) {
  fragments.sort((a,b)=>a.y-b.y);
  const rows=[];
  for (const f of fragments) {
    let row=rows.at(-1);
    if (!row || Math.abs(f.y-row.y)>Math.max(1.5,Math.min(row.size,f.size)*.32)) {
      row={y:f.y,size:f.size,parts:[]};
      rows.push(row);
    }
    row.parts.push(f);
  }
  return rows.map(row=>{
    const parts=row.parts.sort((a,b)=>a.x-b.x),runs=[],tabs=[];
    let end=0, size=0;
    for (const part of parts) {
      const gap=part.x-end, first=part.runs[0];
      let prefix='';
      if (runs.length && gap>part.size*1.2) {
        prefix='\t';
        tabs.push(part.x);
      }
      else if (runs.length && gap>part.size*.14 && !/\s$/.test(runs.at(-1).text) && !/^\s/.test(first.text)) prefix=' ';
      runs.push({...first,text:prefix+first.text},...part.runs.slice(1));
      end=Math.max(part.end,end);
      size=Math.max(size,part.size);
    }
    runs[0].text=runs[0].text.trimStart();
    runs.at(-1).text=runs.at(-1).text.trimEnd();
    return {text:runs.map(r=>r.text).join(''),x:parts[0].x,y:row.y,size,end,runs,tabs,
      bold:runs.every(r=>r.bold)};
  });
}

// Only remove text from the normal flow after validating the entire grid.
function arrangePage(parts,grids) {
  const tables=[],remaining=new Set(parts);
  for (const {xs,ys} of grids) {
    const cells=ys.slice(1).map(()=>xs.slice(1).map(()=>[]));
    const used=[],columns=new Set(),rows=new Set();
    let valid=true;
    for (const f of remaining) {
      const x=(f.x+f.end)/2, y=f.y-f.size*.36;
      if (y<ys[0] || y>=ys.at(-1) || x<xs[0] || x>=xs.at(-1)) continue;
      const j=xs.findIndex(v=>v>x)-1, i=ys.findIndex(v=>v>y)-1;
      if (f.x<xs[j]-2 || f.end>xs[j+1]+2) {valid=false;break}
      cells[i][j].push(f);
      used.push(f);
      rows.add(i);
      columns.add(j);
    }
    if (!valid || rows.size<2 || columns.size<2 || used.length<3) continue;
    for (const f of used) remaining.delete(f);
    tables.push({x:xs[0],y:ys[0],lastY:ys.at(-1),table:{xs,ys,rows:cells.map(row=>row.map(textLines))}});
  }
  return [...textLines([...remaining]),...tables].sort((a,b)=>a.y-b.y);
}

// Encode directly to binary, without constructing a base64 copy of every page.
async function jpeg(canvas,quality) {
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
  if (!blob) throw Error('无法生成页面图片');
  return blob;
}
async function snapshot(canvas,box,scale) {
  const c=document.createElement('canvas');
  try {
    c.width=Math.max(1,Math.round(box.w*scale));
    c.height=Math.max(1,Math.round(box.h*scale));
    c.getContext('2d').drawImage(canvas,box.x*scale,box.y*scale,c.width,c.height,0,0,c.width,c.height);
    return {...box,image:await jpeg(c,.9)};
  } finally {c.width=c.height=0}
}
async function withPageCanvas(page,scale,consume) {
  const canvas=await render(page,scale);
  try {return await consume(canvas)}
  finally {canvas.width=canvas.height=0}
}
async function extract(page,report,mode='smart') {
  const view=page.getViewport({scale:1});
  const paper={width:view.width,height:view.height};
  async function picturePage(canvas,imageOnly) {
    return {...paper,imageOnly,fallback:!imageOnly,lines:[{
      x:0,y:0,w:view.width,h:view.height,image:await jpeg(canvas,.95)
    }]};
  }
  if (mode==='image') return withPageCanvas(page,3,canvas=>picturePage(canvas,true));

  const [content,list]=await Promise.all([page.getTextContent(),page.getOperatorList()]);
  const {boxes,styledRuns}=pageGraphics(list,view);
  const parts=fragmentsOf(content,page,view,styledRuns);
  const large=boxes.some(b=>b.w*b.h>view.width*view.height*.55);
  const chars=content.items.map(it=>it.str).join('').replace(/[\s\uFFFD\uE000-\uF8FF]/g,'');
  if (!chars || (large && chars.length<15)) {
    report('正在识别扫描页');
    const result=await withPageCanvas(page,3.2,async canvas=>{
      const scanned=await recognize(canvas);
      if (scanned.length) return {...paper,ocr:true,sourceWidth:canvas.width,
        lines:mergeParagraphs(scanned,canvas.width,mode)};
      if (!parts.length) return picturePage(canvas,false);
    });
    if (result) return result;
  }
  const lines=arrangePage(parts,tableGrids(list,view));
  const pictures=boxes.filter(b=>!parts.some(
    f=>f.x>=b.x && f.x<b.x+b.w && f.y>b.y && f.y<b.y+b.h));
  if (pictures.length) {
    await withPageCanvas(page,2,async canvas=>{
      for (const box of pictures) lines.push(await snapshot(canvas,box,canvas.width/view.width));
    });
    lines.sort((a,b)=>a.y-b.y);
  }
  return {...paper,lines:mergeParagraphs(lines,view.width,mode)};
}

const xml = s=>s.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,'')
  .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  .replaceAll('\t','</w:t><w:tab/><w:t xml:space="preserve">');
const ns='http://schemas.openxmlformats.org/';
const rel=ns+'officeDocument/2006/relationships';
const pack=ns+'package/2006/relationships';
const decl='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
function drawing(id,width,height,fullPage=false) {
  const dims=`cx="${Math.round(width*12700)}" cy="${Math.round(height*12700)}"`;
  // Anchor full-page images to the page origin, independent of font metrics.
  const frame=fullPage?`<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="0" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">
    <wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH>
    <wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV>
    <wp:extent ${dims}/><wp:wrapNone/>`:`<wp:inline><wp:extent ${dims}/>`;
  return `<w:r><w:drawing>${frame}<wp:docPr id="${id}" name="Figure ${id}"/>
  <a:graphic><a:graphicData uri="${ns}drawingml/2006/picture"><pic:pic>
  <pic:nvPicPr><pic:cNvPr id="${id}" name="image.jpg"/><pic:cNvPicPr/></pic:nvPicPr>
  <pic:blipFill><a:blip r:embed="rId${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
  <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${dims}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
  </pic:pic></a:graphicData></a:graphic></wp:${fullPage?'anchor':'inline'}></w:drawing></w:r>`;
}
const twips=pt=>Math.round(pt*20);
function paperSize(page,mode) {
  // Word limits page edges to 22 inches. Preserve the aspect ratio when scaling.
  if (mode==='edit') return {w:595.3,h:841.9};
  const ratio=Math.min(1,1584/Math.max(page.width,page.height));
  const min=mode==='image'?36:216;
  return {w:Math.max(min,page.width*ratio),h:Math.max(min,page.height*ratio)};
}
function section({w,h}) {
  const x=twips(Math.min(w*.07,42)),y=twips(Math.min(h*.05,36));
  return `<w:sectPr><w:pgSz w:w="${twips(w)}" w:h="${twips(h)}"${w>h?' w:orient="landscape"':''}/>
    <w:pgMar w:top="${y}" w:bottom="${y}" w:left="${x}" w:right="${x}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>`;
}
function wordRuns(line,format) {
  const {edit,scale}=format;
  return (line.runs || [line]).map(r=>{
    const points=(r.size || 11)*scale;
    const size=edit?(points>=16?32:22):Math.round(Math.min(72,Math.max(6,points))*2);
    const family=edit?'':r.font;
    const east=family && /[\u3400-\u9fff]|YaHei/.test(family);
    const latin=family && !east?family:'Arial';
    const color=(!edit && r.color && r.color!=='FFFFFF')?`<w:color w:val="${r.color}"/>`:'';
    return `<w:r><w:rPr><w:rFonts w:ascii="${latin}" w:hAnsi="${latin}" w:eastAsia="${east?family:'宋体'}"/>
      ${r.bold?'<w:b/>':''}${r.italic?'<w:i/>':''}${color}<w:sz w:val="${size}"/></w:rPr>
      <w:t xml:space="preserve">${xml(r.text)}</w:t></w:r>`;
  }).join('');
}
function wordTable({xs,ys,rows},format,indent) {
  const width=twips(Math.min(format.bodyWidth-indent,(xs.at(-1)-xs[0])*format.scale));
  const edges=xs.map(x=>Math.round((x-xs[0])*width/(xs.at(-1)-xs[0])));
  const widths=edges.slice(1).map((x,i)=>x-edges[i]);
  const borders=['top','left','bottom','right','insideH','insideV'].map(edge=>
    `<w:${edge} w:val="single" w:sz="5" w:color="8591A3"/>`).join('');
  const grid=widths.map(w=>`<w:gridCol w:w="${w}"/>`).join('');
  const content=rows.map((row,j)=>{
    const height=twips((ys[j+1]-ys[j])*format.scale);
    const trPr=format.edit?'':`<w:trPr><w:trHeight w:val="${height}" w:hRule="atLeast"/></w:trPr>`;
    return '<w:tr>'+trPr+row.map((cell,i)=>{
      const text=cell.map(l=>`<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${wordRuns(l,format)}</w:p>`).join('');
      return `<w:tc><w:tcPr><w:tcW w:w="${widths[i]}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>${text || '<w:p/>'}</w:tc>`;
    }).join('')+'</w:tr>';
  }).join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/><w:tblInd w:w="${twips(indent)}" w:type="dxa"/>
    <w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/>
    <w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="100" w:type="dxa"/>
      <w:bottom w:w="40" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar>
    </w:tblPr><w:tblGrid>${grid}</w:tblGrid>${content}</w:tbl>`;
}
class ZipLimitError extends Error {}
function zipBlob(zip,options={},onProgress,stored=new Map()) {
  return new Promise((resolve,reject)=>{
    // JSZip reads every Blob immediately. With streaming headers, defer each
    // read until its own header arrives, including JPEGs inside the DOCX.
    const waiting=new Map();
    let size=0;
    for (const [name,blob] of stored) {
      size+=blob.size;
      if (size>=0xffffffff) throw new ZipLimitError();
      const data=new Promise(start=>waiting.set(name,()=>start(blob)));
      zip.file(name,data,{compression:'STORE'});
    }
    stored.clear();
    if (Object.keys(zip.files).length>=0xffff) throw new ZipLimitError();
    const stream=zip.generateInternalStream({...options,streamFiles:true,type:'uint8array'});
    zip=null;
    // Bound JS buffers without concatenating a full-size Uint8Array.
    const parts=[],chunks=[];
    let aborted=false,total=0,buffered=0;
    stream.on('data',(chunk,meta)=>{
      if (aborted) return;
      try {
        onProgress?.(meta.percent);
        total+=chunk.byteLength;
        if (total>=0xffffffff) throw new ZipLimitError();
        if (waiting.has(meta.currentFile)) {
          waiting.get(meta.currentFile)();
          waiting.delete(meta.currentFile);
        }
        chunks.push(chunk);
        buffered+=chunk.byteLength;
        if (buffered>=4*1024*1024) {
          parts.push(new Blob(chunks));
          chunks.length=buffered=0;
        }
      } catch (error) {
        aborted=true;
        stream.pause();
        waiting.clear();
        chunks.length=parts.length=0;
        reject(error);
      }
    }).on('error',reject).on('end',()=>{
      if (aborted) return;
      try {resolve(new Blob(parts.concat(chunks),{type:options.mimeType || 'application/zip'}))}
      catch (error) {reject(error)}
      finally {chunks.length=parts.length=0}
    }).resume();
  });
}

function createWordWriter(mode='smart') {
  const links=[],body=[decl+`<w:document xmlns:w="${ns}wordprocessingml/2006/main" xmlns:r="${rel}" xmlns:wp="${ns}drawingml/2006/wordprocessingDrawing" xmlns:a="${ns}drawingml/2006/main" xmlns:pic="${ns}drawingml/2006/picture"><w:body>`];
  const edit=mode==='edit',media=new Map();
  // Only the last page needs lookahead to decide where a section ends.
  let zip=new JSZip(),pending,previousSection;
  function writePending(nextSection) {
    const {page,size,currentSection}=pending;
    const paragraphs=[];
    const {w,h}=size, source=page.sourceWidth || page.width;
    const bodyWidth=w-2*Math.min(w*.07,42), scale=w/source;
    const format={edit,scale,bodyWidth};
    const left=page.lines.reduce((min,l)=>Math.min(min,l.x),source*.12);
    // Use a new section for a different page size, or for a page-anchored image.
    const split=nextSection && (page.imageOnly || currentSection!==nextSection);
    let last=0;
    for (const [j,l] of page.lines.entries()) {
      const pageBreak=!j && !page.imageOnly && currentSection===previousSection?'<w:pageBreakBefore/>':'';
      const end=split && j===page.lines.length-1?currentSection:'';
      const indent=edit || l.align==='center' || l.align==='right'?0:
        Math.min(bodyWidth*.8,Math.max(0,(l.x-left)*scale));
      const first=edit?0:Math.min(bodyWidth*.15,(l.firstIndent || 0)*scale);
      const gap=!j?0:edit?5:Math.max(0,Math.min(24,(l.y-last-(l.size || 0)*1.2)*scale));
      if (l.table) {
        // A table cannot directly carry paragraph breaks or section properties.
        if (pageBreak || j) paragraphs.push(`<w:p><w:pPr>${pageBreak}<w:spacing w:before="${twips(gap)}" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr></w:p>`);
        paragraphs.push(wordTable(l.table,format,indent));
        if (end) paragraphs.push(`<w:p><w:pPr><w:spacing w:line="20" w:lineRule="exact"/>${end}</w:pPr></w:p>`);
        last=l.lastY;
        continue;
      }
      let run;
      if (l.image) {
        const id=links.length+1;
        media.set(`word/media/${id}.jpg`,l.image);
        links.push(`<Relationship Id="rId${id}" Type="${rel}/image" Target="media/${id}.jpg"/>`);
        const ratio=Math.min(scale,(bodyWidth-indent)/l.w,(h*.86)/l.h);
        run=page.imageOnly?drawing(id,w,h,true):drawing(id,l.w*ratio,l.h*ratio);
        last=l.y+l.h;
      } else {
        run=wordRuns(l,format);
        last=l.lastY ?? l.y;
      }
      const align=edit?'left':l.align || 'left';
      const tabs=l.tabs?.length?'<w:tabs>'+l.tabs.map(x=>{
        const stop=indent+(x-l.x)*Math.min(scale,(bodyWidth-indent)/(l.end-l.x));
        return `<w:tab w:val="left" w:pos="${twips(stop)}"/>`;
      }).join('')+'</w:tabs>':'';
      paragraphs.push(`<w:p><w:pPr>${pageBreak}<w:widowControl w:val="0"/>${tabs}
        <w:spacing w:before="${twips(gap)}" w:after="0" w:line="240" w:lineRule="auto"/>
        <w:ind w:left="${twips(indent)}" w:firstLine="${twips(first)}"/><w:jc w:val="${align}"/>${end}</w:pPr>${run}</w:p>`);
    }
    body.push(paragraphs.join(''));
    previousSection=currentSection;
  }
  function add(page) {
    if (!zip) throw Error('文档已封装');
    const size=paperSize(page,mode),currentSection=section(size);
    if (pending) writePending(currentSection);
    pending={page,size,currentSection};
  }
  function finish(onProgress) {
    if (!pending) throw Error('没有待导出的页面');
    writePending();
    pending=null;
    body.push(previousSection,'</w:body></w:document>');
    zip.file('[Content_Types].xml',decl+`<Types xmlns="${ns}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
    zip.file('_rels/.rels',decl+`<Relationships xmlns="${pack}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`);
    zip.file('word/_rels/document.xml.rels',decl+`<Relationships xmlns="${pack}">${links.join('')}</Relationships>`);
    zip.file('word/document.xml',new Blob(body));
    body.length=links.length=0;
    const result=zipBlob(zip,{compression:'DEFLATE',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},onProgress,media);
    zip=null;
    return result;
  }
  return {add,finish};
}
