'use strict';
const $=selector=>document.querySelector(selector);
const jobs=[];
let busy=false, result=null;
const create=(tag,cls='',text='')=>{
  const node=document.createElement(tag);
  node.className=cls;
  node.textContent=text;
  return node;
};
function alertUser(message='') {
  $('#message').textContent=message;
  $('#message').hidden=!message;
}
function lock(value) {
  busy=value;
  for (const el of document.querySelectorAll('main button,main input')) el.disabled=value;
}
function update(reset=true) {
  if (reset) {
    result=null;
    $('.status').hidden=true;
    alertUser();
  }
  $('#count').textContent=`已选 ${jobs.length} 个文件`;
  $('#empty').hidden=!!jobs.length;
  $('#queue').hidden=!jobs.length;
  $('#start').hidden=!!result;
  $('#fresh').hidden=!result;
  $('#download').hidden=!result;
  $('#download span').textContent=result?.name.endsWith('.zip')?'下载 ZIP':'下载 Word';
}
function askPassword(name,wrong) {
  const dialog=$('#unlock'), field=$('#unlock input');
  $('#unlock p').textContent=(wrong?'密码错误，请重新输入。':'')+name;
  field.value='';
  dialog.showModal();
  field.focus();
  return new Promise(resolve=>{
    $('#unlock form').onsubmit=e=>{e.preventDefault();dialog.close('ok')};
    $('#unlock button').onclick=()=>dialog.close('cancel');
    dialog.oncancel=e=>{e.preventDefault();dialog.close('cancel')};
    dialog.onclose=()=>{
      resolve(dialog.returnValue==='ok'?field.value:null);
      field.value='';
    };
  });
}
function addRow(job) {
  const row=create('div','row');
  const details=create('div','details');
  const title=create('button','filename',job.file.name);
  title.title='预览原文 · '+job.file.name;
  title.onclick=()=>preview(job,false);
  job.note=create('p','',`${job.pdf.numPages} 页 · ${Math.max(.01,job.file.size/1048576).toFixed(2)} MB · 点击文件名预览`);
  details.append(title,job.note);
  const label=create('label','range','页码');
  job.input=create('input');
  job.input.placeholder='全部页';
  job.input.title='例如 1-3,5';
  label.append(job.input);
  job.view=create('button','link','预览文字');
  job.view.hidden=true;
  job.view.onclick=()=>preview(job,true);
  job.reset=()=>{
    job.output=null;
    job.view.hidden=true;
    job.note.className='';
    job.note.textContent=`共 ${job.pdf.numPages} 页`;
  };
  job.input.oninput=()=>{job.reset();update()};
  const remove=create('button');
  remove.setAttribute('aria-label','移除 '+job.file.name);
  remove.innerHTML='<svg class="i"><use href="#close"/></svg>';
  remove.onclick=()=>{
    jobs.splice(jobs.indexOf(job),1);
    row.remove();
    job.pdf.destroy();
    update();
  };
  row.append(create('span','badge','PDF'),details,label,job.view,remove);
  $('#list').append(row);
}
async function addFiles(files) {
  if (busy || !files.length) return;
  lock(true);
  alertUser('正在读取文件…');
  const errors=[];
  try {
    for (const file of files) {
      if (!/\.pdf$/i.test(file.name) && file.type!=='application/pdf') {
        errors.push(file.name+' 不是 PDF 文件');continue;
      }
      try {
        const pdf=await openPdf(new Uint8Array(await file.arrayBuffer()),wrong=>askPassword(file.name,wrong));
        const job={file,pdf};
        jobs.push(job);
        addRow(job);
        update();
        lock(true);
      } catch(e) {
        errors.push(file.name+(/cancelled|password/i.test(e.message)?' 已取消打开':' 无法读取，请检查文件是否损坏'));
      }
    }
  } finally {
    lock(false);
    alertUser(errors.join('。'));
  }
}
$('#picker').onchange=e=>{addFiles([...e.target.files]);e.target.value=''};
$('#modes').onchange=()=>{
  for (const job of jobs) if (job.output || job.note.classList.contains('error')) job.reset();
  update();
};
$('#fresh').onclick=()=>{
  for (const job of jobs.splice(0)) job.pdf.destroy();
  $('#list').replaceChildren();
  update();
  $('#choose').focus();
};
$('#empty').onclick=$('#add').onclick=()=>{if (!busy) $('#picker').click()};
window.ondragover=e=>{e.preventDefault();if(!busy) $('#drop').classList.add('over')};
window.ondragleave=e=>{if(!e.relatedTarget) $('#drop').classList.remove('over')};
window.ondrop=e=>{
  e.preventDefault();
  $('#drop').classList.remove('over');
  if (!$('dialog[open]')) addFiles([...e.dataTransfer.files]);
};
$('#help').onclick=()=>$('#guide').showModal();
for (const button of document.querySelectorAll('dialog .head button')) button.onclick=()=>button.closest('dialog').close();

