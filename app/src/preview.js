// Sandboxed preview of the generated document.
//
// The iframe runs with an opaque origin (sandbox="allow-scripts ..." and no
// allow-same-origin). That is the safe choice, but it means `localStorage`
// THROWS inside the frame. So we inject a tiny runtime as the first script in
// the document which:
//   - installs an in-memory localStorage/sessionStorage shim, seeded from the
//     project's saved app-data and mirrored back out via postMessage, so the
//     generated app really does persist across previews and reloads;
//   - forwards console output and uncaught errors/rejections to the builder so
//     we can show a real output panel;
//   - announces when the document is ready.
//
// The runtime is injected at preview time only — the document the user
// downloads or copies out never contains it.

const RUNTIME = [
  "(function(){",
  "var SEED=__SEED__, ID=__ID__;",
  "var mem={};",
  "try{ if(SEED&&typeof SEED==='object'){ for(var k in SEED){ if(Object.prototype.hasOwnProperty.call(SEED,k)) mem[k]=SEED[k]; } } }catch(e){}",
  "function post(type,data){ try{ if(parent!==window) parent.postMessage({__forge:1,type:type,id:ID,data:data},'*'); }catch(e){} }",
  "var store={",
  " getItem:function(k){ k=String(k); return Object.prototype.hasOwnProperty.call(mem,k)?mem[k]:null; },",
  " setItem:function(k,v){ mem[String(k)]=String(v); post('store',{op:'set',k:String(k),v:String(v)}); },",
  " removeItem:function(k){ delete mem[String(k)]; post('store',{op:'del',k:String(k)}); },",
  " clear:function(){ mem={}; post('store',{op:'clear'}); },",
  " key:function(i){ var ks=Object.keys(mem); return (i>=0&&i<ks.length)?ks[i]:null; }",
  "};",
  "Object.defineProperty(store,'length',{get:function(){ return Object.keys(mem).length; }});",
  "var needShim=false; try{ void window.localStorage; }catch(e){ needShim=true; }",
  "if(needShim){ ['localStorage','sessionStorage'].forEach(function(n){ try{ Object.defineProperty(window,n,{configurable:true,value:store}); }catch(e){} }); }",
  "function fmt(v){",
  " if(v===null) return 'null'; if(v===undefined) return 'undefined';",
  " var t=typeof v; if(t==='string') return v; if(t==='number'||t==='boolean') return String(v);",
  " if(v instanceof Error) return v.name+': '+v.message;",
  " if(window.Element&&v instanceof Element) return '<'+v.tagName.toLowerCase()+'>';",
  " try{ var s=JSON.stringify(v); return s===undefined?String(v):s; }catch(e){ return String(v); }",
  "}",
  "['log','info','warn','error','debug'].forEach(function(level){",
  " var orig=console[level]?console[level].bind(console):null;",
  " console[level]=function(){",
  "  try{ var parts=[]; for(var i=0;i<arguments.length;i++) parts.push(fmt(arguments[i])); post('console',{level:level,text:parts.join(' ').slice(0,2000)}); }catch(e){}",
  "  if(orig) orig.apply(null,arguments);",
  " };",
  "});",
  "window.addEventListener('error',function(e){",
  " if(!e.message&&e.target&&e.target!==window){ var s=e.target.src||e.target.href; if(s) post('console',{level:'error',text:'Failed to load '+s}); return; }",
  " var msg=String(e.message||'error').replace(/^Uncaught\\s+/,'');",
  " var where=''; try{ if(e.filename) where=' ('+String(e.filename).split('/').pop()+':'+e.lineno+':'+e.colno+')'; }catch(x){}",
  " var stack=''; try{ if(e.error&&e.error.stack) stack=String(e.error.stack).split('\\n').slice(0,3).join('\\n'); }catch(x){}",
  " post('console',{level:'error',text:'Uncaught '+msg+where+(stack?'\\n'+stack:''),stack:stack});",
  "},true);",
  "window.addEventListener('unhandledrejection',function(e){",
  " var r=e.reason; post('console',{level:'error',text:'Unhandled rejection: '+((r&&(r.message||r))||String(r))});",
  "});",
  "var TRACE=[],traceTimer=0;",
  "function sig(){ try{ var t=(document.body&&document.body.textContent)||''; var h=0; for(var i=0;i<t.length;i++){ h=(h*31+t.charCodeAt(i))|0; } return document.getElementsByTagName('*').length+'|'+t.length+'|'+h+'|'+((document.body&&document.body.className)||'')+'|'+(document.documentElement.className||''); }catch(e){ return ''; } }",
  "function ws(s){ var t=String(s==null?'':s); t=t.split(String.fromCharCode(10)).join(' ').split(String.fromCharCode(13)).join(' ').split(String.fromCharCode(9)).join(' '); while(t.indexOf('  ')>=0) t=t.split('  ').join(' '); return t.trim(); }",
  "function tracePost(){ if(traceTimer) return; traceTimer=setTimeout(function(){ traceTimer=0; post('trace',{items:TRACE.slice(-40)}); },250); }",
  "function trace(kind,text){ try{ text=ws(text); if(!text) return; TRACE.push(kind+' '+text.slice(0,300)); if(TRACE.length>40) TRACE.shift(); tracePost(); }catch(e){} }",
  "function elDesc(el){",
  " if(!el||!el.tagName) return '?';",
  " var d=el.tagName.toLowerCase();",
  " try{ if(el.id) d+='#'+el.id; var c=ws((el.getAttribute&&el.getAttribute('class'))||'').split(' ').filter(Boolean).slice(0,2).join('.'); if(c) d+='.'+c; }catch(e){}",
  " var lb=''; try{ lb=(el.getAttribute&&(el.getAttribute('aria-label')||el.getAttribute('title')||el.getAttribute('name')||el.getAttribute('placeholder')))||''; }catch(e){}",
  " if(!lb){ try{ lb=el.textContent||''; }catch(e){} }",
  " lb=ws(lb); if(lb) d=d+' '+lb.slice(0,44);",
  " return d;",
  "}",
  "function hitTarget(t){ var e=t,n=0; while(e&&e!==document&&n<4){ try{ var tag=e.tagName; if(tag==='BUTTON'||tag==='A'||tag==='INPUT'||tag==='SELECT'||tag==='TEXTAREA'||tag==='LABEL'||tag==='SUMMARY') return e; var r=e.getAttribute&&e.getAttribute('role'); if(r==='button'||r==='tab'||r==='menuitem'||e.onclick||e.id) return e; }catch(x){} e=e.parentElement; n++; } return t; }",
  "document.addEventListener('click',function(e){ try{ var t=hitTarget(e.target); var d=elDesc(t); if(t&&t.disabled) d=d+' (disabled)'; trace('click',d); var before=sig(); setTimeout(function(){ if(sig()===before) trace('result','nothing on the page changed in the 400ms after that click'); },400); }catch(x){} },true);",
  "document.addEventListener('change',function(e){ try{ var t=e.target; if(!t||!t.tagName) return; var tag=t.tagName; if(tag==='INPUT'||tag==='SELECT'||tag==='TEXTAREA'){ var v=(t.type==='password')?'(hidden)':String(t.value==null?'':t.value).slice(0,60); trace('set',elDesc(t)+' = '+JSON.stringify(v)); } }catch(x){} });",
  "document.addEventListener('submit',function(e){ try{ trace('submit',elDesc(e.target)); }catch(x){} },true);",
  "document.addEventListener('keydown',function(e){ try{ if(e.key==='Enter'||e.key==='Escape'){ trace('key',e.key+' in '+elDesc(hitTarget(e.target))); } }catch(x){} },true);",
  "window.addEventListener('error',function(e){ try{ if(e.message) trace('error','Uncaught '+e.message); }catch(x){} },true);",
  "window.addEventListener('unhandledrejection',function(e){ try{ var r=e.reason; trace('error','Unhandled rejection: '+((r&&(r.message||r))||String(r))); }catch(x){} });",
  "['error'].forEach(function(level){ var prev=console[level]; console[level]=function(){ try{ var p=[]; for(var i=0;i<arguments.length;i++) p.push(fmt(arguments[i])); trace('error',p.join(' ')); }catch(e){} if(prev) prev.apply(null,arguments); }; });",
  "function ready(){",
  " var d=document.documentElement,b=document.body,r={};",
  " try{",
  "  var t=''; try{ t=String((b&&b.innerText)||'').replace(/\\s+/g,' ').trim(); }catch(x){}",
  "  var bg=''; try{ bg=getComputedStyle(b).backgroundColor||''; }catch(x){}",
  "  var dups=[]; try{ var seen={},all=d.getElementsByTagName('*'); for(var i=0;i<all.length;i++){ var aid=all[i].id; if(aid){ if(seen[aid]){ if(dups.indexOf(aid)<0&&dups.length<8) dups.push(aid); } else seen[aid]=1; } } }catch(x){}",
  "  r={w:window.innerWidth,h:window.innerHeight,cw:d?d.clientWidth:0,ch:d?d.clientHeight:0,sw:d?d.scrollWidth:0,sh:d?d.scrollHeight:0,",
  "   nodes:d?d.getElementsByTagName('*').length:0,title:document.title||'',text:t.slice(0,300),bg:bg,dupIds:dups};",
  " }catch(e){}",
  " post('ready',r);",
  "}",
  "if(document.readyState==='complete') setTimeout(ready,0); else window.addEventListener('load',ready);",
  "var pickArmed=false;",
  "function pickDisarm(){ pickArmed=false; try{ document.documentElement.style.cursor=''; }catch(x){} }",
  "document.addEventListener('click',function(e){ try{ if(!pickArmed) return; pickDisarm(); e.preventDefault(); e.stopPropagation(); var h=''; try{ h=String(e.target&&e.target.outerHTML||'').slice(0,600); }catch(x){} post('pick',{desc:elDesc(e.target),html:h}); }catch(x){} },true);",
  "document.addEventListener('keydown',function(e){ try{ if(pickArmed&&e.key==='Escape') pickDisarm(); }catch(x){} },true);",
  "var dbSeq=0,dbPending={},dbSubs={},dbReady=null;",
  "function dbPost(msg){ try{ if(parent!==window) parent.postMessage({__forge:1,type:'db',id:ID,data:msg},'*'); }catch(e){} }",
  "dbReady=new Promise(function(res){ var done=false; function fin(v){ if(done) return; done=true; res(v); } var to=setTimeout(function(){ fin(false); },2500); dbPending.__hello={res:function(){ clearTimeout(to); fin(true); },rej:function(){ clearTimeout(to); fin(false); },timer:to}; try{ dbPost({reqId:'__hello',op:'hello'}); }catch(e){ fin(false); } });",
  "function dbCall(op,args){ return dbReady.then(function(ok){ if(!ok) throw new Error('LovaDB indisponível nesta página'); return new Promise(function(res,rej){ var id='r'+(++dbSeq); var to=setTimeout(function(){ delete dbPending[id]; rej(new Error('LovaDB timeout')); },15000); dbPending[id]={res:function(v){ clearTimeout(to); res(v); },rej:function(e){ clearTimeout(to); rej(e); },timer:to}; dbPost({reqId:id,op:op,args:args||{}}); }); }); }",
  "window.LovaDB={",
  " ready:function(){ return dbReady; },",
  " get:function(col,key){ return dbCall('get',{col:col,key:key}).then(function(r){ return (r&&r.value!==undefined)?r.value:null; }); },",
  " put:function(col,key,value){ return dbCall('put',{col:col,key:key,value:value}).then(function(){ return true; }); },",
  " list:function(col,opts){ opts=opts||{}; return dbCall('list',{col:col,after:opts.after||'',limit:opts.limit||50}); },",
  " del:function(col,key){ return dbCall('del',{col:col,key:key}).then(function(){ return true; }); },",
  " subscribe:function(col,cb){ var t='sub:'+col; var arr=dbSubs[t]||(dbSubs[t]=[]); arr.push(cb); try{ dbPost({reqId:'s'+(++dbSeq),op:'sub',args:{col:col}}); }catch(e){} return function(){ try{ var a=dbSubs[t]||[]; var ix=a.indexOf(cb); if(ix>=0) a.splice(ix,1); if(!a.length) dbPost({reqId:'u'+(++dbSeq),op:'unsub',args:{col:col}}); }catch(e){} }; }",
  "};",
  "window.addEventListener('message',function(e){ try{ if(e.data&&e.data.__forgeCmd==='measure') ready(); else if(e.data&&e.data.__forgeCmd==='pick'){ pickArmed=true; try{ document.documentElement.style.cursor='crosshair'; }catch(x){} } else if(e.data&&e.data.__forgeCmd==='unpick'){ pickDisarm(); } else if(e.data&&e.data.__forgeCmd==='db-res'){ var p=dbPending[e.data.reqId]; if(p){ delete dbPending[e.data.reqId]; try{ clearTimeout(p.timer); }catch(x){} if(e.data.ok){ p.res(e.data.payload); }else{ var em='LovaDB erro'; try{ if(e.data.payload&&e.data.payload.error) em=String(e.data.payload.error); }catch(x){} p.rej(new Error(em)); } } } else if(e.data&&e.data.__forgeCmd==='db-pub'){ var arr=dbSubs['sub:'+e.data.col]||[]; for(var i=0;i<arr.length;i++){ try{ arr[i](e.data.event); }catch(x){} } } }catch(x){} });",
  "})();",
].join("\n");

