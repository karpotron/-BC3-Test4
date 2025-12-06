
// app_fix_hierarchy.js - Build exact hierarchy from ~D records, attach ~C partidas and ~M mediciones.
// Uses D records as definitive tree edges where available.

const fileInput = document.getElementById('fileInput');
const status = document.getElementById('status');
const listContainer = document.getElementById('listContainer');
const breadcrumb = document.getElementById('breadcrumb');
const upBtn = document.getElementById('upBtn');
const detailModal = document.getElementById('detailModal');
const detailContent = document.getElementById('detailContent');
const closeDetail = document.getElementById('closeDetail');

let root = {code:'ROOT', title:'ROOT', children:[], partidas: []};
let nodeMap = {}; // code -> node
let navStack = [];

fileInput.addEventListener('change', async (e)=>{
  const f = e.target.files[0];
  if (!f) return;
  status.textContent = `Leyendo ${f.name}...`;
  const buf = await f.arrayBuffer();
  let text;
  try { text = new TextDecoder('utf-8').decode(buf); if(!text.includes('~')) throw 'no-tilde'; }
  catch(_) { text = new TextDecoder('iso-8859-1').decode(buf); }
  buildFromText(text);
  navStack = [root];
  renderCurrent();
  status.textContent = 'Parseado con jerarquía (~D).';
});

function buildFromText(text) {
  text = text.replace(/\r\n/g,'\n').replace(/\r/g,'\n');
  const lines = text.split('\n');
  const records = [];
  let cur = null;
  for (const ln of lines) {
    if (ln.startsWith('~')) { if (cur) records.push(cur); cur = ln; }
    else { if (cur===null) { if (ln.trim()==='') continue; cur=ln; } else cur+= '\n'+ln; }
  }
  if (cur) records.push(cur);

  const Dlist = [], Clist = [], Mlist = [], Tlist = [];
  for (const r of records) {
    const m = r.match(/^~([A-Z0-9_]+)\|(.*)$/s);
    if (!m) continue;
    const tag = m[1], rest = m[2];
    const fields = rest.split('|');
    if (tag==='D') Dlist.push({raw:r, fields});
    else if (tag==='C') Clist.push({raw:r, fields});
    else if (tag==='M') Mlist.push({raw:r, fields});
    else if (tag==='T') Tlist.push({raw:r, fields});
  }

  // create nodes from Tlist (titles) and also ensure synthetic nodes from D entries
  nodeMap = {};
  // create node helper
  function makeNode(code, title) {
    code = (code||'').toString().replace('#','').trim();
    if (!code) return null;
    if (!nodeMap[code]) nodeMap[code] = {code, title: title||'', children: [], partidas: []};
    else if (title) nodeMap[code].title = nodeMap[code].title || title;
    return nodeMap[code];
  }
  for (const t of Tlist) {
    const code = (t.fields[0]||'').replace('#','').trim();
    const title = (t.fields[1]||'').trim();
    if (code) makeNode(code, title);
  }
  // parse D records for explicit parent->children lists
  // D record format: D|PARENT#|CHILD1\1\CHILD2\1\...|  we'll extract uppercase tokens like A0301 etc.
  for (const d of Dlist) {
    const parentRaw = (d.fields[0]||'').toString();
    const parentCode = parentRaw.replace('#','').trim();
    if (!parentCode) continue;
    makeNode(parentCode,''); // ensure parent exists
    // join remaining fields to parse children tokens inside backslash-separated block
    const joined = d.fields.slice(1).join('|');
    // find tokens like A030201 or A01 etc
    const tokens = Array.from(joined.matchAll(/([A-Z][A-Z0-9]{2,})/g)).map(m=>m[1]);
    // tokens may include numbers; safer: also match A\d+(\.\d+)? or similar
    // attach children nodes
    for (const tk of tokens) {
      const child = makeNode(tk,'');
      if (child && nodeMap[parentCode]) {
        nodeMap[parentCode].children.push(child);
        child._parent = nodeMap[parentCode];
      }
    }
  }

  // build root: top-level nodes are those without _parent and code starting with A
  root = {code:'ROOT', title:'ROOT', children: [], partidas: []};
  for (const code in nodeMap) {
    const n = nodeMap[code];
    if (!n._parent) {
      // choose to place A* at root preserving numeric order by code
      if (/^A\d+/.test(n.code)) root.children.push(n);
      else root.children.push(n);
    }
  }
  // sort root children by code
  root.children.sort((a,b)=>a.code.localeCompare(b.code, undefined, {numeric:true}));

  // attach partidas (~C) to exact node by code prefix or exact match using nodeMap and D structure
  const partidas = [];
  for (const c of Clist) {
    const code = (c.fields[0]||'').trim();
    const unidad = (c.fields[1]||'').trim();
    const desc = (c.fields[2]||'').trim();
    const precio = (c.fields[3]||'').trim();
    const obj = {code, unidad, desc, precio, mediciones: []};
    partidas.push(obj);
    // find node: exact match, else find node that lists the code in its children (D mapping)
    let attached = false;
    // direct node exact
    if (nodeMap[code]) { nodeMap[code].partidas.push(obj); attached=true; }
    else {
      // find node whose children include this code
      for (const k in nodeMap) {
        const n = nodeMap[k];
        if (n.children && n.children.find(ch => ch.code === code)) {
          n.partidas.push(obj); attached=true; break;
        }
      }
    }
    if (!attached) {
      // Try prefix match: find deepest node whose code is prefix of partida code
      let best=null, bestLen=0;
      for (const k in nodeMap) {
        if (code.startsWith(k) && k.length>bestLen) { best=nodeMap[k]; bestLen=k.length; }
      }
      if (best) { best.partidas.push(obj); attached=true; }
    }
    if (!attached) {
      // fallback: attach to root
      root.partidas.push(obj);
    }
  }

  // parse M records and attach totals to partidas by exact code matching in raw or fields
  for (const m of Mlist) {
    const raw = m.raw;
    // try find pattern like \A030201 or fields that match a partida code
    let found=null;
    for (const p of partidas) {
      if (raw.includes(p.code)) { found=p; break; }
    }
    if (!found) {
      for (const f of m.fields) {
        for (const p of partidas) {
          if (f.includes(p.code)) { found=p; break; }
        }
        if (found) break;
      }
    }
    if (!found) continue;
    // extract numeric tokens and heuristically choose total (last numeric token)
    const nums = Array.from(raw.matchAll(/[-+]?\d+[.,]?\d*/g)).map(x=>x[0].replace(',','.')).map(Number);
    let total = null;
    if (nums.length) total = nums[nums.length-1];
    // also check fields
    for (const f of m.fields) {
      const fn = f.replace(',','.').trim();
      if (/^-?\d+(\.\d+)?$/.test(fn)) { total = parseFloat(fn); break; }
    }
    if (total!==null) found.mediciones.push({raw, total});
  }

  // sort children and partidas preserving code numeric order
  function sortNode(n) {
    if (n.children) n.children.sort((a,b)=>a.code.localeCompare(b.code, undefined, {numeric:true}));
    if (n.partidas) n.partidas.sort((a,b)=>a.code.localeCompare(b.code, undefined, {numeric:true}));
    if (n.children) for (const c of n.children) sortNode(c);
  }
  sortNode(root);
}

