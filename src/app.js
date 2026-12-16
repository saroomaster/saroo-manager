{
'use strict';
const C = window.SarooCore;
const BOX = window.BOXART_NAMES || [];
const BOXSER = window.BOXART_SERIALS || {};
const RAW_BOX = 'https://raw.githubusercontent.com/libretro-thumbnails/Sega_-_Saturn/master/Named_Boxarts/';
const REC_SRC = [
  ['williamdsw', 'https://raw.githubusercontent.com/williamdsw/saroo-configuration-list/master/saroocfg.txt'],
  ['tpunix', 'https://raw.githubusercontent.com/tpunix/SAROO/master/doc/saroocfg.txt'],
];
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ------------------------------------------------------------------ estado
const S = {
  root: null, saroo: null, ro: false,
  cfg: null, cfgExists: false, cfgDirty: false,
  coverU8: null, coverEntries: [], coverMods: new Map(), coverDirty: false,
  games: [], cardIssues: [], saves: [], savesSize: 0, files: {},
  rec: null, filter: 'todos', query: '', tab: 'jogos',
};
const coverKey = (id, hash) => id + '~' + C.hex8(hash);

// ------------------------------------------------------------------ acesso a pastas
class FSDir {
  constructor(h) { this.h = h; this.name = h.name; this.canWrite = true; }
  async entries() { const o = []; for await (const [n, h] of this.h.entries()) o.push({ name: n, kind: h.kind, h }); return o; }
  async _find(name, kind) {
    try { return kind === 'directory' ? await this.h.getDirectoryHandle(name) : await this.h.getFileHandle(name); } catch (e) { }
    const lc = name.toLowerCase();
    for (const e of await this.entries()) if (e.kind === kind && e.name.toLowerCase() === lc) return e.h;
    return null;
  }
  async dir(name) { const h = await this._find(name, 'directory'); return h ? new FSDir(h) : null; }
  async file(name) { const h = await this._find(name, 'file'); return h ? h.getFile() : null; }
  async mkdir(name) { return new FSDir(await this.h.getDirectoryHandle(name, { create: true })); }
  async write(name, data) {
    const h = (await this._find(name, 'file')) || await this.h.getFileHandle(name, { create: true });
    const w = await h.createWritable(); await w.write(data); await w.close();
  }
}
class VDir {
  constructor(name) { this.name = name; this.d = new Map(); this.f = new Map(); this.canWrite = false; }
  async entries() { return [...[...this.d.values()].map(d => ({ name: d.name, kind: 'directory' })), ...[...this.f.values()].map(f => ({ name: f.name, kind: 'file' }))]; }
  async dir(name) { return this.d.get(name.toLowerCase()) || null; }
  async file(name) { return this.f.get(name.toLowerCase()) || null; }
  async write(name, data) { download(name, data); }
  static fromList(files) {
    const root = new VDir('');
    for (const f of files) {
      const parts = f.webkitRelativePath.split('/');
      let d = root;
      for (const p of parts.slice(0, -1)) {
        if (!d.d.has(p.toLowerCase())) d.d.set(p.toLowerCase(), new VDir(p));
        d = d.d.get(p.toLowerCase());
      }
      d.f.set(f.name.toLowerCase(), f);
    }
    // o input devolve a pasta escolhida como primeiro nível
    return root.d.size === 1 && !root.f.size ? [...root.d.values()][0] : root;
  }
}

// ------------------------------------------------------------------ util de UI
function toast(msg, ms = 3500) {
  const t = $('#toast'); t.textContent = msg; t.style.display = 'block';
  clearTimeout(toast.t); toast.t = setTimeout(() => t.style.display = 'none', ms);
}
function busy(on, title, sub, pct) {
  $('#busy').style.display = on ? 'grid' : 'none';
  if (title) $('#busyT').textContent = title;
  $('#busyS').textContent = sub || '';
  $('#busyM').style.width = (pct || 0) + '%';
}
function download(name, data) {
  const blob = data instanceof Blob ? data : new Blob([data]);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
function openDlg(title, html) {
  $('#dlgT').textContent = title; $('#dlgB').innerHTML = html;
  const d = $('#dlg'); if (!d.open) d.showModal();
  return $('#dlgB');
}
const closeDlg = () => $('#dlg').close();
function ask(title, msg, okLabel = 'Confirmar') {
  return new Promise(res => {
    const b = openDlg(title, `<p>${msg}</p><div class="row" style="justify-content:flex-end;margin-top:16px"><button id="askN">Cancelar</button><button class="pri" id="askY">${esc(okLabel)}</button></div>`);
    let done = false;
    const fin = v => { if (done) return; done = true; closeDlg(); res(v); };
    b.querySelector('#askY').onclick = () => fin(true);
    b.querySelector('#askN').onclick = () => fin(false);
    $('#dlg').addEventListener('close', () => fin(false), { once: true });
  });
}
const imgCache = new Map();
function indexedURL(img, key) {
  if (key && imgCache.has(key)) return imgCache.get(key);
  const c = document.createElement('canvas'); c.width = img.w; c.height = img.h;
  c.getContext('2d').putImageData(new ImageData(C.indexedToRGBA(img), img.w, img.h), 0, 0);
  const url = c.toDataURL('image/png');
  if (key) imgCache.set(key, url);
  return url;
}
const fmtBytes = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n > 1024 ? Math.round(n / 1024) + ' KB' : n + ' B';

// ------------------------------------------------------------------ abrir cartão
async function openSD() {
  if (!window.showDirectoryPicker) {
    toast('Este navegador não deixa abrir pastas. Use Chrome ou Edge, ou o modo só leitura.', 6000);
    return;
  }
  let h;
  try { h = await window.showDirectoryPicker({ id: 'saroo-sd', mode: 'readwrite' }); }
  catch (e) { if (e.name !== 'AbortError') toast('Não foi possível abrir: ' + e.message, 6000); return; }
  await loadRoot(new FSDir(h), false);
}
async function loadRoot(dir, ro) {
  let saroo = await dir.dir('SAROO');
  let root = dir;
  if (!saroo) {
    if (await dir.dir('ISO') || await dir.file('ssfirm.bin') || await dir.file('mcuapp.bin')) { saroo = dir; root = null; }
  }
  if (!saroo) {
    toast('Não achei a pasta SAROO aqui. Escolha a raiz do cartão SD (onde fica a pasta SAROO).', 7000);
    return;
  }
  Object.assign(S, { root, saroo, ro, coverMods: new Map(), coverDirty: false, cfgDirty: false, rec: null });
  imgCache.clear();
  await rescan();
  $('#intro').hidden = true; $('#app').hidden = false; $('#tabs').hidden = false;
  $('#sdinfo').innerHTML = `${esc(dir.name && !/^[\\/]+$/.test(dir.name) ? dir.name : 'Cartão SD')}${ro ? ' · <span class="badge b-warn">só leitura</span>' : ''}<br>${S.games.length} jogos`;
  showTab(S.tab);
}

async function rescan() {
  busy(true, 'Lendo o cartão…', 'Arquivos do SAROO', 5);
  try {
    const sd = S.saroo;
    S.cardIssues = [];
    const ci = (level, msg, fix) => S.cardIssues.push({ level, area: 'Cartão', msg, fix });
    S.files = {};
    for (const n of ['ssfirm.bin', 'mcuapp.bin', 'saroocfg.txt', 'cover.bin', 'SS_SAVE.BIN', 'SS_MEMS.BIN', 'SS_BUP.BIN']) S.files[n] = await sd.file(n);
    if (!S.files['ssfirm.bin']) ci('grave', 'Falta SAROO/ssfirm.bin (firmware do Saturn). Sem ele o menu não carrega.');
    if (!S.files['mcuapp.bin']) ci('grave', 'Falta SAROO/mcuapp.bin (firmware do MCU).');
    if (S.root && await S.root.file('ramimage.bin')) ci('info', 'Há um ramimage.bin na raiz: era usado por firmwares antigos e pode ser apagado se você usa o firmware atual.');
    const upd = await sd.dir('update');
    if (upd) {
      const ents = (await upd.entries()).filter(e => e.kind === 'file');
      if (ents.length) ci('info', `Há ${ents.length} arquivo(s) em SAROO/update (${ents.map(e => e.name).join(', ')}): a atualização é aplicada na próxima vez que o Saturn ligar.`);
    }
    // config
    S.cfgExists = !!S.files['saroocfg.txt'];
    S.cfg = new C.SarooCfg(S.cfgExists ? await S.files['saroocfg.txt'].text() : '[global]\nlang_id = 2\nsort_mode = 1\n');
    if (!S.cfgExists) ci('atencao', 'Não existe saroocfg.txt. Sem ele o menu fica em chinês e sem ordem. Já preparei um com português e ordem A-Z: revise em Configuração e salve.', { label: 'Ir para Configuração', fn: () => showTab('config') });
    // capas
    busy(true, 'Lendo o cartão…', 'cover.bin', 15);
    S.coverU8 = S.files['cover.bin'] ? new Uint8Array(await S.files['cover.bin'].arrayBuffer()) : null;
    S.coverEntries = S.coverU8 ? C.parseCoverBin(S.coverU8) : [];
    // saves
    S.saves = [];
    if (S.files['SS_SAVE.BIN']) {
      const f = S.files['SS_SAVE.BIN'];
      S.savesSize = f.size;
      S.saves = C.parseSaveIndex(new Uint8Array(await f.arrayBuffer()));
    }
    await scanGames();
  } catch (e) {
    console.error(e); toast('Erro ao ler o cartão: ' + e.message, 8000);
  } finally { busy(false); }
}

async function scanGames() {
  const iso = await S.saroo.dir('ISO');
  S.games = [];
  if (!iso) { S.cardIssues.push({ level: 'grave', area: 'Cartão', msg: 'Não existe a pasta SAROO/ISO, onde ficam os jogos.' }); return; }
  const cats = S.cfg.categories().slice(0, 12);
  const top = await iso.entries();
  const groups = [];
  if (cats.length) {
    for (const c of cats) {
      const d = await iso.dir(c);
      if (!d) S.cardIssues.push({ level: 'atencao', area: 'Cartão', msg: `A categoria "${c}" está no saroocfg.txt mas a pasta SAROO/ISO/${c} não existe.` });
      else groups.push([c, d]);
    }
    const loose = top.filter(e => e.kind === 'directory' && !cats.some(c => c.toLowerCase() === e.name.toLowerCase()));
    if (loose.length) S.cardIssues.push({ level: 'grave', area: 'Cartão', msg: `Com categorias ativas, o SAROO só mostra jogos dentro das pastas de categoria. Estas ${loose.length} pasta(s) em ISO ficam invisíveis: ${loose.slice(0, 8).map(e => e.name).join(', ')}${loose.length > 8 ? '…' : ''}.` });
  } else groups.push(['', iso]);
  const looseFiles = top.filter(e => e.kind === 'file' && /\.(cue|iso|bin|img|chd)$/i.test(e.name));
  if (looseFiles.length) S.cardIssues.push({ level: 'grave', area: 'Cartão', msg: `Há ${looseFiles.length} arquivo(s) de jogo soltos em SAROO/ISO (${looseFiles.slice(0, 5).map(e => e.name).join(', ')}). Cada jogo precisa ficar numa pasta própria.` });

  const all = [];
  for (const [cat, dir] of groups) for (const e of await dir.entries()) if (e.kind === 'directory' && e.name[0] !== '.') all.push([cat, dir, e.name]);
  let n = 0;
  for (const [cat, parent, folder] of all) {
    busy(true, 'Lendo os jogos…', folder, 20 + 80 * (n++ / Math.max(1, all.length)));
    const g0 = { cat, folder, problems: [], fixes: [], files: [], ip: null, title: prettyName(folder), step: 'abrir a pasta' };
    try { S.games.push(await readGame(cat, parent, folder, g0)); }
    catch (e) {
      console.error(folder, e);
      g0.problems.push({ level: 'grave', msg: `Erro ao ${g0.step}: ${e.name} — ${e.message}. O navegador não conseguiu ler esse arquivo; confira se o nome tem caractere estranho, espaço ou ponto no final, ou se o arquivo está corrompido (rode uma verificação de erros no cartão).` });
      S.games.push(g0);
    }
  }
  S.games.sort((a, b) => (a.cat + '/' + a.folder).localeCompare(b.cat + '/' + b.folder, 'pt-BR', { sensitivity: 'base' }));
  S.games.forEach((g, i) => g.n = i);
  postChecks();
}

async function readGame(cat, parent, folder, g) {
  g = g || { cat, folder, problems: [], fixes: [], files: [], ip: null };
  g.dir = await parent.dir(folder);
  g.step = 'listar a pasta';
  const ents = (await g.dir.entries()).filter(e => e.kind === 'file');
  g.files = ents.map(e => e.name);
  const cues = g.files.filter(n => /\.cue$/i.test(n));
  const isos = g.files.filter(n => /\.iso$/i.test(n));
  const bins = g.files.filter(n => /\.(bin|img)$/i.test(n));
  const prob = (level, msg) => g.problems.push({ level, msg });
  const path = `/SAROO/ISO/${cat ? cat + '/' : ''}${folder}/`;
  let head = null;
  if (cues.length) {
    g.kind = 'cue'; g.image = cues[0];
    if (cues.length > 1) prob('atencao', `A pasta tem ${cues.length} arquivos .cue; o SAROO usa o primeiro que encontrar no cartão, que pode não ser ${cues[0]}.`);
    g.step = `ler ${cues[0]}`;
    const cue = C.parseCue(await (await g.dir.file(cues[0])).text());
    cue.errors.forEach(m => prob('grave', m));
    cue.warnings.forEach(m => prob('atencao', m));
    g.step = 'conferir os arquivos do .cue';
    for (const f of cue.files) if (!await g.dir.file(f.name)) prob('grave', `O .cue aponta para "${f.name}", que não está na pasta.`);
    g.tracks = cue.tracks.length;
    if (cue.files[0]) {
      g.step = `ler o início de ${cue.files[0].name}`;
      const bf = await g.dir.file(cue.files[0].name);
      if (bf) head = new Uint8Array(await bf.slice(0, 256).arrayBuffer());
    }
  } else if (isos.length) {
    g.kind = 'iso'; g.image = isos[isos.length - 1];
    if (isos.length > 1) prob('atencao', `A pasta tem ${isos.length} arquivos .iso e nenhum .cue; o SAROO pega o último que encontrar.`);
    g.step = `ler o início de ${g.image}`;
    head = new Uint8Array(await (await g.dir.file(g.image)).slice(0, 256).arrayBuffer());
  } else {
    g.kind = null;
    const other = g.files.filter(n => /\.(chd|ccd|mds|mdf|nrg|cdi|zip|7z|rar)$/i.test(n));
    if (other.length) prob('grave', `Formato que o SAROO não lê: ${other.join(', ')}. Converta para .cue + .bin (ou .iso).`);
    else if (bins.length === 1) {
      prob('grave', `Tem ${bins[0]} mas falta o .cue. Sem ele o SAROO não carrega o jogo.`);
      const bf = await g.dir.file(bins[0]);
      head = new Uint8Array(await bf.slice(0, 256).arrayBuffer());
      const ipTry = C.parseIP(head);
      if (ipTry.ok) g.fixes.push({ label: 'Criar o .cue', fn: () => fixMakeCue(g, bins[0], ipTry.raw2352) });
    } else if (bins.length > 1) prob('grave', `Tem ${bins.length} arquivos .bin mas falta o .cue (jogo com várias faixas). Pegue o .cue original do dump.`);
    else if (!g.files.length) {
      const sub = (await g.dir.entries()).filter(e => e.kind === 'directory');
      prob('atencao', sub.length ? `Pasta sem jogo, com ${sub.length} subpasta(s) dentro. Se é uma categoria, cadastre em Configuração → Categorias.` : 'Pasta vazia.');
    } else prob('grave', 'Nenhum .cue ou .iso nesta pasta.');
  }
  if (head) {
    g.ip = C.parseIP(head);
    if (!g.ip.ok) { prob('grave', g.ip.error); g.ip = null; }
    else if (g.ip.coverIdTooLong) prob('info', `O ID "${g.ip.coverId}" tem mais de 11 caracteres: o cover.bin não consegue guardar capa para ele.`);
  }
  const fullLen = (path + (g.image || '')).length;
  if (fullLen > 250) prob('grave', `Caminho com ${fullLen} caracteres; o firmware aceita até ~250. Encurte o nome da pasta ou do arquivo.`);
  if (/[^\x20-\x7e]/.test(folder)) prob('info', 'O nome da pasta tem acento ou caractere especial; pode aparecer estranho no menu do SAROO.');
  g.title = prettyName(folder);
  return g;
}
const prettyName = f => f.replace(/\s+/g, ' ').trim();

function postChecks() {
  // duplicados
  const byId = new Map();
  for (const g of S.games) if (g.ip) {
    const k = g.ip.gameId;
    if (!byId.has(k)) byId.set(k, []);
    byId.get(k).push(g);
  }
  for (const [, list] of byId) if (list.length > 1 && !list.every(g => g.ip.discTotal > 1)) {
    list.forEach(g => g.problems.push({ level: 'info', msg: `Mesmo ID de jogo em outra pasta: ${list.filter(x => x !== g).map(x => x.folder).join(', ')}. Eles dividem o mesmo save.` }));
  }
  // multidisco
  const mdisc = /\((?:Disc|Disco|CD)\s*\d+/i;
  const multi = S.games.filter(g => mdisc.test(g.folder));
  const globalMd = S.cfg.getGlobal('multi_disc');
  S.multiMissing = [];
  for (const g of multi) {
    const own = g.ip && S.cfg.gameSettings(g.ip.gameId);
    const has = globalMd || (own && own.some(l => l.startsWith('multi_disc')));
    if (!has) S.multiMissing.push(g);
  }
}

// ------------------------------------------------------------------ capas
function coverFor(g) {
  if (!g.ip) return { state: 'semid' };
  const key = coverKey(g.ip.coverId, g.ip.hash);
  if (S.coverMods.has(key)) {
    const m = S.coverMods.get(key);
    return m ? { state: 'nova', img: m, key } : { state: 'removida', key };
  }
  const idx = S.coverEntries.findIndex(e => e.serial === g.ip.coverId && e.hash === g.ip.hash);
  if (idx < 0) return { state: 'sem', key };
  const e = S.coverEntries[idx];
  return { state: idx < C.COVER_FW_LIMIT ? 'ok' : 'fora', entry: e, key, img: () => C.coverImage(S.coverU8, e) };
}
function coverURL(cv) {
  if (!cv || !cv.img) return null;
  if (cv.state === 'nova') return indexedURL(cv.img, null);
  return indexedURL(cv.img(), 'e' + cv.entry.offset);
}
function setCover(g, img) {
  S.coverMods.set(coverKey(g.ip.coverId, g.ip.hash), img);
  S.coverDirty = true;
}

// imagem qualquer -> capa indexada 128x192 ou 128x128
function fitToCanvas(bitmap, w, h, mode) {
  // reduz em etapas para manter qualidade
  let src = bitmap, sw = bitmap.width, sh = bitmap.height;
  let sx = 0, sy = 0, cw = sw, chh = sh, dx = 0, dy = 0, dw = w, dh = h;
  if (mode === 'cortar') {
    const s = Math.max(w / sw, h / sh); cw = w / s; chh = h / s; sx = (sw - cw) / 2; sy = (sh - chh) / 2;
  } else if (mode === 'ajustar') {
    const s = Math.min(w / sw, h / sh); dw = sw * s; dh = sh * s; dx = (w - dw) / 2; dy = (h - dh) / 2;
  }
  let tmp = document.createElement('canvas'), tw = cw, th = chh;
  tmp.width = Math.round(cw); tmp.height = Math.round(chh);
  tmp.getContext('2d').drawImage(src, sx, sy, cw, chh, 0, 0, tmp.width, tmp.height);
  while (tw / 2 > dw && th / 2 > dh) {
    const t2 = document.createElement('canvas'); t2.width = Math.round(tw / 2); t2.height = Math.round(th / 2);
    const c2 = t2.getContext('2d'); c2.imageSmoothingQuality = 'high';
    c2.drawImage(tmp, 0, 0, t2.width, t2.height); tmp = t2; tw = t2.width; th = t2.height;
  }
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  const ctx = out.getContext('2d'); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high'; ctx.drawImage(tmp, dx, dy, dw, dh);
  return ctx.getImageData(0, 0, w, h).data;
}
function autoSize(bitmap) { return bitmap.height / bitmap.width > 1.25 ? 192 : 128; }
function autoMode(bitmap, h) {
  const r = (bitmap.height / bitmap.width) / (h / 128);
  return r > 0.88 && r < 1.14 ? 'esticar' : 'ajustar';
}
async function fetchBoxart(name) {
  const r = await fetch(RAW_BOX + encodeURIComponent(name) + '.png');
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return createImageBitmap(await r.blob());
}
function boxCandidates(g, limit = 8) {
  const serialHits = g.ip ? C.boxartsBySerial(BOXSER, g.ip.productId, g.ip.discTotal > 1 ? g.ip.discNum : null) : [];
  return C.rankBoxarts(BOX, g.folder, { title: g.ip && g.ip.title, regions: C.regionHints(g.ip && g.ip.areaNames), disc: g.ip && g.ip.discNum, limit, serialHits });
}

// editor de capa
function coverEditor(g, bitmap, sourceLabel) {
  const st = { h: autoSize(bitmap), mode: null, dither: false };
  st.mode = autoMode(bitmap, st.h);
  const b = openDlg('Capa: ' + g.title, `
    <div class="ed">
      <div><canvas id="edc" width="128" height="192"></canvas><div class="small mute" style="margin-top:6px">Prévia em 2x, já com 256 cores (como fica no Saturn)</div></div>
      <div>
        <p class="small mute">Origem: ${esc(sourceLabel)} · ${bitmap.width}×${bitmap.height}</p>
        <div class="field"><label for="edH">Tamanho</label><select id="edH"><option value="192">128 × 192 (caixa alta, EUA/Europa)</option><option value="128">128 × 128 (caixa quadrada, Japão)</option></select></div>
        <div class="field"><label for="edM">Encaixe</label><select id="edM"><option value="ajustar">Ajustar (bordas pretas)</option><option value="cortar">Preencher (corta as sobras)</option><option value="esticar">Esticar</option></select></div>
        <label class="row small"><input type="checkbox" id="edD"> Pontilhado (melhora degradês, piora textos)</label>
        <div class="row" style="margin-top:18px"><button class="pri" id="edOK">Usar esta capa</button><button id="edCancel">Cancelar</button></div>
      </div>
    </div>`);
  let result = null;
  const draw = () => {
    const rgba = fitToCanvas(bitmap, 128, st.h, st.mode);
    result = C.quantize(rgba, 128, st.h, { dither: st.dither });
    const c = b.querySelector('#edc'); c.height = st.h; c.style.height = (st.h * 2) + 'px';
    c.getContext('2d').putImageData(new ImageData(C.indexedToRGBA(result), 128, st.h), 0, 0);
  };
  b.querySelector('#edH').value = st.h; b.querySelector('#edM').value = st.mode;
  b.querySelector('#edH').onchange = e => { st.h = +e.target.value; draw(); };
  b.querySelector('#edM').onchange = e => { st.mode = e.target.value; draw(); };
  b.querySelector('#edD').onchange = e => { st.dither = e.target.checked; draw(); };
  b.querySelector('#edCancel').onclick = () => openGame(g);
  b.querySelector('#edOK').onclick = () => { setCover(g, result); toast('Capa pronta. Salve o cover.bin na aba Capas para gravar no cartão.'); openGame(g); render(); };
  draw();
}
async function pickImageFor(g) {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*,.bmp';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    const u8 = new Uint8Array(await f.arrayBuffer());
    const bmp = C.decodeBMP8(u8);
    if (bmp && C.COVER_SIZES.some(([w, h]) => w === bmp.w && h === bmp.h)) {
      setCover(g, bmp); toast('BMP 8 bits importado sem conversão.'); openGame(g); render(); return;
    }
    try { coverEditor(g, await createImageBitmap(f), f.name); }
    catch (e) { toast('Não consegui abrir essa imagem: ' + e.message, 6000); }
  };
  inp.click();
}
async function searchBoxart(g) {
  const cands = boxCandidates(g, 12);
  const b = openDlg('Buscar capa: ' + g.title, `
    <div class="bar"><input type="search" id="bxq" value="${esc(g.folder)}" aria-label="Buscar nome"><button id="bxgo">Buscar</button><button id="bxback">Voltar</button></div>
    <p class="small mute">Capas da base libretro-thumbnails (${BOX.length} capas de Saturn). As marcadas "mesmo ID do disco" vêm do ID gravado no jogo, então servem até para traduções e hacks. Clique na certa.</p>
    <div class="cands" id="bxl"></div>`);
  const show = list => {
    const el = b.querySelector('#bxl');
    if (!list.length) { el.innerHTML = '<div class="empty">Nada parecido. Tente outro nome.</div>'; return; }
    el.innerHTML = list.map((c, i) => `<button class="cand" data-i="${i}"><img alt="" data-n="${esc(c.name)}"><span>${esc(c.name)}</span>${c.bySerial ? '<span class="badge b-ok">mesmo ID do disco</span>' : ''}</button>`).join('');
    el.querySelectorAll('img').forEach(async img => {
      try { const bm = await fetchBoxart(img.dataset.n); const cv = document.createElement('canvas'); cv.width = 160; cv.height = Math.round(160 * bm.height / bm.width); cv.getContext('2d').drawImage(bm, 0, 0, cv.width, cv.height); img.src = cv.toDataURL(); }
      catch (e) { img.alt = 'sem conexão'; }
    });
    el.querySelectorAll('.cand').forEach(btn => btn.onclick = async () => {
      const name = list[+btn.dataset.i].name;
      try { busy(true, 'Baixando capa…', name, 50); coverEditor(g, await fetchBoxart(name), 'libretro: ' + name); }
      catch (e) { toast('Falha ao baixar: ' + e.message, 6000); }
      finally { busy(false); }
    });
  };
  show(cands);
  const go = () => show(C.rankBoxarts(BOX, b.querySelector('#bxq').value, { regions: C.regionHints(g.ip && g.ip.areaNames), limit: 12, serialHits: g.ip ? C.boxartsBySerial(BOXSER, g.ip.productId, g.ip.discTotal > 1 ? g.ip.discNum : null) : [] }));
  b.querySelector('#bxgo').onclick = go;
  b.querySelector('#bxq').onkeydown = e => { if (e.key === 'Enter') go(); };
  b.querySelector('#bxback').onclick = () => openGame(g);
}
async function autoCovers() {
  const todo = S.games.filter(g => g.ip && !g.ip.coverIdTooLong && ['sem', 'fora'].includes(coverFor(g).state));
  if (!todo.length) { toast('Todos os jogos identificados já têm capa.'); return; }
  if (!await ask('Baixar capas que faltam', `Vou procurar capa para <b>${todo.length}</b> jogo(s) na base libretro. Só aplico quando o nome bater com segurança; os outros ficam para você escolher manualmente.`, 'Buscar')) return;
  let ok = 0, fail = 0, unsure = [];
  for (let i = 0; i < todo.length; i++) {
    const g = todo[i];
    busy(true, 'Baixando capas…', g.folder, 100 * i / todo.length);
    const c = boxCandidates(g, 2);
    const best = c[0], second = c[1];
    const sure = best && (best.bySerial || best.score >= 1 || (best.score >= 0.82 && (!second || best.score - second.score >= 0.08)));
    if (!sure) { unsure.push(g); continue; }
    try {
      const bm = await fetchBoxart(best.name);
      const h = autoSize(bm);
      setCover(g, C.quantize(fitToCanvas(bm, 128, h, autoMode(bm, h)), 128, h));
      ok++;
    } catch (e) { fail++; }
  }
  busy(false); render();
  toast(`${ok} capa(s) aplicada(s)${fail ? `, ${fail} falharam no download` : ''}${unsure.length ? `, ${unsure.length} precisam de escolha manual (filtro "Sem capa")` : ''}.`, 8000);
}
function buildCoverList(slim) {
  // jogos do cartão primeiro (garante que fiquem dentro das 2048 lidas pelo firmware)
  const used = new Set(), list = [];
  const push = (serial, hash, img) => {
    const k = coverKey(serial, hash); if (used.has(k)) return; used.add(k);
    list.push({ serial, hash, ...img });
  };
  for (const g of S.games) {
    if (!g.ip) continue;
    const cv = coverFor(g);
    if (cv.state === 'nova') push(g.ip.coverId, g.ip.hash, cv.img);
    else if (cv.state === 'ok' || cv.state === 'fora') push(g.ip.coverId, g.ip.hash, cv.img());
  }
  for (const [k, img] of S.coverMods) if (img && !used.has(k)) { const [s, h] = k.split('~'); push(s, parseInt(h, 16), img); }
  if (!slim) for (const e of S.coverEntries) {
    const k = coverKey(e.serial, e.hash);
    if (S.coverMods.has(k)) continue;
    if (e.valid) push(e.serial, e.hash, C.coverImage(S.coverU8, e));
  }
  return list;
}
async function saveCovers(slim) {
  const list = buildCoverList(slim);
  const over = list.length > C.COVER_FW_LIMIT;
  if (!await ask('Gravar cover.bin', `O novo cover.bin terá <b>${list.length}</b> capas${slim ? ' (só os jogos do cartão)' : ''}. ${over ? `Passa do limite de ${C.COVER_FW_LIMIT} que o firmware lê, mas os jogos do seu cartão ficam no começo e serão encontrados.` : ''} ${S.coverU8 ? 'O arquivo atual vira cover.bin.bak.' : ''}${S.ro ? '<br><br>Modo só leitura: o arquivo será baixado para você copiar para SAROO/ no cartão.' : ''}`, 'Gravar')) return;
  try {
    busy(true, 'Montando cover.bin…', `${list.length} capas`, 40);
    await new Promise(r => setTimeout(r, 30));
    const out = C.buildCoverBin(list);
    busy(true, 'Gravando…', fmtBytes(out.length), 70);
    if (S.coverU8 && S.saroo.canWrite) await S.saroo.write('cover.bin.bak', S.coverU8);
    await S.saroo.write('cover.bin', out);
    if (S.saroo.canWrite) {
      S.coverU8 = out; S.coverEntries = C.parseCoverBin(out); S.coverMods = new Map(); S.coverDirty = false; imgCache.clear();
    }
    toast(`cover.bin gravado: ${list.length} capas, ${fmtBytes(out.length)}.`, 6000);
  } catch (e) { toast('Erro ao gravar: ' + e.message, 8000); }
  finally { busy(false); render(); }
}

// ------------------------------------------------------------------ config
async function saveCfg() {
  const txt = S.cfg.toString();
  const issues = S.cfg.validate().filter(i => i.level === 'grave');
  if (issues.length && !await ask('Configuração com erro grave', esc(issues[0].msg) + '<br><br>Gravar mesmo assim?', 'Gravar')) return;
  try {
    if (S.files['saroocfg.txt'] && S.saroo.canWrite) await S.saroo.write('saroocfg.txt.bak', await S.files['saroocfg.txt'].arrayBuffer());
    await S.saroo.write('saroocfg.txt', txt);
    if (S.saroo.canWrite) { S.files['saroocfg.txt'] = await S.saroo.file('saroocfg.txt'); S.cfgExists = true; }
    S.cfgDirty = false;
    toast(S.saroo.canWrite ? 'saroocfg.txt gravado (a versão anterior ficou em saroocfg.txt.bak).' : 'saroocfg.txt baixado: copie para a pasta SAROO do cartão.', 6000);
  } catch (e) { toast('Erro ao gravar: ' + e.message, 8000); }
  postChecks(); render();
}
const cfgChanged = () => { S.cfgDirty = true; postChecks(); render(); };
async function loadRec() {
  if (S.rec) return S.rec;
  const rec = [];
  for (const [name, url] of REC_SRC) {
    try { const r = await fetch(url); if (r.ok) rec.push([name, new C.SarooCfg(await r.text())]); } catch (e) { }
  }
  if (!rec.length) throw new Error('sem conexão com o GitHub');
  S.rec = rec; return rec;
}
function recFor(g) {
  if (!S.rec || !g.ip) return null;
  for (const [src, cfg] of S.rec) { const s = cfg.gameSettings(g.ip.gameId); if (s && s.length) return { src, lines: s }; }
  return null;
}
const sameLines = (a, b) => JSON.stringify([...(a || [])].map(x => x.replace(/\s+/g, '')).sort()) === JSON.stringify([...(b || [])].map(x => x.replace(/\s+/g, '')).sort());

// ------------------------------------------------------------------ correções
async function fixMakeCue(g, bin, raw) {
  const name = bin.replace(/\.(bin|img)$/i, '') + '.cue';
  if (!await ask('Criar .cue', `Criar <b>${esc(name)}</b> apontando para <b>${esc(bin)}</b> (uma faixa de dados, ${raw ? 'MODE1/2352' : 'MODE1/2048'})?${S.ro ? '<br>Modo só leitura: o arquivo será baixado.' : ''}`, 'Criar')) return;
  await g.dir.write(name, C.makeCue(bin, raw));
  toast(S.ro ? `Baixado ${name}: copie para a pasta do jogo.` : `${name} criado.`);
  if (!S.ro) await rescan();
  render();
}

// ------------------------------------------------------------------ issues agregadas
function allIssues() {
  const out = [...S.cardIssues];
  S.cfg.validate().forEach(i => out.push({ level: i.level, area: 'saroocfg.txt', msg: (i.line ? `Linha ${i.line}: ` : '') + i.msg, fix: { label: 'Abrir configuração', fn: () => showTab('config') } }));
  for (const g of S.games) g.problems.forEach((p, k) => out.push({ level: p.level, area: 'Jogo', game: g, msg: p.msg, fix: g.fixes[0] && p.level === 'grave' && k === 0 ? g.fixes[0] : { label: 'Ver jogo', fn: () => openGame(g) } }));
  const fora = S.games.filter(g => coverFor(g).state === 'fora');
  if (fora.length) out.push({ level: 'atencao', area: 'Capas', msg: `${fora.length} jogo(s) têm capa no cover.bin, mas depois da posição ${C.COVER_FW_LIMIT}, que o firmware não lê. Regravar o cover.bin traz essas capas para o começo.`, fix: { label: 'Ir para Capas', fn: () => showTab('capas') } });
  if (S.multiMissing && S.multiMissing.length) out.push({ level: 'atencao', area: 'saroocfg.txt', msg: `${S.multiMissing.length} pasta(s) de jogo com vários discos sem multi_disc configurado: a troca de disco não funciona. Ex.: ${S.multiMissing.slice(0, 3).map(g => g.folder).join('; ')}.`, fix: { label: 'Adicionar multi_disc = "Disc " no [global]', fn: () => { S.cfg.setGlobal('multi_disc', 'Disc '); cfgChanged(); toast('Adicionado. Salve a configuração.'); } } });
  if (S.cfg.getGlobal('sort_mode') === undefined || S.cfg.getGlobal('sort_mode') === 0) out.push({ level: 'info', area: 'saroocfg.txt', msg: 'Sem ordem alfabética: o menu mostra os jogos na ordem em que foram copiados para o cartão.', fix: { label: 'Ativar ordem A-Z (sort_mode = 1)', fn: () => { S.cfg.setGlobal('sort_mode', 1); cfgChanged(); toast('Ordem A-Z ativada. Salve a configuração.'); } } });
  const ord = { grave: 0, atencao: 1, info: 2 };
  return out.sort((a, b) => ord[a.level] - ord[b.level]);
}

// ------------------------------------------------------------------ telas
const TABS = [['jogos', 'Jogos'], ['capas', 'Capas'], ['config', 'Configuração'], ['saves', 'Saves e backup'], ['avisos', 'Avisos']];
function showTab(t) {
  S.tab = t;
  TABS.forEach(([k]) => $('#v-' + k).hidden = k !== t);
  render();
  window.scrollTo({ top: 0 });
}
function render() {
  if (!S.saroo) return;
  const iss = allIssues();
  const graves = iss.filter(i => i.level === 'grave').length;
  $('#tabs').innerHTML = TABS.map(([k, l]) => {
    let cnt = '';
    if (k === 'jogos') cnt = `<span class="cnt">${S.games.length}</span>`;
    if (k === 'capas' && S.coverDirty) cnt = '<span class="cnt">não salvo</span>';
    if (k === 'config' && S.cfgDirty) cnt = '<span class="cnt">não salvo</span>';
    if (k === 'avisos') cnt = `<span class="cnt ${graves ? 'bad' : ''}">${iss.filter(i => i.level !== 'info').length}</span>`;
    return `<button data-t="${k}" class="${S.tab === k ? 'on' : ''}">${l}${cnt}</button>`;
  }).join('');
  $('#tabs').querySelectorAll('button').forEach(b => b.onclick = () => showTab(b.dataset.t));
  ({ jogos: renderJogos, capas: renderCapas, config: renderConfig, saves: renderSaves, avisos: () => renderAvisos(iss) })[S.tab]();
}

function gameBadges(g) {
  const b = [];
  const lv = g.problems.reduce((m, p) => p.level === 'grave' ? 'grave' : m === 'grave' ? m : p.level === 'atencao' ? 'atencao' : m, null);
  if (lv === 'grave') b.push('<span class="badge b-bad">não carrega</span>');
  else if (lv === 'atencao') b.push('<span class="badge b-warn">atenção</span>');
  if (g.ip && S.cfg.gameSettings(g.ip.gameId)) b.push('<span class="badge b-blue">config</span>');
  if (g.ip && g.ip.discTotal > 1) b.push(`<span class="badge">disco ${g.ip.discNum}/${g.ip.discTotal}</span>`);
  if (g.cat) b.push(`<span class="badge">${esc(g.cat)}</span>`);
  return b.join('');
}
function matchFilter(g) {
  const cv = coverFor(g);
  const f = S.filter;
  if (f === 'semcapa' && !['sem', 'fora', 'removida'].includes(cv.state)) return false;
  if (f === 'problema' && !g.problems.some(p => p.level !== 'info')) return false;
  if (f === 'config' && !(g.ip && S.cfg.gameSettings(g.ip.gameId))) return false;
  if (f === 'novas' && cv.state !== 'nova') return false;
  if (S.query) {
    const q = S.query.toLowerCase();
    if (![g.folder, g.ip && g.ip.gameId, g.ip && g.ip.title, g.cat].some(x => x && x.toLowerCase().includes(q))) return false;
  }
  return true;
}
function renderJogos() {
  const v = $('#v-jogos');
  const comCapa = S.games.filter(g => ['ok', 'nova'].includes(coverFor(g).state)).length;
  const prob = S.games.filter(g => g.problems.some(p => p.level === 'grave')).length;
  const list = S.games.filter(matchFilter);
  v.innerHTML = `
    <div class="stats">
      <div class="stat"><b>${S.games.length}</b><span>pastas de jogo</span></div>
      <div class="stat"><b>${comCapa}</b><span>com capa no menu</span></div>
      <div class="stat"><b style="color:${prob ? 'var(--bad)' : 'var(--ok)'}">${prob}</b><span>não vão carregar</span></div>
      <div class="stat"><b>${S.games.filter(g => g.ip && S.cfg.gameSettings(g.ip.gameId)).length}</b><span>com ajuste no saroocfg.txt</span></div>
    </div>
    <div class="bar">
      <input type="search" id="q" placeholder="Buscar por nome, ID ou categoria" value="${esc(S.query)}" aria-label="Buscar jogos">
      <select id="flt" aria-label="Filtro">
        ${[['todos', 'Todos'], ['semcapa', 'Sem capa'], ['problema', 'Com problema'], ['config', 'Com ajuste'], ['novas', 'Capas novas (não salvas)']].map(([k, l]) => `<option value="${k}" ${S.filter === k ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
      <button id="rescan">Reler cartão</button>
    </div>
    ${list.length ? `<div class="games">${list.map(g => {
      const cv = coverFor(g); const url = coverURL(cv);
      return `<button class="card" data-n="${S.games.indexOf(g)}">
        <div class="art">${url ? `<img src="${url}" alt="">` : `<div class="none">${cv.state === 'semid' ? 'Sem IP.BIN' : cv.state === 'removida' ? 'Capa removida' : 'Sem capa'}</div>`}
        ${cv.state === 'nova' ? '<span class="badge b-warn flag">nova</span>' : cv.state === 'fora' ? '<span class="badge b-warn flag">fora do limite</span>' : ''}</div>
        <div class="meta"><span class="t">${esc(g.title)}</span><span class="id">${esc(g.ip ? g.ip.productId + ' ' + g.ip.version : '—')}</span><div class="bs">${gameBadges(g)}</div></div>
      </button>`;
    }).join('')}</div>` : `<div class="empty">${S.games.length ? 'Nenhum jogo com esse filtro.' : 'Nenhum jogo encontrado em SAROO/ISO.'}</div>`}`;
  const q = v.querySelector('#q');
  q.oninput = () => { S.query = q.value; const p = q.selectionStart; renderJogos(); const n = $('#q'); n.focus(); n.setSelectionRange(p, p); };
  v.querySelector('#flt').onchange = e => { S.filter = e.target.value; renderJogos(); };
  v.querySelector('#rescan').onclick = async () => { await rescan(); render(); };
  v.querySelectorAll('.card').forEach(c => c.onclick = () => openGame(S.games[+c.dataset.n]));
}

function openGame(g) {
  try { openGameInner(g); }
  catch (e) { console.error(e); toast('Erro ao abrir o jogo: ' + e.message + ' — ' + ((e.stack || '').split('\n')[1] || '').trim(), 15000); }
}
function openGameInner(g) {
  const cv = coverFor(g); const url = coverURL(cv);
  const ip = g.ip;
  const cur = ip ? (S.cfg.gameSettings(ip.gameId) || []) : [];
  const parsed = { sector_delay: '', play_delay: '', pend_delay: '', exmem: '', multi_disc: '' };
  const extra = [];
  cur.forEach(l => {
    const k = C.cfgKeyOf(l); const val = C.cfgValue(l, k);
    if (k === 'exmem_') parsed.exmem = /^4M/.test(val) ? '4M' : /^1M/.test(val) ? '1M' : '';
    else if (k in parsed) parsed[k] = val ?? '';
    else extra.push(l);
  });
  const rec = recFor(g);
  const stateTxt = { ok: 'No cover.bin', nova: 'Nova (falta salvar o cover.bin)', sem: 'Sem capa', fora: 'Está no cover.bin, mas depois da posição 2048 (o firmware não lê)', removida: 'Será removida ao salvar', semid: 'Jogo não identificado' }[cv.state];
  const b = openDlg(g.title, `
    <div class="gd">
      <div>
        <div class="big">${url ? `<img src="${url}" alt="Capa">` : '<span class="mute small">Sem capa</span>'}</div>
        <p class="small mute">${esc(stateTxt)}</p>
        ${ip && !ip.coverIdTooLong ? `<div class="row"><button class="pri" id="gBox">Buscar capa</button><button id="gImg">Enviar imagem</button>${cv.img ? '<button id="gPng">Baixar PNG</button>' : ''}${cv.state === 'nova' || cv.state === 'ok' || cv.state === 'fora' ? '<button id="gDel">Remover capa</button>' : ''}</div>` : ''}
      </div>
      <div>
        <dl class="kv">
          <dt>Pasta</dt><dd>SAROO/ISO/${esc(g.cat ? g.cat + '/' : '')}${esc(g.folder)}</dd>
          <dt>Imagem</dt><dd>${esc(g.image || '—')}${g.kind === 'cue' ? ` · ${g.tracks} faixa(s)` : ''}</dd>
          ${ip ? `<dt>ID</dt><dd>${esc(ip.productId)} · ${esc(ip.version)}</dd>
          <dt>Título no disco</dt><dd>${esc(ip.title || '—')}</dd>
          <dt>Região</dt><dd>${esc(ip.areaNames.join(', ') || ip.area)}</dd>
          <dt>Lançamento</dt><dd>${esc(ip.dateFmt)} · ${esc(ip.device)}</dd>
          <dt>Fabricante</dt><dd>${esc(ip.maker)}</dd>
          <dt>Capa (ID~hash)</dt><dd><code>${esc(ip.coverId)}~${ip.hashHex}</code></dd>
          <dt>Save</dt><dd>${(() => { const s = S.saves.find(x => x.key8 === ip.gameId.slice(0, 8)); return s ? `slot ${s.slot} em SS_SAVE.BIN${s.used ? '' : ' (vazio)'}` : 'nenhum ainda'; })()}</dd>` : ''}
        </dl>
        ${g.problems.length ? `<div class="panel" style="padding:12px">${g.problems.map(p => `<div class="issue"><span class="lvl ${p.level}"></span><span>${esc(p.msg)}</span><span></span></div>`).join('')}${g.fixes.map((f, i) => `<button class="acc" data-fix="${i}" style="margin-top:8px">${esc(f.label)}</button>`).join('')}</div>` : ''}
        ${ip ? `<h3 style="font-size:18px;margin:6px 0 10px">Ajustes deste jogo</h3>
        <div class="cols" style="gap:10px">
          <div class="field"><label for="fSD">sector_delay (µs)</label><input type="number" id="fSD" min="0" value="${esc(parsed.sector_delay)}"></div>
          <div class="field"><label for="fPD">play_delay (µs)</label><input type="number" id="fPD" min="0" value="${esc(parsed.play_delay)}"></div>
          <div class="field"><label for="fED">pend_delay (µs)</label><input type="number" id="fED" min="0" value="${esc(parsed.pend_delay)}"></div>
          <div class="field"><label for="fEX">Cartucho de RAM</label><select id="fEX"><option value="">Padrão</option><option value="1M" ${parsed.exmem === '1M' ? 'selected' : ''}>1 MB (exmem_1M)</option><option value="4M" ${parsed.exmem === '4M' ? 'selected' : ''}>4 MB (exmem_4M)</option></select></div>
          <div class="field"><label for="fMD">multi_disc</label><input type="text" id="fMD" placeholder='ex.: Disc ' value="${esc(parsed.multi_disc)}"></div>
        </div>
        ${extra.length ? `<p class="small mute">Outras linhas mantidas: <code>${extra.map(esc).join(' · ')}</code></p>` : ''}
        <div class="row"><button class="pri" id="gSave">Aplicar ajustes</button><button id="gRec">${S.rec ? 'Recomendação' : 'Buscar recomendação'}</button></div>
        <div id="gRecOut" class="small" style="margin-top:10px">${rec ? recHtml(g, rec, cur) : ''}</div>` : ''}
      </div>
    </div>`);
  const on = (id, fn) => { const el = b.querySelector(id); if (el) el.onclick = fn; };
  on('#gBox', () => searchBoxart(g));
  on('#gImg', () => pickImageFor(g));
  on('#gPng', () => { const img = cv.state === 'nova' ? cv.img : cv.img(); download(`cover_${ip.coverId}~${ip.hashHex}.png`, dataURLtoBlob(indexedURL(img))); });
  on('#gDel', () => { S.coverMods.set(cv.key, null); S.coverDirty = true; openGame(g); render(); });
  b.querySelectorAll('[data-fix]').forEach(el => el.onclick = () => g.fixes[+el.dataset.fix].fn());
  on('#gSave', () => {
    const lines = [];
    const n = id => b.querySelector(id).value.trim();
    if (n('#fSD')) lines.push(`sector_delay = ${parseInt(n('#fSD'))}`);
    if (n('#fPD')) lines.push(`play_delay = ${parseInt(n('#fPD'))}`);
    if (n('#fED')) lines.push(`pend_delay = ${parseInt(n('#fED'))}`);
    if (n('#fEX')) lines.push(`exmem_${n('#fEX')}`);
    if (b.querySelector('#fMD').value) lines.push(`multi_disc = "${b.querySelector('#fMD').value.replace(/"/g, '')}"`);
    S.cfg.setGameSettings(ip.gameId, [...lines, ...extra], g.folder);
    cfgChanged(); toast('Ajustes aplicados. Salve na aba Configuração para gravar no cartão.'); openGame(g);
  });
  on('#gRec', async () => {
    try { busy(true, 'Buscando recomendações…', 'GitHub', 50); await loadRec(); }
    catch (e) { toast('Não consegui baixar as recomendações: ' + e.message, 6000); return; }
    finally { busy(false); }
    const r = recFor(g);
    b.querySelector('#gRecOut').innerHTML = r ? recHtml(g, r, cur) : '<span class="mute">Nenhuma recomendação para este jogo nas listas do williamdsw e do tpunix. Se ele roda bem, não precisa de ajuste.</span>';
    const ap = b.querySelector('#gRecApply'); if (ap) ap.onclick = () => { S.cfg.setGameSettings(ip.gameId, r.lines, g.folder); cfgChanged(); toast('Recomendação aplicada. Salve na aba Configuração.'); openGame(g); };
  });
  const ap = b.querySelector('#gRecApply');
  if (ap && rec) ap.onclick = () => { S.cfg.setGameSettings(ip.gameId, rec.lines, g.folder); cfgChanged(); toast('Recomendação aplicada. Salve na aba Configuração.'); openGame(g); };
}
function recHtml(g, rec, cur) {
  const same = sameLines(rec.lines, cur);
  return `<div class="panel" style="padding:12px;margin:0">Recomendado por <b>${esc(rec.src)}</b>: <code>${rec.lines.map(esc).join(' · ')}</code> ${same ? '<span class="badge b-ok">já aplicado</span>' : '<button class="acc" id="gRecApply" style="margin-top:8px">Aplicar recomendação</button>'}</div>`;
}
function dataURLtoBlob(u) { const [h, d] = u.split(','); const bin = atob(d); const a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type: h.slice(5, h.indexOf(';')) }); }