// The runtime is injected inline immediately after <head>, so every source line
// below <head> is shifted down by exactly this many lines in the iframe's
// document. Subtracting it turns a reported `about:srcdoc:LINE:COL` back into a
// line number in the user's own document — which is how a repair pass knows
// where a runtime error actually is. (The replacements below add no newlines,
// so the injected tag has the same newline count as RUNTIME.)
export const RUNTIME_NEWLINES = (RUNTIME.match(/\n/g) || []).length;

function injectRuntime(html, scriptTag) {
  const head = html.match(/<head\b[^>]*>/i);
  if (head) {
    const at = head.index + head[0].length;
    return html.slice(0, at) + scriptTag + html.slice(at);
  }
  const root = html.match(/<html\b[^>]*>/i);
  if (root) {
    const at = root.index + root[0].length;
    return html.slice(0, at) + scriptTag + html.slice(at);
  }
  const doctype = html.match(/<!doctype[^>]*>/i);
  if (doctype) {
    const at = doctype.index + doctype[0].length;
    return html.slice(0, at) + scriptTag + html.slice(at);
  }
  return scriptTag + html;
}

export function buildSrcdoc(html, { id = "", seed = {} } = {}) {
  let seedJson = "{}";
  try {
    seedJson = JSON.stringify(seed && typeof seed === "object" ? seed : {}).replace(/</g, "\\u003c");
  } catch (e) {
    seedJson = "{}";
  }
  const src = RUNTIME.replace("__SEED__", seedJson).replace("__ID__", JSON.stringify(String(id)));
  const tag = "<script data-forge-runtime>" + src + "</scr" + "ipt>";
  return injectRuntime(String(html || ""), tag);
}

