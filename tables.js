'use strict';

// PDF.js 5.4 gives constructPath a packed DrawOPS buffer. Work in the
// same top-left viewport coordinates used by the text extractor.
function tableGrids(list,view) {
  const ops=pdfjsLib.OPS, horizontal=[], vertical=[], stack=[];
  const strokes=new Set([ops.stroke,ops.closeStroke,ops.fillStroke,ops.eoFillStroke,
    ops.closeFillStroke,ops.closeEOFillStroke]);
  const tolerance=1.6;
  let matrix=view.transform, budget=180000;

  function segment([x,y],[u,v]) {
    if (Math.abs(y-v)<.4 && Math.abs(x-u)>=6)
      horizontal.push({at:(y+v)/2,start:Math.min(x,u),end:Math.max(x,u)});
    if (Math.abs(x-u)<.4 && Math.abs(y-v)>=6)
      vertical.push({at:(x+u)/2,start:Math.min(y,v),end:Math.max(y,v)});
  }

  function path(data,stroke) {
    const [a,b,c,d,e,f]=matrix;
    let points=[];
    function finish(close) {
      if (stroke) {
        for (let i=1;i<points.length;i++) segment(points[i-1],points[i]);
        if (close && points.length>2) segment(points.at(-1),points[0]);
      } else if (points.length===4 || points.length===5) {
        // Chromium prints cell borders as narrow filled rectangles.
        const xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
        const x=Math.min(...xs), u=Math.max(...xs), y=Math.min(...ys), v=Math.max(...ys);
        if (u-x<=3) segment([(x+u)/2,y],[(x+u)/2,v]);
        if (v-y<=3) segment([x,(y+v)/2],[u,(y+v)/2]);
      }
      points=[];
    }
    for (let i=0;i<data.length;) {
      const cmd=data[i++];
      if (cmd===0 || cmd===1) {
        if (cmd===0) finish(false);
        const x=data[i++], y=data[i++];
        points.push([a*x+c*y+e,b*x+d*y+f]);
      } else if (cmd===4) finish(true);
      else return; // Curves and unrecognized shapes are not grid lines.
    }
    finish(false);
  }

  for (let i=0;i<list.fnArray.length;i++) {
    const op=list.fnArray[i],args=list.argsArray[i];
    if (op===ops.beginAnnotation) {
      while (i<list.fnArray.length && list.fnArray[i]!==ops.endAnnotation) i++;
      continue;
    }
    if (op===ops.save || op===ops.paintFormXObjectBegin) {
      stack.push(matrix);
      if (op===ops.paintFormXObjectBegin && args[0]) matrix=pdfjsLib.Util.transform(matrix,args[0]);
    } else if (op===ops.restore || op===ops.paintFormXObjectEnd) matrix=stack.pop() || view.transform;
    else if (op===ops.transform) matrix=pdfjsLib.Util.transform(matrix,args);
    else if (op===ops.constructPath) {
      const data=args[1]?.[0], stroke=strokes.has(args[0]);
      if (!data?.length || (!stroke && args[0]!==ops.fill && args[0]!==ops.eoFill)) continue;
      budget-=data.length;
      if (budget<0) return [];
      path(data,stroke);
    }
  }

  // Join segments of the same border, preserving gaps between separate tables.
  function merge(lines) {
    const result=[];
    lines.sort((a,b)=>a.at-b.at);
    for (let i=0;i<lines.length;) {
      const at=lines[i].at;
      let j=i+1;
      while (j<lines.length && lines[j].at-at<=tolerance) j++;
      let last;
      for (const line of lines.slice(i,j).sort((a,b)=>a.start-b.start)) {
        if (last && line.start<=last.end+tolerance) last.end=Math.max(last.end,line.end);
        else {
          last={...line,at};
          result.push(last);
        }
      }
      i=j;
    }
    return result;
  }
  const rows=merge(horizontal),cols=merge(vertical);
  if (rows.length*cols.length>750000) return [];
  function root(line) {
    while (line.parent) {
      if (line.parent.parent) line.parent=line.parent.parent;
      line=line.parent;
    }
    return line;
  }
  for (const row of rows) for (const col of cols) {
    if (row.start>col.at+tolerance || row.end<col.at-tolerance ||
        col.start>row.at+tolerance || col.end<row.at-tolerance) continue;
    const a=root(row), b=root(col);
    if (a!==b) b.parent=a;
  }
  const groups=new Map();
  function group(line) {
    const key=root(line);
    if (!groups.has(key)) groups.set(key,{rows:[],cols:[]});
    return groups.get(key);
  }
  for (const row of rows) group(row).rows.push(row);
  for (const col of cols) group(col).cols.push(col);

  // Every divider must span the entire grid. Never invent missing cell edges.
  function spans(lines,edges) {
    return lines.every((l,i)=>(!i || l.at-lines[i-1].at>=6) &&
      Math.abs(l.start-edges[0])<=tolerance && Math.abs(l.end-edges.at(-1))<=tolerance);
  }
  const grids=[];
  for (const {rows,cols} of groups.values()) {
    if (rows.length<3 || cols.length<3 || cols.length>64 || rows.length*cols.length>3000) continue;
    const xs=cols.map(l=>l.at), ys=rows.map(l=>l.at);
    if (xs[0]<-tolerance || ys[0]<-tolerance ||
        xs.at(-1)>view.width+tolerance || ys.at(-1)>view.height+tolerance) continue;
    if (spans(rows,xs) && spans(cols,ys)) grids.push({xs,ys});
  }
  return grids;
}