function renderCapas() {
  const v = $('#v-capas');
  const total = S.coverEntries.length;
  const st = S.games.reduce((m, g) => { const s = coverFor(g).state; m[s] = (m[s] || 0) + 1; return m; }, {});
  const slimN = buildCoverList(true).length, fullN = buildCoverList(false).length;
  const pct = Math.min(100, 100 * total / C.COVER_FW_LIMIT);
  v.innerHTML = `
    <div class="panel">
      <h3>${total ? `O cover.bin tem ${total} capas; o firmware lê só ${C.COVER_FW_LIMIT}.` : 'Ainda não há cover.bin no cartão.'}</h3>
      <div class="meter" aria-label="Uso do índice"><i class="${total > C.COVER_FW_LIMIT ? 'over' : ''}" style="width:${pct}%"></i></div>
      <p class="mute small">${total ? `${fmtBytes(S.coverU8.length)} · ${Math.max(0, C.COVER_FW_LIMIT - total)} vagas livres antes do limite. ` : ''}O firmware procura a capa pelo ID do jogo e por um hash do IP.BIN, só nas primeiras ${C.COVER_FW_LIMIT} entradas do índice. Ao salvar, o gerenciador coloca os jogos do seu cartão no começo do arquivo.</p>
    </div>
    <div class="stats">
      <div class="stat"><b>${(st.ok || 0) + (st.nova || 0)}</b><span>jogos com capa no menu</span></div>
      <div class="stat"><b style="color:var(--warn)">${(st.sem || 0) + (st.removida || 0)}</b><span>sem capa</span></div>
      <div class="stat"><b style="color:var(--warn)">${st.fora || 0}</b><span>capa fora do limite</span></div>
      <div class="stat"><b>${[...S.coverMods.values()].filter(Boolean).length}</b><span>capas novas não salvas</span></div>
    </div>
    <div class="cols">
      <div class="panel"><h3>Completar capas</h3><p class="mute">Procura na base libretro os jogos sem capa e aplica quando o nome bater com segurança. Precisa de internet.</p><button class="pri" id="cAuto">Baixar capas que faltam</button> <button id="cSem">Ver jogos sem capa</button></div>
      <div class="panel"><h3>Gravar cover.bin</h3>
        <p class="mute"><b>Completo</b> (${fullN} capas): mantém a base inteira, para jogos que você ainda vai copiar.<br><b>Enxuto</b> (${slimN} capas): só os jogos do cartão. Arquivo bem menor e sobra espaço para capas suas.</p>
        <div class="row"><button class="pri" id="cFull">Gravar completo</button><button id="cSlim">Gravar enxuto</button>${S.coverDirty ? '<button id="cUndo">Descartar mudanças</button>' : ''}</div>
      </div>
    </div>`;
  v.querySelector('#cAuto').onclick = autoCovers;
  v.querySelector('#cSem').onclick = () => { S.filter = 'semcapa'; showTab('jogos'); };
  v.querySelector('#cFull').onclick = () => saveCovers(false);
  v.querySelector('#cSlim').onclick = () => saveCovers(true);
  const u = v.querySelector('#cUndo'); if (u) u.onclick = () => { S.coverMods = new Map(); S.coverDirty = false; render(); };
}

