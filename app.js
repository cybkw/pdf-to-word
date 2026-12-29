'use strict';
const $=selector=>document.querySelector(selector);
const jobs=[];
let busy=false, batch=null;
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
  for (const el of document.querySelectorAll('main button,main input')) {
    if (!el.matches('#pause,#cancel,.save-job,.cancel-job')) el.disabled=value;
  }
}
function update(reset=true) {
  if (reset) {
    $('.status').hidden=true;
    alertUser();
  }
  const completed=jobs.filter(j=>j.state==='done').length;
  const idle=jobs.filter(j=>j.state==='idle').length;
  $('#count').textContent=`已选 ${jobs.length} 个文件`;
  $('#empty').hidden=!!jobs.length;
  $('#queue').hidden=!jobs.length;
  $('#fresh').hidden=!!batch || !jobs.some(j=>j.state!=='idle');
  $('#start').hidden=!!batch || completed===jobs.length;
  $('#start').textContent=idle?(completed?'转换待处理文件':'开始转换'):'重试未完成';
  $('#download').hidden=!!batch || !completed || !!idle;
  $('#download span').textContent=jobs.length>1?(completed===jobs.length?'下载 ZIP':`下载已完成（${completed}）`):'下载 Word';
  $('#pause').hidden=!batch || batch.packing;
  $('#cancel').hidden=!batch;
  $('#cancel').textContent=batch?.packing?'取消打包':'取消全部';
}
function setState(job,state,note) {
  job.state=job.row.dataset.state=state;
  job.note.textContent=note;
  job.note.classList.toggle('error',state==='failed');
  job.view.hidden=state!=='done';
  job.save.hidden=state!=='done';
  job.retry.hidden=!['failed','cancelled'].includes(state);
  job.cancel.hidden=!['queued','running','paused'].includes(state);
  job.cancel.disabled=job.cancelled;
  job.meter.hidden=state!=='running' && state!=='paused';
}
function resetJob(job) {
  job.output=job.blob=null;
  job.cancelled=false;
  const mb=Math.max(.01,job.file.size/1048576).toFixed(2);
  setState(job,'idle',`${job.count} 页 · ${mb} MB · 点击文件名预览`);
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
  const row=job.row=create('div','row');
  const details=create('div','details');
  const title=create('button','filename',job.file.name);
  title.title='预览原文 · '+job.file.name;
  title.onclick=()=>preview(job,false);
  job.note=create('p');
  job.meter=create('progress');
  job.meter.setAttribute('aria-label',job.file.name+' 转换进度');
  details.append(title,job.note,job.meter);
  const label=create('label','range','页码');
  job.input=create('input');
  job.input.placeholder='全部页';
  job.input.title='例如 1-3,5';
  job.input.oninput=()=>{resetJob(job);update()};
  label.append(job.input);
  const actions=create('div','job-actions');
  function action(cls,text,fn) {
    const button=create('button',cls,text);
    button.onclick=fn;
    actions.append(button);
    return button;
  }
  job.view=action('link','预览文字',()=>preview(job,true));
  job.save=action('save-job','下载',()=>download(job));
  job.retry=action('retry-job','重试',()=>start([job],true));
  job.cancel=action('cancel-job','取消',()=>cancelJob(job));
  const remove=create('button');
  remove.setAttribute('aria-label','移除 '+job.file.name);
  remove.innerHTML='<svg class="i"><use href="#close"/></svg>';
  remove.onclick=()=>{
    jobs.splice(jobs.indexOf(job),1);
    row.remove();
    job.pdf?.destroy();
    update();
  };
  row.append(create('span','badge','PDF'),details,label,actions,remove);
  resetJob(job);
  for (const control of row.querySelectorAll('button:not(.save-job),input')) control.disabled=true;
  $('#list').append(row);
}

