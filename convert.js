'use strict';
const binary = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
const workerURL = code => URL.createObjectURL(new Blob([code], {type:'text/javascript'}));
class LocalFiles {
  async fetch({filename, name}) {
    if (name) return {cMapData:binary(pdfFiles[name + '.bcmap']), isCompressed:true};
    return binary(pdfFiles[filename]);
  }
}
function openPdf(data, ask) {
  if (!pdfjsLib.GlobalWorkerOptions.workerPort) {
    const url = workerURL(pdfSource);
    pdfjsLib.GlobalWorkerOptions.workerPort = new Worker(url);
    pdfjsLib.GlobalWorkerOptions.workerPort.addEventListener('message',()=>URL.revokeObjectURL(url),{once:true});
  }
  const task = pdfjsLib.getDocument({data, isEvalSupported:false, useWorkerFetch:false,
    CMapReaderFactory:LocalFiles, StandardFontDataFactory:LocalFiles, WasmFactory:LocalFiles});
  task.onPassword = (provide, reason) => ask(reason === 2).then(value => {
    provide(value === null ? new Error('cancelled') : value);
  });
  return task.promise.catch(async error => {await task.destroy(); throw error});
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
  for (const block of data.blocks || []) for (const para of block.paragraphs) {
    for (const line of para.lines) {
      const {x0,y0,y1}=line.bbox;
      const text=line.text.trim().replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu,'');
      if (text) lines.push({text,x:x0,y:y1,size:Math.max(10,(y1-y0)*1.1)});
    }
  }
  if (!lines.length && data.text.trim()) {
    data.text.trim().split(/\n/).forEach((text,i)=>lines.push({text,x:0,y:50*i,size:36}));
  }
  return lines;
}

function textLines(content, view) {
  const fragments=[];
  for (const it of content.items) {
    if (!it.str?.trim()) continue;
    const m=pdfjsLib.Util.transform(view.transform,it.transform);
    const size=Math.hypot(m[2],m[3]) || it.height || 11;
    fragments.push({text:it.str,x:m[4],y:m[5],end:m[4]+it.width,size,
      bold:/bold|black/i.test(content.styles[it.fontName]?.fontFamily || '')});
  }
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
    const parts=row.parts.sort((a,b)=>a.x-b.x);
    let text='',end=0;
    for (const part of parts) {
      const gap=part.x-end;
      if (text && gap>part.size*1.2) text+='\t';
      else if (text && gap>part.size*.14 && !/\s$/.test(text) && !/^\s/.test(part.text)) text+=' ';
      text+=part.text;
      end=part.end;
    }
    return {text:text.trim(),x:parts[0].x,y:row.y,size:Math.max(...parts.map(p=>p.size)),bold:parts.some(p=>p.bold)};
  });
}

// Locate standalone raster figures, ignoring masks and decorative backgrounds.
async function figures(page,view) {
  const list=await page.getOperatorList(), ops=pdfjsLib.OPS;
  const stack=[], boxes=[];
  let matrix=view.transform;
  for (let i=0;i<list.fnArray.length;i++) {
    const op=list.fnArray[i],args=list.argsArray[i];
    if (op===ops.save) stack.push(matrix);
    if (op===ops.restore) matrix=stack.pop() || view.transform;
    if (op===ops.transform) matrix=pdfjsLib.Util.transform(matrix,args);
    if (op!==ops.paintImageXObject && op!==ops.paintInlineImageXObject) continue;
    const [a,b,c,d,e,f]=matrix;
    const x=Math.max(0,e+Math.min(0,a)+Math.min(0,c)), y=Math.max(0,f+Math.min(0,b)+Math.min(0,d));
    const w=Math.min(view.width-x,Math.abs(a)+Math.abs(c)),h=Math.min(view.height-y,Math.abs(b)+Math.abs(d));
    if (w>24 && h>24) boxes.push({x,y,w,h});
  }
  return boxes;
}
function snapshot(canvas,box,scale) {
  const c=document.createElement('canvas');
  c.width=Math.max(1,Math.round(box.w*scale));
  c.height=Math.max(1,Math.round(box.h*scale));
  c.getContext('2d').drawImage(canvas,box.x*scale,box.y*scale,c.width,c.height,0,0,c.width,c.height);
  return {...box,image:c.toDataURL('image/jpeg',.9).split(',')[1]};
}
async function extract(page,report) {
  const view=page.getViewport({scale:1});
  let lines=textLines(await page.getTextContent(),view);
  const boxes=await figures(page,view);
  const area=view.width*view.height;
  const large=boxes.some(b=>b.w*b.h>area*.55);
  const chars=lines.map(l=>l.text).join('').replace(/[\s\uFFFD\uE000-\uF8FF]/g,'');
  if (!chars || (large && chars.length<15)) {
    report('正在识别扫描页');
    const canvas=await render(page,3.2);
    const scanned=await recognize(canvas);
    if (scanned.length) return {width:canvas.width,lines:scanned,ocr:true};
    if (!lines.length) return {width:view.width,lines:[{
      x:0,y:0,w:view.width,h:view.height,image:canvas.toDataURL('image/jpeg',.88).split(',')[1]
    }],fallback:true};
  }
  const pictures=boxes.filter(b=>!lines.some(
    l=>l.x>=b.x && l.x<b.x+b.w && l.y>b.y && l.y<b.y+b.h));
  if (pictures.length) {
    const canvas=await render(page,2);
    for (const box of pictures) lines.push(snapshot(canvas,box,canvas.width/view.width));
    lines.sort((a,b)=>a.y-b.y);
  }
  return {width:view.width,lines};
}