function renderConfig() {
  const v = $('#v-config');
  const cfg = S.cfg;
  const lang = cfg.getGlobal('lang_id'), sort = cfg.getGlobal('sort_mode'), cats = cfg.categories();
  const issues = cfg.validate();
  v.innerHTML = `
    ${S.cfgDirty || !S.cfgExists ? `<div class="panel" style="border-color:var(--acc)"><div class="row"><b style="flex:1">${S.cfgExists ? 'Há mudanças não gravadas no saroocfg.txt.' : 'O cartão ainda não tem saroocfg.txt. Este é o arquivo proposto.'}</b><button class="acc" id="kSave">Gravar saroocfg.txt</button></div></div>` : ''}
    <div class="cols">
      <div class="panel"><h3>Menu</h3>
        <div class="field"><label for="kLang">Idioma (lang_id)</label><select id="kLang">${C.LANGS.map(([i, n]) => `<option value="${i}" ${lang === i ? 'selected' : ''}>${i} · ${esc(n)}</option>`).join('')}${lang === undefined ? '<option value="" selected>Não definido (chinês)</option>' : ''}</select></div>
        <div class="field"><label for="kSort">Ordem dos jogos (sort_mode)</label><select id="kSort"><option value="0" ${!sort ? 'selected' : ''}>0 · Ordem em que foram copiados</option><option value="1" ${sort === 1 ? 'selected' : ''}>1 · A a Z</option><option value="2" ${sort === 2 ? 'selected' : ''}>2 · Z a A</option></select></div>
        <div class="field"><label for="kMd">Troca de disco para todos os jogos (multi_disc no [global])</label><input type="text" id="kMd" placeholder='Disc ' value="${esc(cfg.getGlobal('multi_disc') || '')}"></div>
      </div>
      <div class="panel"><h3>Categorias</h3>
        <p class="mute small">Até 12. Cada categoria é uma subpasta em SAROO/ISO. Com categorias ativas, jogos soltos em ISO somem do menu.</p>
        <div class="chips" id="kCats">${cats.map((c, i) => `<span class="chip">${esc(c)}<button data-i="${i}" aria-label="Remover ${esc(c)}">×</button></span>`).join('') || '<span class="mute small">Nenhuma</span>'}</div>
        <div class="row" style="margin-top:10px"><input type="text" id="kNewCat" placeholder="Nova categoria" maxlength="31"><button id="kAddCat">Adicionar</button></div>
      </div>
    </div>
    <div class="panel"><h3>Recomendações da comunidade</h3>
      <p class="mute small">Compara os jogos do seu cartão com as listas do williamdsw e do tpunix (precisa de internet).</p>
      <button id="kRec">${S.rec ? 'Atualizar comparação' : 'Comparar com as recomendações'}</button>
      <div id="kRecOut" style="margin-top:12px"></div>
    </div>
    <div class="panel"><h3>Verificação do arquivo</h3>
      ${issues.length ? issues.map(i => `<div class="issue"><span class="lvl ${i.level}"></span><span>${i.line ? `<span class="where">Linha ${i.line}</span><br>` : ''}${esc(i.msg)}</span><span></span></div>`).join('') : '<p class="mute">Nenhum problema: o firmware vai ler o arquivo inteiro.</p>'}
    </div>
    <div class="panel"><h3>Texto do saroocfg.txt</h3>
      <textarea class="code" id="kTxt" spellcheck="false" aria-label="Conteúdo do saroocfg.txt">${esc(cfg.toString())}</textarea>
      <div class="row" style="margin-top:10px"><button id="kApply">Aplicar texto editado</button><span class="mute small">Os campos acima e o texto são o mesmo arquivo.</span></div>
    </div>`;
  const on = (id, ev, fn) => { const el = v.querySelector(id); if (el) el[ev] = fn; };
  on('#kSave', 'onclick', saveCfg);
  on('#kLang', 'onchange', e => { if (e.target.value !== '') { cfg.setGlobal('lang_id', +e.target.value); cfgChanged(); } });
  on('#kSort', 'onchange', e => { cfg.setGlobal('sort_mode', +e.target.value); cfgChanged(); });
  on('#kMd', 'onchange', e => { cfg.setGlobal('multi_disc', e.target.value ? e.target.value.replace(/"/g, '') : null); cfgChanged(); });
  v.querySelectorAll('#kCats button').forEach(b => b.onclick = () => { const l = cats.slice(); l.splice(+b.dataset.i, 1); cfg.setCategories(l); cfgChanged(); });
  on('#kAddCat', 'onclick', async () => {
    const n = v.querySelector('#kNewCat').value.trim().replace(/"/g, '');
    if (!n) return;
    if (cats.length >= 12) { toast('O firmware aceita no máximo 12 categorias.'); return; }
    cfg.setCategories([...cats, n]); cfgChanged();
    const iso = await S.saroo.dir('ISO');
    if (iso && iso.mkdir && !await iso.dir(n) && await ask('Criar pasta', `Criar a pasta SAROO/ISO/${esc(n)} no cartão?`, 'Criar')) { await iso.mkdir(n); toast('Pasta criada. Mova os jogos para dentro dela e clique em Reler cartão.'); }
  });
  on('#kApply', 'onclick', () => { S.cfg = new C.SarooCfg(v.querySelector('#kTxt').value); cfgChanged(); toast('Texto aplicado.'); });
  on('#kRec', 'onclick', async () => {
    try { busy(true, 'Buscando recomendações…', 'GitHub', 50); await loadRec(); }
    catch (e) { toast('Não consegui baixar: ' + e.message, 6000); return; }
    finally { busy(false); }
    renderRecTable(v.querySelector('#kRecOut'));
  });
  if (S.rec) renderRecTable(v.querySelector('#kRecOut'));
}
function renderRecTable(el) {
  const rows = S.games.map(g => ({ g, r: recFor(g), cur: g.ip ? S.cfg.gameSettings(g.ip.gameId) : null })).filter(x => x.r && !sameLines(x.r.lines, x.cur));
  if (!rows.length) { el.innerHTML = '<p class="mute">Todos os jogos do cartão já seguem as recomendações.</p>'; return; }
  el.innerHTML = `<p><b>${rows.length}</b> jogo(s) com recomendação diferente do que está configurado.</p>
    <div class="scroll"><table class="tbl"><thead><tr><th><input type="checkbox" id="rAll" checked aria-label="Marcar todos"></th><th>Jogo</th><th>Atual</th><th>Recomendado</th></tr></thead><tbody>
    ${rows.map((x, i) => `<tr><td><input type="checkbox" data-i="${i}" checked aria-label="Aplicar em ${esc(x.g.folder)}"></td><td>${esc(x.g.folder)}<br><span class="mute small">${esc(x.g.ip.gameId)}</span></td><td><code>${esc((x.cur || []).join(' · ') || '—')}</code></td><td><code>${esc(x.r.lines.join(' · '))}</code><br><span class="mute small">${esc(x.r.src)}</span></td></tr>`).join('')}
    </tbody></table></div><button class="acc" id="rApply" style="margin-top:12px">Aplicar nos marcados</button>`;
  el.querySelector('#rAll').onchange = e => el.querySelectorAll('tbody input').forEach(c => c.checked = e.target.checked);
  el.querySelector('#rApply').onclick = () => {
    let n = 0;
    el.querySelectorAll('tbody input:checked').forEach(c => { const x = rows[+c.dataset.i]; S.cfg.setGameSettings(x.g.ip.gameId, x.r.lines, x.g.folder); n++; });
    cfgChanged(); toast(`${n} jogo(s) atualizados. Grave o saroocfg.txt no topo da página.`);
  };
}

function renderSaves() {
  const v = $('#v-saves');
  const byKey = new Map(S.games.filter(g => g.ip).map(g => [g.ip.gameId.slice(0, 8), g]));
  const used = S.saves.filter(s => s.used);
  const files = ['saroocfg.txt', 'SS_SAVE.BIN', 'SS_MEMS.BIN', 'SS_BUP.BIN', 'cover.bin'].filter(n => S.files[n]);
  v.innerHTML = `
    <div class="cols">
      <div class="panel"><h3>Backup</h3>
        <p class="mute">Baixa um .zip com os arquivos que só existem no seu cartão. Faça antes de atualizar o firmware ou formatar.</p>
        ${files.map(n => `<label class="row small"><input type="checkbox" data-f="${n}" ${n === 'cover.bin' ? '' : 'checked'}> ${n} <span class="mute">${fmtBytes(S.files[n].size)}</span></label>`).join('') || '<p class="mute">Nenhum arquivo de save ou config no cartão.</p>'}
        <button class="pri" id="sZip" style="margin-top:10px" ${files.length ? '' : 'disabled'}>Baixar backup (.zip)</button>
      </div>
      <div class="panel"><h3>${used.length} jogo(s) com save</h3>
        <p class="mute small">SS_SAVE.BIN guarda 64 KB de save por jogo, identificados pelos 8 primeiros caracteres do ID. ${S.saves.length} slots criados, ${fmtBytes(S.savesSize || 0)}. SS_MEMS.BIN é o cartão de memória virtual (copie saves pelo gerenciador de memória do Saturn).</p>
      </div>
    </div>
    <div class="panel"><div class="scroll"><table class="tbl"><thead><tr><th>Slot</th><th>ID</th><th>Jogo no cartão</th><th>Dados</th></tr></thead><tbody>
      ${S.saves.map(s => { const g = byKey.get(s.key8); return `<tr><td>${s.slot}</td><td><code>${esc(s.gameId)}</code></td><td>${g ? esc(g.folder) : '<span class="mute">não está no cartão</span>'}</td><td>${s.used ? '<span class="badge b-ok">tem save</span>' : '<span class="badge">vazio</span>'}</td></tr>`; }).join('') || '<tr><td colspan="4" class="mute">Nenhum save ainda.</td></tr>'}
    </tbody></table></div></div>`;
  v.querySelector('#sZip').onclick = async () => {
    const sel = [...v.querySelectorAll('[data-f]:checked')].map(c => c.dataset.f);
    if (!sel.length) return;
    busy(true, 'Montando backup…', sel.join(', '), 50);
    try {
      const list = [];
      for (const n of sel) list.push({ name: 'SAROO/' + n, data: new Uint8Array(await S.files[n].arrayBuffer()), date: new Date(S.files[n].lastModified) });
      const d = new Date(); const p = x => String(x).padStart(2, '0');
      download(`saroo-backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.zip`, C.makeZip(list));
    } catch (e) { toast('Erro no backup: ' + e.message, 6000); }
    finally { busy(false); }
  };
}

function renderAvisos(iss) {
  const v = $('#v-avisos');
  const lv = { grave: 'Grave', atencao: 'Atenção', info: 'Dica' };
  const fw = [S.files['ssfirm.bin'], S.files['mcuapp.bin']].filter(Boolean).map(f => `${f.name} de ${new Date(f.lastModified).toLocaleDateString('pt-BR')}`).join(' · ');
  v.innerHTML = `
    <div class="panel"><h3>${iss.filter(i => i.level === 'grave').length ? 'Há problemas que impedem jogos de carregar.' : iss.filter(i => i.level === 'atencao').length ? 'Tudo carrega, mas há pontos de atenção.' : 'Cartão em ordem.'}</h3>
    <p class="mute small">Firmware no cartão: ${esc(fw || 'não encontrado')}.</p></div>
    <div class="panel">${iss.length ? iss.map((i, k) => `<div class="issue"><span class="lvl ${i.level}"></span><span><span class="where">${lv[i.level]} · ${esc(i.area)}${i.game ? ' · ' + esc(i.game.folder) : ''}</span><br>${esc(i.msg)}</span>${i.fix ? `<button data-k="${k}">${esc(i.fix.label)}</button>` : '<span></span>'}</div>`).join('') : '<p class="mute">Nenhum aviso.</p>'}</div>`;
  v.querySelectorAll('[data-k]').forEach(b => b.onclick = () => iss[+b.dataset.k].fix.fn());
}

// ------------------------------------------------------------------ eventos
$('#btnOpen').onclick = openSD;
$('#btnOpen2').onclick = openSD;
$('#roLink').onclick = e => { e.preventDefault(); $('#roInput').click(); };
$('#roInput').onchange = async e => { const fs = [...e.target.files]; if (fs.length) await loadRoot(VDir.fromList(fs), true); };
$('#dlgX').onclick = closeDlg;
window.addEventListener('error', e => toast('Erro: ' + e.message, 15000));
window.addEventListener('unhandledrejection', e => toast('Erro: ' + (e.reason && e.reason.message || e.reason), 15000));
window.addEventListener('beforeunload', e => { if (S.cfgDirty || S.coverDirty) { e.preventDefault(); e.returnValue = ''; } });
window.SarooApp = { S, loadRoot, VDir, FSDir, rescan, render, showTab };
}