// Keep at most one unencrypted range reader. Reopening password-protected
// documents would require retaining the password or asking for it again.
async function releaseReader(job) {
  const pdf=job.pdf;
  job.pdf=null;
  await pdf.destroy();
}
async function ensurePdf(job) {
  if (job.pdf && !job.pdf.loadingTask.destroyed) return job.pdf;
  if (isLargePdf(job.file)) {
    for (const other of jobs) {
      if (!other.pdf || other.encrypted || !isLargePdf(other.file)) continue;
      await releaseReader(other);
    }
  }
  job.pdf=await openPdf(job.file,wrong=>{
    job.encrypted=true;
    return askPassword(job.file.name,wrong);
  });
  return job.pdf;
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
        alertUser(`正在读取文件 · ${file.name}`);
        const job={file,name:outputName(file)};
        job.count=(await ensurePdf(job)).numPages;
        jobs.push(job);
        addRow(job);
        update();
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
  for (const job of jobs) resetJob(job);
  update();
};
$('#fresh').onclick=()=>{
  for (const job of jobs.splice(0)) job.pdf?.destroy();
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
    if (typeof line==='string') {
      article.append(create('div','',line));
      continue;
    }
    const table=create('table');
    for (const cells of line) {
      const row=table.insertRow();
      for (const cell of cells) row.insertCell().textContent=cell;
    }
    article.append(table);
  }
  return article;
}
async function preview(job,output) {
  const dialog=$('#preview'),paper=$('#paper');
  let index=0;
  const count=output?job.output.length:job.count;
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
        lock(true);
        let pdf;
        try {pdf=await ensurePdf(job)}
        finally {lock(false)}
        if (!dialog.open || $('#next').onclick!==nextPage) return;
        const canvas=await withPdfRead(pdf,async ()=>{
          const page=await readPdfPage(pdf,imageOnly?job.output[index].number:index+1);
          try {return await render(page,1.5)}
          finally {page.cleanup()}
        });
        if (dialog.open && $('#next').onclick===nextPage) paper.replaceChildren(canvas);
      }
    } catch {if ($('#next').onclick===nextPage) paper.textContent='此页无法预览'}
    if ($('#next').onclick!==nextPage) return;
    paper.scrollTop=0;
    $('#prev').disabled=index===0;
    $('#next').disabled=index===count-1;
  }
  $('#prev').onclick=()=>{index--;draw()};
  function nextPage() {index++;draw()}
  $('#next').onclick=nextPage;
  dialog.onclose=()=>{
    if (dialog.open) return;
    $('#prev').onclick=$('#next').onclick=dialog.onclose=null;
    paper.replaceChildren();
  };
  await draw();
}
function outputName(file) {
  const base=file.name.replace(/\.pdf$/i,'').replace(/[\\/:*?"<>|]/g,'_') || '文档';
  const used=new Set(jobs.map(j=>j.name.toLowerCase()));
  let name=base+'.docx', n=2;
  while (used.has(name.toLowerCase())) name=`${base} (${n++}).docx`;
  return name;
}
function download({blob,name}) {
  const a=create('a');
  a.href=URL.createObjectURL(blob);
  a.download=name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}

function checkCancelled(task,job) {
  if (task.cancelled || job?.cancelled) throw new DOMException('已取消','AbortError');
}
function cancelJob(job) {
  if (job.state==='queued') setState(job,'cancelled','已取消');
  else if (job.state==='running' || job.state==='paused') {
    job.note.textContent='正在取消…';
    job.cancel.disabled=true;
    batch.wake?.();
  } else return;
  job.cancelled=true;
}
$('#cancel').onclick=()=>{
  batch.cancelled=true;
  $('#cancel').disabled=$('#pause').disabled=true;
  for (const job of jobs) cancelJob(job);
};
$('#pause').onclick=()=>{
  batch.paused=!batch.paused;
  $('#pause').textContent=batch.paused?'继续':'暂停';
  batch.wake?.();
  showProgress(batch);
};
function showProgress(task) {
  const elapsed=((performance.now()-task.start)/1000).toFixed(1);
  const status=task.cancelled?'已取消剩余任务':task.wake?'已暂停':task.paused?'当前步骤结束后暂停':'';
  $('#progress').value=task.done/task.total;
  $('#info').textContent=[status,`已处理 ${task.done} / ${task.total} 页`,`用时 ${elapsed} 秒`].filter(Boolean).join(' · ');
}
async function checkpoint(task,job) {
  checkCancelled(task,job);
  while (task.paused) {
    setState(job,'paused',`已暂停 · ${job.meter.value} / ${job.pages.length} 页`);
    await new Promise(resolve=>{
      task.wake=resolve;
      showProgress(task);
    });
    task.wake=null;
    checkCancelled(task,job);
    showProgress(task);
  }
}

// Keep preview text and page numbers only. Images belong to the DOCX writer.
function previewLine(line) {
  if (!line.table) return line.text || '〔图片〕';
  return line.table.rows.map(row=>row.map(cell=>cell.map(l=>l.text).join('\n')));
}
async function convertJob(task,job) {
  const {mode}=task, writer=createWordWriter(mode), output=[];
  let scans=0,images=0,tables=0,lastUpdate=-Infinity;
  await checkpoint(task,job);
  setState(job,'running','正在打开文件…');
  const pdf=await ensurePdf(job);
  for (const number of job.pages) {
    await checkpoint(task,job);
    const report=state=>{
      if (!job.cancelled) job.note.textContent=`${state} · 第 ${number} 页（${output.length+1}/${job.pages.length}）`;
    };
    if (job.state==='paused') setState(job,'running','');
    if (!job.note.textContent || performance.now()-lastUpdate>=60 || number===job.pages.at(-1)) {
      report(mode==='image'?'正在生成页面图片':'正在转换');
      lastUpdate=performance.now();
    }
    const data=await withPdfRead(pdf,async ()=>{
      const page=await readPdfPage(pdf,number);
      try {
        checkCancelled(task,job);
        return await extract(page,report,mode);
      } finally {page.cleanup()}
    });
    checkCancelled(task,job);
    if (data.ocr) scans++;
    if (data.fallback) images++;
    tables+=data.lines.filter(l=>l.table).length;
    output.push({number,imageOnly:data.imageOnly,lines:data.lines.map(previewLine)});
    writer.add(data);
    job.meter.value=output.length;
    task.done++;
    if (performance.now()-lastUpdate>=60 || output.length===job.pages.length) showProgress(task);
  }
  await checkpoint(task,job);
  setState(job,'running','正在生成 Word…');
  let last=-1;
  const blob=await writer.finish(percent=>{
    checkCancelled(task,job);
    const n=Math.floor(percent);
    if (n!==last) job.note.textContent=`正在生成 Word · ${n}%`;
    last=n;
  });
  checkCancelled(task,job);
  job.blob=blob;
  job.output=output;
  job.view.textContent=mode==='image'?'预览页面':'预览文字';
  const summary=[`转换完成 · ${output.length} 页`];
  if (mode==='image') summary.push('整页图片，文字不可编辑');
  if (tables) summary.push(`${tables} 个可编辑表格`);
  if (scans) summary.push(`OCR ${scans} 页，请核对`);
  if (images) summary.push(`${images} 页未识别出文字，已保留原图`);
  setState(job,'done',summary.join(' · '));
}
function stopOCR() {
  ocrWorker?.terminate();
  ocrWorker=null;
}
async function start(targets,retry=false) {
  if (busy || !targets.length) return;
  let total=0;
  for (const job of targets) {
    try {
      job.pages=pageNumbers(job.input.value,job.count);
      total+=job.pages.length;
    } catch(e) {
      alertUser(job.file.name+' 的'+e.message);
      job.input.focus();return;
    }
  }
  const task=batch={mode:$('input[name=mode]:checked').value,total,done:0,start:performance.now()};
  lock(true);
  update();
  $('#pause').textContent='暂停';
  $('#cancel').disabled=$('#pause').disabled=false;
  for (const job of targets) {
    job.cancelled=false;
    job.meter.max=job.pages.length;
    job.meter.value=0;
    setState(job,'queued','等待转换');
  }
  $('.status').hidden=false;
  showProgress(task);
  const timer=setInterval(()=>showProgress(task),500);
  try {
    for (const job of targets) {
      if (job.cancelled) continue;
      try {
        await convertJob(task,job);
      } catch (error) {
        stopOCR();
        if (job.cancelled) setState(job,'cancelled','已取消');
        else if (error instanceof ZipLimitError) setState(job,'failed','文档过大，请分段选择页码');
        else setState(job,'failed','转换失败，请重试或减少页数');
      } finally {
        if (job.pdf && !job.encrypted && isLargePdf(job.file)) {
          await releaseReader(job).catch(()=>{});
        }
      }
    }
  } finally {
    clearInterval(timer);
    task.paused=false;
    showProgress(task);
    stopOCR();
    batch=null;
    lock(false);
    update(false);
  }
  const incomplete=jobs.filter(j=>j.state!=='done').length;
  if (incomplete) alertUser(`还有 ${incomplete} 份文件未完成，可单独重试。`+
    (incomplete<jobs.length?'已完成的文件可直接下载。':''));
  else if (!retry && !task.cancelled && $('#auto').checked) await exportResults();
}
$('#start').onclick=()=>{
  const pending=jobs.filter(j=>j.state==='idle');
  if (pending.length) start(pending);
  else start(jobs.filter(j=>j.state!=='done'),true);
};

// Assemble the batch only on demand. Keep completed documents if packaging fails.
async function exportResults() {
  if (busy) return;
  const completed=jobs.filter(j=>j.state==='done');
  if (!completed.length) return;
  if (jobs.length===1) return download(completed[0]);
  const task=batch={packing:true};
  lock(true);
  update(false);
  alertUser();
  $('#cancel').disabled=false;
  const status=$('.status'),hidden=status.hidden,info=$('#info').textContent,value=$('#progress').value;
  status.hidden=false;
  $('#info').textContent='正在打包…';
  $('#progress').value=0;
  try {
    const files=new Map(completed.map(job=>[job.name,job.blob]));
    let last=-1;
    const blob=await zipBlob(new JSZip(),{},percent=>{
      checkCancelled(task);
      if (last===Math.floor(percent)) return;
      last=Math.floor(percent);
      $('#progress').value=percent/100;
      $('#info').textContent=`正在打包 · ${last}%`;
    },files);
    checkCancelled(task);
    download({blob,name:'轻页-转换结果.zip'});
  } catch (error) {
    const reason=error instanceof ZipLimitError?'超过 ZIP 容量，请分批保存':task.cancelled?'已取消打包':'打包失败';
    alertUser(reason+'，仍可单独下载已完成的文件。');
  } finally {
    status.hidden=hidden;
    $('#info').textContent=info;
    $('#progress').value=value;
    batch=null;
    lock(false);
    update(false);
  }
}
$('#download').onclick=exportResults;

if (!window.pdfjsLib || !window.JSZip || typeof tableGrids!=='function' || typeof mergeParagraphs!=='function') {
  lock(true);
  alertUser('本地组件未加载，请完整解压文件夹，并用新版 Edge 或 Chrome 打开 index.html。');
}
