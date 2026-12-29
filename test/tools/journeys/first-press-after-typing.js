#!/usr/bin/env node
'use strict';
// One press on each control of the page, twice: on a page nothing was typed in,
// and right after typing in another block (not committed yet). The outcome
// (focus, open menus, notice, block count) has to be the same.
//   node test/tools/journeys/first-press-after-typing.js [control]
// Red until D16, D17, D18 (defects.js) are fixed.
const { open, runAll, wait } = require('./lib.js');
process.setMaxListeners(0);
const {assets}=require('./types.js');
const D='---\ntitle: Spec\n---\n\n# T\n\nTop.\n\n## Sec two\n\n- [ ] task\n\n| A | B |\n|---|---|\n| c1 | c2 |\n| d1 | d2 |\n\n```c\nint a;\n```\n\n```wavedrom\n{signal:[{name:"clk",wave:"p..."}]}\n```\n\n```mermaid\ngraph LR; A-->B\n```\n\n![](a.png)\n\n![x](a.drawio)\n\n<details><summary>sum</summary>body</details>\n\n$$\nx^2\n$$\n\nLinky [lnk](http://a.b) and $q$ end[^1].\n\n> quo\n\n> [!NOTE]\n> nn\n\nLast.\n\n[^1]: note\n';
const C={ // [hover selector, press selector or fn]
 capTable:[,'.ed-block[data-block-type=table] .ed-cap-slot'],capFig:[,'.ed-cap-slot[data-kind=fig]'],
 wave:['.wavedrom-diagram','.ed-wave-edit-btn'],dia:['.mermaid svg, [class*=mermaid] svg','.ed-diagram-edit-btn'],
 lang:['pre code','[class*=lang]'],copy:['pre code','[class*=copy]'],
 imgAlt:['img','.ed-imgtb-btn >> text=替代文字'],imgCap:['img','.ed-imgtb-btn >> text=圖說'],imgDel:['img','.ed-imgtb-btn >> text=刪除'],
 check:[,'.ed-li-check'],math:[,'.katex-display .katex-html'],chip:[,'p .katex'],fm:[,'.ed-fm-field'],fmAdd:[,'[class*=ed-fm-add]'],
 details:[,'summary'],link:[,'a[href="http://a.b"]'],toc:[,'aside a[href*=sec], nav a[href*=sec]'],
 colGrip:['td >> text=c1','.ed-te-grip-col'],rowGrip:['td >> text=c1','.ed-te-grip-row'],
 quote:[,'blockquote >> text=quo'],callout:[,'text=nn'],fn:[,'text=note'],figs:[,'#ed-figs, [class*=cap-status], [class*=ed-figstatus]'],
};
const snap=d=>d.page.evaluate(()=>{const v=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden';const a=document.activeElement;return {act:a.tagName+'.'+String(a.className).split(' ').slice(0,2).join('.'),menus:[...document.querySelectorAll('[role=menu],[role=dialog],[role=listbox],textarea,input,[class*=panel],[class*=pop]')].filter(v).map(e=>e.tagName+'.'+String(e.className).split(' ')[0]).filter((x,i,s)=>s.indexOf(x)===i).join(),msg:(document.querySelector('.ed-conflict .ed-msg-text')||{}).textContent||'',sel:document.querySelectorAll('.ed-selected,.ed-wys-cell-sel,[class*=cell-selected]').length,open:!!document.querySelector('details[open]'),n:document.querySelectorAll('.ed-block').length,chk:document.querySelectorAll('.ed-li-check:checked,[aria-checked=true]').length}});
const one=async(k,dirty)=>{const d=await open(D,{assets,ctx:{viewport:{width:1400,height:900},deviceScaleFactor:1}});try{const [h,p]=C[k];await d.click('Top.');if(dirty)await d.type('x');
 if(h){const l=d.page.locator(h).first();await l.scrollIntoViewIfNeeded({timeout:3000});const b=await l.boundingBox();await d.page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:4});await wait(300)}
 const ls=d.page.locator(p);let l=null;for(let i=0;i<await ls.count()&&!l;i++)if(await ls.nth(i).isVisible())l=ls.nth(i);if(!l)return 'NOCTRL';if(!h)await l.scrollIntoViewIfNeeded({timeout:3000});const b=await l.boundingBox();const pt=[b.x+Math.min(b.width/2,30),b.y+b.height/2];
 await d.page.mouse.move(pt[0],pt[1],{steps:3});await wait(80);await d.page.mouse.down();await d.page.mouse.up();await d.quiet();await wait(500);return JSON.stringify(await snap(d))}catch(e){return 'ERR '+e.message.slice(0,120)}finally{await d.close()}};
const ks=Object.keys(C).filter(k=>!process.argv[2]||new RegExp(process.argv[2]).test(k));process.argv.length=2;
runAll(ks.map(k=>[k,async()=>{const a=await one(k,0),b=await one(k,1);if(/^(ERR|NOCTRL)/.test(a)||a!==b)throw new Error('nothing typed '+a+'\n       just typed    '+b)}]),4).then((n) => process.exit(n ? 1 : 0));
