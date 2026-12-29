#!/usr/bin/env node
'use strict';
// Every block type x drag first / last / up, another block over it, 上移, 下移,
// 建立副本, 刪除; each then undone, redone and reopened. Asserts the exact file.
//   node test/tools/journeys/block-actions.js [type]
// html is red until D04 (defects.js) is fixed.
const { open, runAll } = require('./lib.js');
const { T, assets } = require('./types.js');
const J=(...a)=>a.join('\n\n')+'\n';
const list=[];
// A copied item joins its list. A blank row has no text to tell it apart by, so it is left out.
const COPY = { ul: '- item Xx\n- item Xx', ol: '1. item Xx\n2. item Xx', task: '- [ ] item Xx\n- [ ] item Xx' };
for(const k of Object.keys(T)){ if(k==='blank') continue; const [x,f]=T[k]; const doc=J('# D','Alpha.',x,'Omega.');
 const ops={
  dragFirst:[async d=>d.drag(f,0,'top'),J(x,'# D','Alpha.','Omega.')],
  dragLast:[async d=>d.drag(f,'Omega.','bottom'),J('# D','Alpha.','Omega.',x)],
  dragUp:[async d=>d.drag(f,'Alpha.','top'),J('# D',x,'Alpha.','Omega.')],
  otherOver:[async d=>d.drag('Omega.',f,'top'),J('# D','Alpha.','Omega.',x)],
  menuUp:[async d=>d.menu(f,'上移'),J('# D',x,'Alpha.','Omega.')],
  menuDown:[async d=>d.menu(f,'下移'),J('# D','Alpha.','Omega.',x)],
  dup:[async d=>d.menu(f,'建立副本'),COPY[k]?J('# D','Alpha.',COPY[k],'Omega.'):J('# D','Alpha.',x,x,'Omega.')],
  del:[async d=>d.menu(f,'刪除'),J('# D','Alpha.','Omega.')],
 };
 list.push([k,async()=>{ const bad=[];
  for(const o of Object.keys(ops)){ let d; try{ d=await open(doc,{assets});
    const r=await ops[o][0](d); const got=await d.save(); const n=await d.notice(); const a=await d.blocks();
    let m=[]; if(got!==ops[o][1]) m.push('disk '+JSON.stringify(got)+(d.noSave?' (nosave)':'')+' want '+JSON.stringify(ops[o][1]));
    if(n) m.push('notice '+n);
    await d.key('Control+z'); const u=await d.save(); if(u!==doc&&got!==doc) m.push('undo '+JSON.stringify(u));
    await d.key('Control+Shift+z'); const re=await d.save(); if(re!==got) m.push('redo '+JSON.stringify(re));
    await d.reopen(); const b=await d.blocks(); if(JSON.stringify(a)!==JSON.stringify(b)) m.push('reopen '+JSON.stringify(a)+' vs '+JSON.stringify(b));
    if(d.errors.length) m.push('err '+d.errors); if(m.length) bad.push(o+': '+m.join('\n        '));
  }catch(e){bad.push(o+': THROW '+String(e.message).split('\n')[0])} finally{ if(d) await d.close()} }
  if(bad.length) throw new Error(bad.join('\n')); }]);
}
runAll(list, 4).then((n) => process.exit(n ? 1 : 0));
