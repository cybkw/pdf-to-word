'use strict';

function mergeParagraphs(lines,width,mode='smart') {
  const edit=mode==='edit';
  const isText=l=>l && !l.image && !l.table && l.text?.trim() && l.size>0 && l.end>l.x;
  const marker=/^(?:[•●▪■◆□]|[-–—*]\s|(?:\d{1,3}|[一二三四五六七八九十百]+)[、.)．](?!\d)|[（(][\d一二三四五六七八九十百]+[）)]|[A-Za-z][.)]\s|第[\d一二三四五六七八九十百]+[章节条])/;
  const separate=l=>marker.test(l.text.trimStart()) || /\t| {3,}/.test(l.text);
  // Estimate the body’s right edge without letting a stray footer set it.
  const ends=lines.filter(l=>isText(l) && !separate(l) && l.end-l.x>=width*.45)
    .map(l=>l.end).sort((a,b)=>a-b);
  const right=ends[Math.floor(ends.length*.8)] || width;

  function alignment(l) {
    const margin=width-l.end;
    if (l.x<width*.16 || separate(l)) return 'left';
    if (Math.abs(l.x-margin)<=Math.max(width*.023,l.size*.7)) return 'center';
    if (l.x>width*.50 && l.end>=width*.78) return 'right';
    return 'left';
  }
  function continues(a,b,p) {
    if (p.align!=='left' || alignment(b)!=='left' || separate(a) || separate(b)) return false;
    if (a.paraId!==b.paraId) return false;
    const ocr=a.paraId!=null, em=Math.max(a.size,b.size);
    const dy=(b.y-a.y)/em;
    if (dy<.6 || dy>(ocr ? 2.6 : edit ? 2.15 : 1.95)) return false;
    if (Math.min(a.size,b.size)<em*(ocr ? .64 : .80)) return false;
    const dx=(p.x-b.x)/em;
    if (dx<-.65 || dx>(p.lastY===p.y ? 3.1 : .65)) return false;
    if (ocr) return true;
    if (a.end-a.x<width*.45 || a.end<width*.50) return false;
    if (a.end<right-width*(edit ? .22 : .12) && Math.abs(a.end-b.end)>em*2) return false;
    const strong=l=>l.runs?.length ? l.runs.every(r=>r.bold) : !!l.bold;
    if (strong(a)!==strong(b)) return false;
    return !/[。！？!?；;.]([”’」』）)"']*)$/u.test(a.text.trimEnd());
  }
  function separator(a,b) {
    if (/[\s\-‐(\[“‘]$/.test(a) || /^[\s.,;:!?%)\]”’]/.test(b)) return '';
    const cjk=/[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\u3000-\u303f\uff00-\uffef]/u;
    return cjk.test(a.slice(-1)) || cjk.test(b[0]) ? '' : ' ';
  }
  function runs(l) {
    if (l.runs?.length) return l.runs;
    const {text,size,bold,italic,color,font}=l;
    return [{text,size,bold,italic,color,font}];
  }
  const output=[];
  let previous=null;
  for (const line of lines) {
    if (!isText(line)) {
      output.push(line);
      previous=null;
      continue;
    }
    const p=output.at(-1);
    if (!previous || !continues(previous,line,p)) {
      output.push({...line,runs:[...runs(line)],align:alignment(line),lastY:line.y,firstIndent:0});
    } else {
      const space=separator(previous.text,line.text);
      const [first,...rest]=runs(line);
      p.runs.push({...first,text:space+first.text},...rest);
      p.text+=space+line.text;
      if (p.lastY===p.y && p.x-line.x>line.size*.4) {
        p.firstIndent=p.x-line.x;
        p.x=line.x;
      }
      p.end=Math.max(p.end,line.end);
      p.lastY=line.y;
    }
    previous=line;
  }
  return output;
}