function renderCurrent() {
  listContainer.innerHTML = '';
  const current = navStack[navStack.length-1];
  breadcrumb.textContent = navStack.map(n=>n.title || n.code || 'Inicio').join(' › ');
  upBtn.style.display = navStack.length>1 ? 'inline-block' : 'none';
  // show children first
  if (current.children && current.children.length) {
    for (const c of current.children) {
      const el = document.createElement('div'); el.className='node';
      const left = document.createElement('div'); left.className='left';
      left.innerHTML = `<strong>${c.title||c.code}</strong><div class="codeTag">${c.code}</div>`;
      const right = document.createElement('div'); right.className='right';
      right.innerHTML = `${c.partidas.length} partidas`;
      el.appendChild(left); el.appendChild(right);
      el.onclick = ()=> { navStack.push(c); renderCurrent(); };
      listContainer.appendChild(el);
    }
  }
  // then partidas at this level
  if (current.partidas && current.partidas.length) {
    for (const p of current.partidas) {
      const el = document.createElement('div'); el.className='node';
      const left = document.createElement('div'); left.className='left';
      left.innerHTML = `<strong>${p.desc}</strong><div class="codeTag">${p.code}</div>`;
      const right = document.createElement('div'); right.className='right';
      const total = (p.mediciones||[]).reduce((s,m)=>s+(m.total||0),0);
      const precio = parseFloat((p.precio||'').replace(',','.'))||0;
      const importe = precio && total ? (precio*total).toFixed(2) : '';
      right.innerHTML = `<div>${total} ${p.unidad||''}</div><div>${precio?precio.toFixed(2):''}</div><div>${importe}</div>`;
      const btn = document.createElement('button'); btn.className='button'; btn.textContent='Detalle';
      btn.onclick = (ev)=>{ ev.stopPropagation(); showDetail(p); };
      el.appendChild(left); el.appendChild(right); el.appendChild(btn);
      listContainer.appendChild(el);
    }
  }
}

upBtn.addEventListener('click', ()=>{ if (navStack.length>1) { navStack.pop(); renderCurrent(); } });
closeDetail.addEventListener('click', ()=> detailModal.classList.add('hidden'));

function showDetail(p) {
  detailModal.classList.remove('hidden');
  let html = `<h3>${p.desc} — ${p.code}</h3>`;
  html += `<div class="sectionCard"><div class="detailRow"><div>Cantidad total</div><div>${(p.mediciones||[]).reduce((s,m)=>s+(m.total||0),0)}</div></div>`;
  html += `<div class="detailRow"><div>Precio unitario</div><div>${p.precio||''}</div></div>`;
  const total = (p.mediciones||[]).reduce((s,m)=>s+(m.total||0),0);
  const precio = parseFloat((p.precio||'').replace(',','.'))||0;
  html += `<div class="detailRow"><div>Importe</div><div>${precio && total ? (precio*total).toFixed(2) : ''}</div></div></div>`;
  if (p.mediciones && p.mediciones.length) {
    html += '<h4>Mediciones</h4>';
    for (const m of p.mediciones) html += `<div class="sectionCard"><div>${m.total}</div><pre style="white-space:pre-wrap">${m.raw}</pre></div>`;
  }
  detailContent.innerHTML = html;
}