function previewContent(lines) {
  const article=create('article');
  for (const line of lines) {
    if (!line.table) {
      article.append(create('div','',line.text || '〔图片〕'));
      continue;
    }
    const table=create('table');
    for (const cells of line.table.rows) {
      const row=table.insertRow();
      for (const cell of cells) row.insertCell().textContent=cell.map(l=>l.text).join('\n');
    }
    article.append(table);
  }
  return article;
}
async function preview(job,output) {
  const dialog=$('#preview'),paper=$('#paper');
  let index=0;
  const count=output?job.output.length:job.pdf.numPages;
  const imageOnly=output && job.output[0].imageOnly;
  $('#preview h2').textContent=(imageOnly?'选中页面 · ':output?'提取文字 · ':'原文 · ')+job.file.name;
  dialog.showModal();
  async function draw() {
    $('#prev').disabled=$('#next').disabled=true;
    $('.nav span').textContent=`${index+1} / ${count}${output?'　原文第 '+job.output[index].number+' 页':''}`;
    paper.textContent='加载中…';
    try {
      if (output && !imageOnly) {
        paper.replaceChildren(previewContent(job.output[index].lines));
      } else {
        const page=await job.pdf.getPage(imageOnly?job.output[index].number:index+1);
        paper.replaceChildren(await render(page,1.5));
        page.cleanup();
      }
    } catch {paper.textContent='此页无法预览'}
    paper.scrollTop=0;
    $('#prev').disabled=index===0;
    $('#next').disabled=index===count-1;
  }
  $('#prev').onclick=()=>{index--;draw()};
  $('#next').onclick=()=>{index++;draw()};
  dialog.onclose=()=>paper.replaceChildren();
  await draw();
}
function download() {
  if (!result) return;
  const a=create('a');
  a.href=URL.createObjectURL(result.blob);
  a.download=result.name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}
$('#download').onclick=download;
$('#start').onclick=async ()=>{
  if (busy || !jobs.length) return;
  update();
  let total=0,done=0;
  for (const job of jobs) {
    try {
      job.pages=pageNumbers(job.input.value,job.pdf.numPages);
      total+=job.pages.length;
    } catch(e) {
      alertUser(job.file.name+' 的'+e.message);
      job.input.focus();return;
    }
  }
  lock(true);
  const mode=$('input[name=mode]:checked').value;
  const start=performance.now(), files=[], names=new Set();
  $('.status').hidden=false;
  $('#progress').value=0;
  $('#start').textContent='转换中…';
  const timer=setInterval(()=>showTime(),500);
  function showTime() {
    $('#info').textContent=`已处理 ${done} / ${total} 页 · 用时 ${((performance.now()-start)/1000).toFixed(1)} 秒`;
  }
  showTime();
  try {
    for (const job of jobs) {
      const pages=[];
      job.note.className='';
      job.view.hidden=true;
      try {
        for (const number of job.pages) {
          const report=state=>job.note.textContent=`${state} · 第 ${number} 页`;
          report(mode==='image'?'正在生成页面图片':'正在转换');
          const page=await job.pdf.getPage(number);
          try {pages.push({...await extract(page,report,mode),number})}
          finally {page.cleanup()}
          $('#progress').value=++done/total;
          showTime();
        }
        const base=job.file.name.replace(/\.pdf$/i,'').replace(/[\\/:*?"<>|]/g,'_') || '文档';
        let name=base+'.docx',n=2;
        while(names.has(name.toLowerCase())) name=`${base} (${n++}).docx`;
        names.add(name.toLowerCase());
        files.push({name,blob:await word(pages,mode)});
        job.output=pages;
        job.view.textContent=mode==='image'?'预览页面':'预览文字';
        job.view.hidden=false;
        const scans=pages.filter(p=>p.ocr).length, images=pages.filter(p=>p.fallback).length;
        const tables=pages.reduce((n,p)=>n+p.lines.filter(l=>l.table).length,0);
        const summary=[`转换完成 · ${pages.length} 页`];
        if (mode==='image') summary.push('整页图片，文字不可编辑');
        if (tables) summary.push(`${tables} 个可编辑表格`);
        if (scans) summary.push(`OCR ${scans} 页，请核对`);
        if (images) summary.push(`${images} 页未识别出文字，已保留原图`);
        job.note.textContent=summary.join(' · ');
      } catch(e) {
        job.note.className='error';
        job.note.textContent='转换失败，请尝试减少页数或检查本地资源是否完整';
        console.error(e.name);
      }
    }
    if (files.length===1 && jobs.length===1) result=files[0];
    else if (files.length) {
      $('#start').textContent='打包中…';
      const zip=new JSZip();
      for (const file of files) zip.file(file.name,file.blob);
      result={name:'轻页-转换结果.zip',blob:await zip.generateAsync({type:'blob'})};
    }
    if (files.length<jobs.length) alertUser(`${jobs.length-files.length} 份文件转换失败。${files.length?'压缩包仅含成功的文件。':''}`);
    if (result && $('#auto').checked) download();
  } catch {
    alertUser('打包失败，请分批转换。');
  } finally {
    clearInterval(timer);
    showTime();
    ocrWorker?.terminate();
    ocrWorker=null;
    $('#start').textContent='开始转换';
    update(false);
    lock(false);
  }
};
if (!window.pdfjsLib || !window.JSZip || typeof tableGrids!=='function' || typeof mergeParagraphs!=='function') {
  lock(true);
  alertUser('本地组件未加载，请完整解压文件夹，并用新版 Edge 或 Chrome 打开 index.html。');
}