const xml = s=>s.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,'')
  .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  .replaceAll('\t','</w:t><w:tab/><w:t xml:space="preserve">');
const ns='http://schemas.openxmlformats.org/';
const rel=ns+'officeDocument/2006/relationships';
const pack=ns+'package/2006/relationships';
const decl='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
function drawing(id,width,height) {
  const dims=`cx="${Math.round(width*12700)}" cy="${Math.round(height*12700)}"`;
  return `<w:r><w:drawing><wp:inline><wp:extent ${dims}/><wp:docPr id="${id}" name="Figure ${id}"/>
  <a:graphic><a:graphicData uri="${ns}drawingml/2006/picture"><pic:pic>
  <pic:nvPicPr><pic:cNvPr id="${id}" name="image.jpg"/><pic:cNvPicPr/></pic:nvPicPr>
  <pic:blipFill><a:blip r:embed="rId${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
  <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${dims}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
  </pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}
async function word(pages) {
  const zip=new JSZip();
  const links=[], paragraphs=[];
  for (const [index,page] of pages.entries()) {
    const left=page.lines.reduce((min,l)=>Math.min(min,l.x),page.width*.12);
    const scale=595/page.width;
    let last=0;
    for (const [j,l] of page.lines.entries()) {
      const pageBreak=index && !j ? '<w:pageBreakBefore/>' : '';
      const indent=Math.min(405,Math.max(0,(l.x-left)*scale*.9));
      let run;
      const points=Math.min(48,Math.max(7,(l.size || 12)*scale*.94));
      const gap=j ? Math.max(0,Math.min(18,(l.y-last)*scale-points*1.2)) : 0;
      if (l.image) {
        const id=links.length+1;
        zip.file(`word/media/${id}.jpg`,l.image,{base64:true});
        links.push(`<Relationship Id="rId${id}" Type="${rel}/image" Target="media/${id}.jpg"/>`);
        const ratio=Math.min(scale,(498-indent)/l.w,730/l.h);
        run=drawing(id,l.w*ratio,l.h*ratio);
        last=l.y+l.h;
        l.image=null;
      } else {
        const size=Math.round(points*2);
        run=`<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="宋体"/>
        ${l.bold || points>=16?'<w:b/>':''}<w:sz w:val="${size}"/></w:rPr>
        <w:t xml:space="preserve">${xml(l.text)}</w:t></w:r>`;
        last=l.y;
      }
      paragraphs.push(`<w:p><w:pPr>${pageBreak}<w:widowControl w:val="0"/><w:spacing w:before="${Math.round(gap*20)}" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="${Math.round(indent*20)}"/></w:pPr>${run}</w:p>`);
    }
  }
  zip.file('[Content_Types].xml',decl+`<Types xmlns="${ns}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  zip.file('_rels/.rels',decl+`<Relationships xmlns="${pack}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/_rels/document.xml.rels',decl+`<Relationships xmlns="${pack}">${links.join('')}</Relationships>`);
  zip.file('word/document.xml',decl+`<w:document xmlns:w="${ns}wordprocessingml/2006/main" xmlns:r="${rel}" xmlns:wp="${ns}drawingml/2006/wordprocessingDrawing" xmlns:a="${ns}drawingml/2006/main" xmlns:pic="${ns}drawingml/2006/picture"><w:body>${paragraphs.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="800" w:bottom="800" w:left="900" w:right="900" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({type:'blob',compression:'DEFLATE',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
}