export const SANDBOX = "allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock";

export function createPreview(frame, { onMessage } = {}) {
  let last = null;
  const listener = (e) => {
    if (e.source !== frame.contentWindow) return;
    const d = e.data;
    if (!d || !d.__forge) return;
    if (onMessage) onMessage(d);
  };
  window.addEventListener("message", listener);
  return {
    frame,
    load(html, opts) {
      last = buildSrcdoc(html, opts);
      frame.srcdoc = last;
    },
    clear() {
      last = null;
      frame.srcdoc = '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;background:transparent"></body></html>';
    },
    reload() {
      if (last == null) return;
      frame.srcdoc = "";
      requestAnimationFrame(() => {
        frame.srcdoc = last;
      });
    },
    // Ask the frame to re-measure itself (layout, node count, visible text) —
    // used after device/viewport changes so the layout audit stays accurate.
    measure() {
      try {
        frame.contentWindow.postMessage({ __forgeCmd: "measure" }, "*");
      } catch (e) {}
    },
    // Arm one-shot element picking: the next click in the frame is captured
    // (not delivered to the app) and reported back with a description plus a
    // snippet of the element's own markup, so the chat can target the change.
    pick() {
      try {
        frame.contentWindow.postMessage({ __forgeCmd: "pick" }, "*");
      } catch (e) {}
    },
    unpick() {
      try {
        frame.contentWindow.postMessage({ __forgeCmd: "unpick" }, "*");
      } catch (e) {}
    },
    destroy() {
      window.removeEventListener("message", listener);
    },
  };
}
