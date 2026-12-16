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
let LANG = (() => { try { const v = localStorage.getItem('saroo-lang'); if (v === 'pt' || v === 'en') return v; } catch (e) { } return /^pt/i.test(navigator.language || '') ? 'pt' : 'en'; })();
const t = (pt, en) => LANG === 'en' ? en : pt;
C.setLang(LANG);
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
function ask(title, msg, okLabel) {
  okLabel = okLabel || t('Confirmar', 'Confirm');
  return new Promise(res => {
    const b = openDlg(title, `<p>${msg}</p><div class="row" style="justify-content:flex-end;margin-top:16px"><button id="askN">${t('Cancelar', 'Cancel')}</button><button class="pri" id="askY">${esc(okLabel)}</button></div>`);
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
    toast(t('Este navegador não deixa abrir pastas. Use Chrome ou Edge, ou o modo só leitura.', 'This browser cannot open folders. Use Chrome or Edge, or read-only mode.'), 6000);
    return;
  }
  let h;
  try { h = await window.showDirectoryPicker({ id: 'saroo-sd', mode: 'readwrite' }); }
  catch (e) { if (e.name !== 'AbortError') toast(t('Não foi possível abrir: ', 'Could not open: ') + e.message, 6000); return; }
  await loadRoot(new FSDir(h), false);
}
async function loadRoot(dir, ro) {
  let saroo = await dir.dir('SAROO');
  let root = dir;
  if (!saroo) {
    if (await dir.dir('ISO') || await dir.file('ssfirm.bin') || await dir.file('mcuapp.bin')) { saroo = dir; root = null; }
  }
  if (!saroo) {
    toast(t('Não achei a pasta SAROO aqui. Escolha a raiz do cartão SD (onde fica a pasta SAROO).', 'No SAROO folder here. Pick the root of the SD card (the one that contains the SAROO folder).'), 7000);
    return;
  }
  Object.assign(S, { root, saroo, ro, coverMods: new Map(), coverDirty: false, cfgDirty: false, rec: null });
  imgCache.clear();
  await rescan();
  $('#intro').hidden = true; $('#app').hidden = false; $('#tabs').hidden = false;
  S.dirName = dir.name && !/^[\\/]+$/.test(dir.name) ? dir.name : '';
  sdInfo();
  showTab(S.tab);
}

function sdInfo() {
  if (!S.saroo) { $('#sdinfo').textContent = t('Nenhum cartão aberto', 'No card open'); return; }
  $('#sdinfo').innerHTML = `${esc(S.dirName || t('Cartão SD', 'SD card'))}${S.ro ? ` · <span class="badge b-warn">${t('só leitura', 'read-only')}</span>` : ''}<br>${S.games.length} ${t('jogos', 'games')}`;
}
async function rescan() {
  busy(true, t('Lendo o cartão…', 'Reading the card…'), t('Arquivos do SAROO', 'SAROO files'), 5);
  try {
    const sd = S.saroo;
    S.cardIssues = [];
    const ci = (level, msg, fix) => S.cardIssues.push({ level, area: t('Cartão', 'Card'), msg, fix });
    S.files = {};
    for (const n of ['ssfirm.bin', 'mcuapp.bin', 'saroocfg.txt', 'cover.bin', 'SS_SAVE.BIN', 'SS_MEMS.BIN', 'SS_BUP.BIN']) S.files[n] = await sd.file(n);
    if (!S.files['ssfirm.bin']) ci('grave', t('Falta SAROO/ssfirm.bin (firmware do Saturn). Sem ele o menu não carrega.', 'SAROO/ssfirm.bin (Saturn firmware) is missing. Without it the menu does not load.'));
    if (!S.files['mcuapp.bin']) ci('grave', t('Falta SAROO/mcuapp.bin (firmware do MCU).', 'SAROO/mcuapp.bin (MCU firmware) is missing.'));
    if (S.root && await S.root.file('ramimage.bin')) ci('info', t('Há um ramimage.bin na raiz: era usado por firmwares antigos e pode ser apagado se você usa o firmware atual.', 'There is a ramimage.bin in the root: it was used by old firmwares and can be deleted if you use the current one.'));
    const upd = await sd.dir('update');
    if (upd) {
      const ents = (await upd.entries()).filter(e => e.kind === 'file');
      if (ents.length) ci('info', t(`Há ${ents.length} arquivo(s) em SAROO/update (${ents.map(e => e.name).join(', ')}): a atualização é aplicada na próxima vez que o Saturn ligar.`, `There are ${ents.length} file(s) in SAROO/update (${ents.map(e => e.name).join(', ')}): the update is applied the next time the Saturn is turned on.`));
    }
    // config
    S.cfgExists = !!S.files['saroocfg.txt'];
    S.cfg = new C.SarooCfg(S.cfgExists ? await S.files['saroocfg.txt'].text() : `[global]\nlang_id = ${t(2, 1)}\nsort_mode = 1\n`);
    if (!S.cfgExists) ci('atencao', t('Não existe saroocfg.txt. Sem ele o menu fica em chinês e sem ordem. Já preparei um com português e ordem A-Z: revise em Configuração e salve.', 'There is no saroocfg.txt. Without it the menu is in Chinese and unsorted. A proposal with English and A-Z order is ready: review it in Settings and save.'), { label: t('Ir para Configuração', 'Go to Settings'), fn: () => showTab('config') });
    // capas
    busy(true, t('Lendo o cartão…', 'Reading the card…'), 'cover.bin', 15);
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
    console.error(e); toast(t('Erro ao ler o cartão: ', 'Error reading the card: ') + e.message, 8000);
  } finally { busy(false); }
}

async function scanGames() {
  const iso = await S.saroo.dir('ISO');
  S.games = [];
  if (!iso) { S.cardIssues.push({ level: 'grave', area: t('Cartão', 'Card'), msg: t('Não existe a pasta SAROO/ISO, onde ficam os jogos.', 'The SAROO/ISO folder, where games go, does not exist.') }); return; }
  const cats = S.cfg.categories().slice(0, 12);
  const top = await iso.entries();
  const groups = [];
  if (cats.length) {
    for (const c of cats) {
      const d = await iso.dir(c);
      if (!d) S.cardIssues.push({ level: 'atencao', area: t('Cartão', 'Card'), msg: t(`A categoria "${c}" está no saroocfg.txt mas a pasta SAROO/ISO/${c} não existe.`, `Category "${c}" is in saroocfg.txt but the folder SAROO/ISO/${c} does not exist.`) });
      else groups.push([c, d]);
    }
    const loose = top.filter(e => e.kind === 'directory' && !cats.some(c => c.toLowerCase() === e.name.toLowerCase()));
    if (loose.length) S.cardIssues.push({ level: 'grave', area: t('Cartão', 'Card'), msg: t(`Com categorias ativas, o SAROO só mostra jogos dentro das pastas de categoria. Estas ${loose.length} pasta(s) em ISO ficam invisíveis: `, `With categories enabled, SAROO only shows games inside the category folders. These ${loose.length} folder(s) in ISO are hidden: `) + `${loose.slice(0, 8).map(e => e.name).join(', ')}${loose.length > 8 ? '…' : ''}.` });
  } else groups.push(['', iso]);
  const looseFiles = top.filter(e => e.kind === 'file' && /\.(cue|iso|bin|img|chd)$/i.test(e.name));
  if (looseFiles.length) S.cardIssues.push({ level: 'grave', area: t('Cartão', 'Card'), msg: t(`Há ${looseFiles.length} arquivo(s) de jogo soltos em SAROO/ISO (${looseFiles.slice(0, 5).map(e => e.name).join(', ')}). Cada jogo precisa ficar numa pasta própria.`, `There are ${looseFiles.length} loose game file(s) in SAROO/ISO (${looseFiles.slice(0, 5).map(e => e.name).join(', ')}). Each game must be in its own folder.`) });

  const all = [];
  for (const [cat, dir] of groups) for (const e of await dir.entries()) if (e.kind === 'directory' && e.name[0] !== '.') all.push([cat, dir, e.name]);
  let n = 0;
  for (const [cat, parent, folder] of all) {
    busy(true, t('Lendo os jogos…', 'Reading games…'), folder, 20 + 80 * (n++ / Math.max(1, all.length)));
    const g0 = { cat, folder, problems: [], fixes: [], files: [], ip: null, title: prettyName(folder), step: t('abrir a pasta', 'open the folder') };
    try { S.games.push(await readGame(cat, parent, folder, g0)); }
    catch (e) {
      console.error(folder, e);
      g0.problems.push({ level: 'grave', msg: t(`Erro ao ${g0.step}: ${e.name} — ${e.message}. O navegador não conseguiu ler esse arquivo; confira se o nome tem caractere estranho, espaço ou ponto no final, ou se o arquivo está corrompido (rode uma verificação de erros no cartão).`, `Failed to ${g0.step}: ${e.name} — ${e.message}. The browser could not read this file; check whether the name has odd characters or a trailing space or dot, or whether the file is corrupted (run an error check on the card).`) });
      S.games.push(g0);
    }
  }
  S.games.sort((a, b) => (a.cat + '/' + a.folder).localeCompare(b.cat + '/' + b.folder, undefined, { sensitivity: 'base' }));
  S.games.forEach((g, i) => g.n = i);
  postChecks();
}

async function readGame(cat, parent, folder, g) {
  g = g || { cat, folder, problems: [], fixes: [], files: [], ip: null };
  g.dir = await parent.dir(folder);
  g.step = t('listar a pasta', 'list the folder');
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
    if (cues.length > 1) prob('atencao', t(`A pasta tem ${cues.length} arquivos .cue; o SAROO usa o primeiro que encontrar no cartão, que pode não ser ${cues[0]}.`, `The folder has ${cues.length} .cue files; SAROO uses the first one it finds on the card, which may not be ${cues[0]}.`));
    g.step = t(`ler ${cues[0]}`, `read ${cues[0]}`);
    const cue = C.parseCue(await (await g.dir.file(cues[0])).text());
    cue.errors.forEach(m => prob('grave', m));
    cue.warnings.forEach(m => prob('atencao', m));
    g.step = t('conferir os arquivos do .cue', 'check the .cue files');
    for (const f of cue.files) if (!await g.dir.file(f.name)) prob('grave', t(`O .cue aponta para "${f.name}", que não está na pasta.`, `The .cue points to "${f.name}", which is not in the folder.`));
    g.tracks = cue.tracks.length;
    if (cue.files[0]) {
      g.step = t(`ler o início de ${cue.files[0].name}`, `read the start of ${cue.files[0].name}`);
      const bf = await g.dir.file(cue.files[0].name);
      if (bf) head = new Uint8Array(await bf.slice(0, 256).arrayBuffer());
    }
  } else if (isos.length) {
    g.kind = 'iso'; g.image = isos[isos.length - 1];
    if (isos.length > 1) prob('atencao', t(`A pasta tem ${isos.length} arquivos .iso e nenhum .cue; o SAROO pega o último que encontrar.`, `The folder has ${isos.length} .iso files and no .cue; SAROO takes the last one it finds.`));
    g.step = t(`ler o início de ${g.image}`, `read the start of ${g.image}`);
    head = new Uint8Array(await (await g.dir.file(g.image)).slice(0, 256).arrayBuffer());
  } else {
    g.kind = null;
    const other = g.files.filter(n => /\.(chd|ccd|mds|mdf|nrg|cdi|zip|7z|rar)$/i.test(n));
    if (other.length) prob('grave', t(`Formato que o SAROO não lê: ${other.join(', ')}. Converta para .cue + .bin (ou .iso).`, `Format SAROO cannot read: ${other.join(', ')}. Convert to .cue + .bin (or .iso).`));
    else if (bins.length === 1) {
      prob('grave', t(`Tem ${bins[0]} mas falta o .cue. Sem ele o SAROO não carrega o jogo.`, `${bins[0]} is here but the .cue is missing. Without it SAROO cannot load the game.`));
      const bf = await g.dir.file(bins[0]);
      head = new Uint8Array(await bf.slice(0, 256).arrayBuffer());
      const ipTry = C.parseIP(head);
      if (ipTry.ok) g.fixes.push({ label: t('Criar o .cue', 'Create the .cue'), fn: () => fixMakeCue(g, bins[0], ipTry.raw2352) });
    } else if (bins.length > 1) prob('grave', t(`Tem ${bins.length} arquivos .bin mas falta o .cue (jogo com várias faixas). Pegue o .cue original do dump.`, `There are ${bins.length} .bin files but no .cue (multi-track game). Get the original .cue from the dump.`));
    else if (!g.files.length) {
      const sub = (await g.dir.entries()).filter(e => e.kind === 'directory');
      prob('atencao', sub.length ? t(`Pasta sem jogo, com ${sub.length} subpasta(s) dentro. Se é uma categoria, cadastre em Configuração → Categorias.`, `Folder with no game and ${sub.length} subfolder(s) inside. If it is a category, add it in Settings → Categories.`) : t('Pasta vazia.', 'Empty folder.'));
    } else prob('grave', t('Nenhum .cue ou .iso nesta pasta.', 'No .cue or .iso in this folder.'));
  }
  if (head) {
    g.ip = C.parseIP(head);
    if (!g.ip.ok) { prob('grave', g.ip.error); g.ip = null; }
    else if (g.ip.coverIdTooLong) prob('info', t(`O ID "${g.ip.coverId}" tem mais de 11 caracteres: o cover.bin não consegue guardar capa para ele.`, `ID "${g.ip.coverId}" is longer than 11 characters: cover.bin cannot store a cover for it.`));
  }
  const fullLen = (path + (g.image || '')).length;
  if (fullLen > 250) prob('grave', t(`Caminho com ${fullLen} caracteres; o firmware aceita até ~250. Encurte o nome da pasta ou do arquivo.`, `Path is ${fullLen} characters long; the firmware accepts up to ~250. Shorten the folder or file name.`));
  if (/[^\x20-\x7e]/.test(folder)) prob('info', t('O nome da pasta tem acento ou caractere especial; pode aparecer estranho no menu do SAROO.', 'The folder name has accents or special characters; it may look odd in the SAROO menu.'));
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
    list.forEach(g => g.problems.push({ level: 'info', msg: t('Mesmo ID de jogo em outra pasta: ', 'Same game ID in another folder: ') + list.filter(x => x !== g).map(x => x.folder).join(', ') + t('. Eles dividem o mesmo save.', '. They share the same save.') }));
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
  return C.rankBoxarts(BOX, g.folder, { title: g.ip && g.ip.title, regions: C.regionHints(g.ip && g.ip.area), disc: g.ip && g.ip.discNum, limit, serialHits });
}

// editor de capa
function coverEditor(g, bitmap, sourceLabel) {
  const st = { h: autoSize(bitmap), mode: null, dither: false };
  st.mode = autoMode(bitmap, st.h);
  const b = openDlg(t('Capa: ', 'Cover: ') + g.title, `
    <div class="ed">
      <div><canvas id="edc" width="128" height="192"></canvas><div class="small mute" style="margin-top:6px">${t('Prévia em 2x, já com 256 cores (como fica no Saturn)', '2x preview, already in 256 colors (as on the Saturn)')}</div></div>
      <div>
        <p class="small mute">${t('Origem', 'Source')}: ${esc(sourceLabel)} · ${bitmap.width}×${bitmap.height}</p>
        <div class="field"><label for="edH">${t('Tamanho', 'Size')}</label><select id="edH"><option value="192">128 × 192 (${t('caixa alta, EUA/Europa', 'tall box, USA/Europe')})</option><option value="128">128 × 128 (${t('caixa quadrada, Japão', 'square box, Japan')})</option></select></div>
        <div class="field"><label for="edM">${t('Encaixe', 'Fit')}</label><select id="edM"><option value="ajustar">${t('Ajustar (bordas pretas)', 'Fit (black borders)')}</option><option value="cortar">${t('Preencher (corta as sobras)', 'Fill (crops the excess)')}</option><option value="esticar">${t('Esticar', 'Stretch')}</option></select></div>
        <label class="row small"><input type="checkbox" id="edD"> ${t('Pontilhado (melhora degradês, piora textos)', 'Dithering (better gradients, worse text)')}</label>
        <div class="row" style="margin-top:18px"><button class="pri" id="edOK">${t('Usar esta capa', 'Use this cover')}</button><button id="edCancel">${t('Cancelar', 'Cancel')}</button></div>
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
  b.querySelector('#edOK').onclick = () => { setCover(g, result); toast(t('Capa pronta. Salve o cover.bin na aba Capas para gravar no cartão.', 'Cover ready. Save cover.bin in the Covers tab to write it to the card.')); openGame(g); render(); };
  draw();
}
async function pickImageFor(g) {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*,.bmp';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    const u8 = new Uint8Array(await f.arrayBuffer());
    const bmp = C.decodeBMP8(u8);
    if (bmp && C.COVER_SIZES.some(([w, h]) => w === bmp.w && h === bmp.h)) {
      setCover(g, bmp); toast(t('BMP 8 bits importado sem conversão.', '8-bit BMP imported without conversion.')); openGame(g); render(); return;
    }
    try { coverEditor(g, await createImageBitmap(f), f.name); }
    catch (e) { toast(t('Não consegui abrir essa imagem: ', 'Could not open this image: ') + e.message, 6000); }
  };
  inp.click();
}
async function searchBoxart(g) {
  const cands = boxCandidates(g, 12);
  const b = openDlg(t('Buscar capa: ', 'Find cover: ') + g.title, `
    <div class="bar"><input type="search" id="bxq" value="${esc(g.folder)}" aria-label="${t('Buscar nome', 'Search name')}"><button id="bxgo">${t('Buscar', 'Search')}</button><button id="bxback">${t('Voltar', 'Back')}</button></div>
    <p class="small mute">${t(`Capas da base libretro-thumbnails (${BOX.length} capas de Saturn). As marcadas "mesmo ID do disco" vêm do ID gravado no jogo, então servem até para traduções e hacks. Clique na certa.`, `Covers from libretro-thumbnails (${BOX.length} Saturn covers). Those marked "same disc ID" come from the ID stored in the game, so they work even for translations and hacks. Click the right one.`)}</p>
    <div class="cands" id="bxl"></div>`);
  const show = list => {
    const el = b.querySelector('#bxl');
    if (!list.length) { el.innerHTML = `<div class="empty">${t('Nada parecido. Tente outro nome.', 'Nothing similar. Try another name.')}</div>`; return; }
    el.innerHTML = list.map((c, i) => `<button class="cand" data-i="${i}"><img alt="" data-n="${esc(c.name)}"><span>${esc(c.name)}</span>${c.bySerial ? `<span class="badge b-ok">${t('mesmo ID do disco', 'same disc ID')}</span>` : ''}</button>`).join('');
    el.querySelectorAll('img').forEach(async img => {
      try { const bm = await fetchBoxart(img.dataset.n); const cv = document.createElement('canvas'); cv.width = 160; cv.height = Math.round(160 * bm.height / bm.width); cv.getContext('2d').drawImage(bm, 0, 0, cv.width, cv.height); img.src = cv.toDataURL(); }
      catch (e) { img.alt = t('sem conexão', 'offline'); }
    });
    el.querySelectorAll('.cand').forEach(btn => btn.onclick = async () => {
      const name = list[+btn.dataset.i].name;
      try { busy(true, t('Baixando capa…', 'Downloading cover…'), name, 50); coverEditor(g, await fetchBoxart(name), 'libretro: ' + name); }
      catch (e) { toast(t('Falha ao baixar: ', 'Download failed: ') + e.message, 6000); }
      finally { busy(false); }
    });
  };
  show(cands);
  const go = () => show(C.rankBoxarts(BOX, b.querySelector('#bxq').value, { regions: C.regionHints(g.ip && g.ip.area), limit: 12, serialHits: g.ip ? C.boxartsBySerial(BOXSER, g.ip.productId, g.ip.discTotal > 1 ? g.ip.discNum : null) : [] }));
  b.querySelector('#bxgo').onclick = go;
  b.querySelector('#bxq').onkeydown = e => { if (e.key === 'Enter') go(); };
  b.querySelector('#bxback').onclick = () => openGame(g);
}
async function autoCovers() {
  const todo = S.games.filter(g => g.ip && !g.ip.coverIdTooLong && ['sem', 'fora'].includes(coverFor(g).state));
  if (!todo.length) { toast(t('Todos os jogos identificados já têm capa.', 'All identified games already have a cover.')); return; }
  if (!await ask(t('Baixar capas que faltam', 'Download missing covers'), t(`Vou procurar capa para <b>${todo.length}</b> jogo(s) na base libretro. Só aplico quando o ID do disco ou o nome bater com segurança; os outros ficam para você escolher manualmente.`, `I will look up covers for <b>${todo.length}</b> game(s) in the libretro database. A cover is applied only when the disc ID or the name is a safe match; the rest are left for you to pick manually.`), t('Buscar', 'Search'))) return;
  let ok = 0, fail = 0, unsure = [];
  for (let i = 0; i < todo.length; i++) {
    const g = todo[i];
    busy(true, t('Baixando capas…', 'Downloading covers…'), g.folder, 100 * i / todo.length);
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
  toast(t(`${ok} capa(s) aplicada(s)${fail ? `, ${fail} falharam no download` : ''}${unsure.length ? `, ${unsure.length} precisam de escolha manual (filtro "Sem capa")` : ''}.`, `${ok} cover(s) applied${fail ? `, ${fail} failed to download` : ''}${unsure.length ? `, ${unsure.length} need a manual pick ("No cover" filter)` : ''}.`), 8000);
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
  if (!await ask(t('Gravar cover.bin', 'Write cover.bin'), t(`O novo cover.bin terá <b>${list.length}</b> capas${slim ? ' (só os jogos do cartão)' : ''}. ${over ? `Passa do limite de ${C.COVER_FW_LIMIT} que o firmware lê, mas os jogos do seu cartão ficam no começo e serão encontrados.` : ''} ${S.coverU8 ? 'O arquivo atual vira cover.bin.bak.' : ''}${S.ro ? '<br><br>Modo só leitura: o arquivo será baixado para você copiar para SAROO/ no cartão.' : ''}`, `The new cover.bin will have <b>${list.length}</b> covers${slim ? ' (only the games on the card)' : ''}. ${over ? `That is over the ${C.COVER_FW_LIMIT} the firmware reads, but your card's games go first and will be found.` : ''} ${S.coverU8 ? 'The current file becomes cover.bin.bak.' : ''}${S.ro ? '<br><br>Read-only mode: the file will be downloaded for you to copy to SAROO/ on the card.' : ''}`), t('Gravar', 'Write'))) return;
  try {
    busy(true, t('Montando cover.bin…', 'Building cover.bin…'), `${list.length} ${t('capas', 'covers')}`, 40);
    await new Promise(r => setTimeout(r, 30));
    const out = C.buildCoverBin(list);
    busy(true, t('Gravando…', 'Writing…'), fmtBytes(out.length), 70);
    if (S.coverU8 && S.saroo.canWrite) await S.saroo.write('cover.bin.bak', S.coverU8);
    await S.saroo.write('cover.bin', out);
    if (S.saroo.canWrite) {
      S.coverU8 = out; S.coverEntries = C.parseCoverBin(out); S.coverMods = new Map(); S.coverDirty = false; imgCache.clear();
    }
    toast(t(`cover.bin gravado: ${list.length} capas, ${fmtBytes(out.length)}.`, `cover.bin written: ${list.length} covers, ${fmtBytes(out.length)}.`), 6000);
  } catch (e) { toast(t('Erro ao gravar: ', 'Write error: ') + e.message, 8000); }
  finally { busy(false); render(); }
}

// ------------------------------------------------------------------ config
async function saveCfg() {
  const txt = S.cfg.toString();
  const issues = S.cfg.validate().filter(i => i.level === 'grave');
  if (issues.length && !await ask(t('Configuração com erro grave', 'Settings have a serious error'), esc(issues[0].msg) + t('<br><br>Gravar mesmo assim?', '<br><br>Write anyway?'), t('Gravar', 'Write'))) return;
  try {
    if (S.files['saroocfg.txt'] && S.saroo.canWrite) await S.saroo.write('saroocfg.txt.bak', await S.files['saroocfg.txt'].arrayBuffer());
    await S.saroo.write('saroocfg.txt', txt);
    if (S.saroo.canWrite) { S.files['saroocfg.txt'] = await S.saroo.file('saroocfg.txt'); S.cfgExists = true; }
    S.cfgDirty = false;
    toast(S.saroo.canWrite ? t('saroocfg.txt gravado (a versão anterior ficou em saroocfg.txt.bak).', 'saroocfg.txt written (the previous version is in saroocfg.txt.bak).') : t('saroocfg.txt baixado: copie para a pasta SAROO do cartão.', 'saroocfg.txt downloaded: copy it to the SAROO folder on the card.'), 6000);
  } catch (e) { toast(t('Erro ao gravar: ', 'Write error: ') + e.message, 8000); }
  postChecks(); render();
}
const cfgChanged = () => { S.cfgDirty = true; postChecks(); render(); };
async function loadRec() {
  if (S.rec) return S.rec;
  const rec = [];
  for (const [name, url] of REC_SRC) {
    try { const r = await fetch(url); if (r.ok) rec.push([name, new C.SarooCfg(await r.text())]); } catch (e) { }
  }
  if (!rec.length) throw new Error(t('sem conexão com o GitHub', 'no connection to GitHub'));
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
  if (!await ask(t('Criar .cue', 'Create .cue'), t(`Criar <b>${esc(name)}</b> apontando para <b>${esc(bin)}</b> (uma faixa de dados, ${raw ? 'MODE1/2352' : 'MODE1/2048'})?${S.ro ? '<br>Modo só leitura: o arquivo será baixado.' : ''}`, `Create <b>${esc(name)}</b> pointing to <b>${esc(bin)}</b> (one data track, ${raw ? 'MODE1/2352' : 'MODE1/2048'})?${S.ro ? '<br>Read-only mode: the file will be downloaded.' : ''}`), t('Criar', 'Create'))) return;
  await g.dir.write(name, C.makeCue(bin, raw));
  toast(S.ro ? t(`Baixado ${name}: copie para a pasta do jogo.`, `${name} downloaded: copy it to the game folder.`) : t(`${name} criado.`, `${name} created.`));
  if (!S.ro) await rescan();
  render();
}

// ------------------------------------------------------------------ issues agregadas
function allIssues() {
  const out = [...S.cardIssues];
  S.cfg.validate().forEach(i => out.push({ level: i.level, area: 'saroocfg.txt', msg: (i.line ? `${t('Linha', 'Line')} ${i.line}: ` : '') + i.msg, fix: { label: t('Abrir configuração', 'Open settings'), fn: () => showTab('config') } }));
  for (const g of S.games) g.problems.forEach((p, k) => out.push({ level: p.level, area: t('Jogo', 'Game'), game: g, msg: p.msg, fix: g.fixes[0] && p.level === 'grave' && k === 0 ? g.fixes[0] : { label: t('Ver jogo', 'View game'), fn: () => openGame(g) } }));
  const fora = S.games.filter(g => coverFor(g).state === 'fora');
  if (fora.length) out.push({ level: 'atencao', area: t('Capas', 'Covers'), msg: t(`${fora.length} jogo(s) têm capa no cover.bin, mas depois da posição ${C.COVER_FW_LIMIT}, que o firmware não lê. Regravar o cover.bin traz essas capas para o começo.`, `${fora.length} game(s) have a cover in cover.bin, but past position ${C.COVER_FW_LIMIT}, which the firmware does not read. Rewriting cover.bin moves these covers to the start.`), fix: { label: t('Ir para Capas', 'Go to Covers'), fn: () => showTab('capas') } });
  if (S.multiMissing && S.multiMissing.length) out.push({ level: 'atencao', area: 'saroocfg.txt', msg: t(`${S.multiMissing.length} pasta(s) de jogo com vários discos sem multi_disc configurado: a troca de disco não funciona. Ex.: `, `${S.multiMissing.length} multi-disc game folder(s) without multi_disc set: disc swapping does not work. E.g.: `) + `${S.multiMissing.slice(0, 3).map(g => g.folder).join('; ')}.`, fix: { label: t('Adicionar multi_disc = "Disc " no [global]', 'Add multi_disc = "Disc " to [global]'), fn: () => { S.cfg.setGlobal('multi_disc', 'Disc '); cfgChanged(); toast(t('Adicionado. Salve a configuração.', 'Added. Save the settings.')); } } });
  if (S.cfg.getGlobal('sort_mode') === undefined || S.cfg.getGlobal('sort_mode') === 0) out.push({ level: 'info', area: 'saroocfg.txt', msg: t('Sem ordem alfabética: o menu mostra os jogos na ordem em que foram copiados para o cartão.', 'No alphabetical order: the menu lists games in the order they were copied to the card.'), fix: { label: t('Ativar ordem A-Z (sort_mode = 1)', 'Enable A-Z order (sort_mode = 1)'), fn: () => { S.cfg.setGlobal('sort_mode', 1); cfgChanged(); toast(t('Ordem A-Z ativada. Salve a configuração.', 'A-Z order enabled. Save the settings.')); } } });
  const ord = { grave: 0, atencao: 1, info: 2 };
  return out.sort((a, b) => ord[a.level] - ord[b.level]);
}

// ------------------------------------------------------------------ telas
const TABS = () => [['jogos', t('Jogos', 'Games')], ['capas', t('Capas', 'Covers')], ['config', t('Configuração', 'Settings')], ['saves', t('Saves e backup', 'Saves & backup')], ['avisos', t('Avisos', 'Warnings')]];
function showTab(tab) {
  S.tab = tab;
  TABS().forEach(([k]) => $('#v-' + k).hidden = k !== tab);
  render();
  window.scrollTo({ top: 0 });
}
function render() {
  if (!S.saroo) return;
  const iss = allIssues();
  const graves = iss.filter(i => i.level === 'grave').length;
  $('#tabs').innerHTML = TABS().map(([k, l]) => {
    let cnt = '';
    if (k === 'jogos') cnt = `<span class="cnt">${S.games.length}</span>`;
    if (k === 'capas' && S.coverDirty) cnt = `<span class="cnt">${t('não salvo', 'unsaved')}</span>`;
    if (k === 'config' && S.cfgDirty) cnt = `<span class="cnt">${t('não salvo', 'unsaved')}</span>`;
    if (k === 'avisos') cnt = `<span class="cnt ${graves ? 'bad' : ''}">${iss.filter(i => i.level !== 'info').length}</span>`;
    return `<button data-t="${k}" class="${S.tab === k ? 'on' : ''}">${l}${cnt}</button>`;
  }).join('');
  $('#tabs').querySelectorAll('button').forEach(b => b.onclick = () => showTab(b.dataset.t));
  ({ jogos: renderJogos, capas: renderCapas, config: renderConfig, saves: renderSaves, avisos: () => renderAvisos(iss) })[S.tab]();
}

function gameBadges(g) {
  const b = [];
  const lv = g.problems.reduce((m, p) => p.level === 'grave' ? 'grave' : m === 'grave' ? m : p.level === 'atencao' ? 'atencao' : m, null);
  if (lv === 'grave') b.push(`<span class="badge b-bad">${t('não carrega', 'won\'t load')}</span>`);
  else if (lv === 'atencao') b.push(`<span class="badge b-warn">${t('atenção', 'warning')}</span>`);
  if (g.ip && S.cfg.gameSettings(g.ip.gameId)) b.push('<span class="badge b-blue">config</span>');
  if (g.ip && g.ip.discTotal > 1) b.push(`<span class="badge">${t('disco', 'disc')} ${g.ip.discNum}/${g.ip.discTotal}</span>`);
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
      <div class="stat"><b>${S.games.length}</b><span>${t('pastas de jogo', 'game folders')}</span></div>
      <div class="stat"><b>${comCapa}</b><span>${t('com capa no menu', 'with a cover in the menu')}</span></div>
      <div class="stat"><b style="color:${prob ? 'var(--bad)' : 'var(--ok)'}">${prob}</b><span>${t('não vão carregar', 'won\'t load')}</span></div>
      <div class="stat"><b>${S.games.filter(g => g.ip && S.cfg.gameSettings(g.ip.gameId)).length}</b><span>${t('com ajuste no saroocfg.txt', 'with settings in saroocfg.txt')}</span></div>
    </div>
    <div class="bar">
      <input type="search" id="q" placeholder="${t('Buscar por nome, ID ou categoria', 'Search by name, ID or category')}" value="${esc(S.query)}" aria-label="${t('Buscar jogos', 'Search games')}">
      <select id="flt" aria-label="${t('Filtro', 'Filter')}">
        ${[['todos', t('Todos', 'All')], ['semcapa', t('Sem capa', 'No cover')], ['problema', t('Com problema', 'With problems')], ['config', t('Com ajuste', 'With settings')], ['novas', t('Capas novas (não salvas)', 'New covers (unsaved)')]].map(([k, l]) => `<option value="${k}" ${S.filter === k ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
      <button id="rescan">${t('Reler cartão', 'Reread card')}</button>
    </div>
    ${list.length ? `<div class="games">${list.map(g => {
      const cv = coverFor(g); const url = coverURL(cv);
      return `<button class="card" data-n="${S.games.indexOf(g)}">
        <div class="art">${url ? `<img src="${url}" alt="">` : `<div class="none">${cv.state === 'semid' ? t('Sem IP.BIN', 'No IP.BIN') : cv.state === 'removida' ? t('Capa removida', 'Cover removed') : t('Sem capa', 'No cover')}</div>`}
        ${cv.state === 'nova' ? `<span class="badge b-warn flag">${t('nova', 'new')}</span>` : cv.state === 'fora' ? `<span class="badge b-warn flag">${t('fora do limite', 'past the limit')}</span>` : ''}</div>
        <div class="meta"><span class="t">${esc(g.title)}</span><span class="id">${esc(g.ip ? g.ip.productId + ' ' + g.ip.version : '—')}</span><div class="bs">${gameBadges(g)}</div></div>
      </button>`;
    }).join('')}</div>` : `<div class="empty">${S.games.length ? t('Nenhum jogo com esse filtro.', 'No games match this filter.') : t('Nenhum jogo encontrado em SAROO/ISO.', 'No games found in SAROO/ISO.')}</div>`}`;
  const q = v.querySelector('#q');
  q.oninput = () => { S.query = q.value; const p = q.selectionStart; renderJogos(); const n = $('#q'); n.focus(); n.setSelectionRange(p, p); };
  v.querySelector('#flt').onchange = e => { S.filter = e.target.value; renderJogos(); };
  v.querySelector('#rescan').onclick = async () => { await rescan(); render(); };
  v.querySelectorAll('.card').forEach(c => c.onclick = () => openGame(S.games[+c.dataset.n]));
}

function openGame(g) {
  try { openGameInner(g); }
  catch (e) { console.error(e); toast(t('Erro ao abrir o jogo: ', 'Error opening the game: ') + e.message + ' — ' + ((e.stack || '').split('\n')[1] || '').trim(), 15000); }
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
  const stateTxt = { ok: t('No cover.bin', 'In cover.bin'), nova: t('Nova (falta salvar o cover.bin)', 'New (cover.bin not saved yet)'), sem: t('Sem capa', 'No cover'), fora: t('Está no cover.bin, mas depois da posição 2048 (o firmware não lê)', 'In cover.bin, but past position 2048 (the firmware does not read it)'), removida: t('Será removida ao salvar', 'Will be removed on save'), semid: t('Jogo não identificado', 'Game not identified') }[cv.state];
  const b = openDlg(g.title, `
    <div class="gd">
      <div>
        <div class="big">${url ? `<img src="${url}" alt="${t('Capa', 'Cover')}">` : `<span class="mute small">${t('Sem capa', 'No cover')}</span>`}</div>
        <p class="small mute">${esc(stateTxt)}</p>
        ${ip && !ip.coverIdTooLong ? `<div class="row"><button class="pri" id="gBox">${t('Buscar capa', 'Find cover')}</button><button id="gImg">${t('Enviar imagem', 'Upload image')}</button>${cv.img ? `<button id="gPng">${t('Baixar PNG', 'Download PNG')}</button>` : ''}${cv.state === 'nova' || cv.state === 'ok' || cv.state === 'fora' ? `<button id="gDel">${t('Remover capa', 'Remove cover')}</button>` : ''}</div>` : ''}
      </div>
      <div>
        <dl class="kv">
          <dt>${t('Pasta', 'Folder')}</dt><dd>SAROO/ISO/${esc(g.cat ? g.cat + '/' : '')}${esc(g.folder)}</dd>
          <dt>${t('Imagem', 'Image')}</dt><dd>${esc(g.image || '—')}${g.kind === 'cue' ? ` · ${g.tracks} ${t('faixa(s)', 'track(s)')}` : ''}</dd>
          ${ip ? `<dt>ID</dt><dd>${esc(ip.productId)} · ${esc(ip.version)}</dd>
          <dt>${t('Título no disco', 'Title on disc')}</dt><dd>${esc(ip.title || '—')}</dd>
          <dt>${t('Região', 'Region')}</dt><dd>${esc(ip.areaNames.join(', ') || ip.area)}</dd>
          <dt>${t('Lançamento', 'Release')}</dt><dd>${esc(ip.dateFmt)} · ${esc(ip.device)}</dd>
          <dt>${t('Fabricante', 'Maker')}</dt><dd>${esc(ip.maker)}</dd>
          <dt>${t('Capa (ID~hash)', 'Cover (ID~hash)')}</dt><dd><code>${esc(ip.coverId)}~${ip.hashHex}</code></dd>
          <dt>Save</dt><dd>${(() => { const s = S.saves.find(x => x.key8 === ip.gameId.slice(0, 8)); return s ? `slot ${s.slot} ${t('em', 'in')} SS_SAVE.BIN${s.used ? '' : t(' (vazio)', ' (empty)')}` : t('nenhum ainda', 'none yet'); })()}</dd>` : ''}
        </dl>
        ${g.problems.length ? `<div class="panel" style="padding:12px">${g.problems.map(p => `<div class="issue"><span class="lvl ${p.level}"></span><span>${esc(p.msg)}</span><span></span></div>`).join('')}${g.fixes.map((f, i) => `<button class="acc" data-fix="${i}" style="margin-top:8px">${esc(f.label)}</button>`).join('')}</div>` : ''}
        ${ip ? `<h3 style="font-size:18px;margin:6px 0 10px">${t('Ajustes deste jogo', 'Settings for this game')}</h3>
        <div class="cols" style="gap:10px">
          <div class="field"><label for="fSD">sector_delay (µs)</label><input type="number" id="fSD" min="0" value="${esc(parsed.sector_delay)}"></div>
          <div class="field"><label for="fPD">play_delay (µs)</label><input type="number" id="fPD" min="0" value="${esc(parsed.play_delay)}"></div>
          <div class="field"><label for="fED">pend_delay (µs)</label><input type="number" id="fED" min="0" value="${esc(parsed.pend_delay)}"></div>
          <div class="field"><label for="fEX">${t('Cartucho de RAM', 'RAM cart')}</label><select id="fEX"><option value="">${t('Padrão', 'Default')}</option><option value="1M" ${parsed.exmem === '1M' ? 'selected' : ''}>1 MB (exmem_1M)</option><option value="4M" ${parsed.exmem === '4M' ? 'selected' : ''}>4 MB (exmem_4M)</option></select></div>
          <div class="field"><label for="fMD">multi_disc</label><input type="text" id="fMD" placeholder='${t('ex.: Disc ', 'e.g. Disc ')}' value="${esc(parsed.multi_disc)}"></div>
        </div>
        ${extra.length ? `<p class="small mute">${t('Outras linhas mantidas', 'Other lines kept')}: <code>${extra.map(esc).join(' · ')}</code></p>` : ''}
        <div class="row"><button class="pri" id="gSave">${t('Aplicar ajustes', 'Apply settings')}</button><button id="gRec">${S.rec ? t('Recomendação', 'Recommendation') : t('Buscar recomendação', 'Get recommendation')}</button></div>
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
    cfgChanged(); toast(t('Ajustes aplicados. Salve na aba Configuração para gravar no cartão.', 'Settings applied. Save in the Settings tab to write them to the card.')); openGame(g);
  });
  on('#gRec', async () => {
    try { busy(true, t('Buscando recomendações…', 'Fetching recommendations…'), 'GitHub', 50); await loadRec(); }
    catch (e) { toast(t('Não consegui baixar as recomendações: ', 'Could not download the recommendations: ') + e.message, 6000); return; }
    finally { busy(false); }
    const r = recFor(g);
    b.querySelector('#gRecOut').innerHTML = r ? recHtml(g, r, cur) : `<span class="mute">${t('Nenhuma recomendação para este jogo nas listas do williamdsw e do tpunix. Se ele roda bem, não precisa de ajuste.', 'No recommendation for this game in the williamdsw and tpunix lists. If it runs fine, it needs no tweak.')}</span>`;
    const ap = b.querySelector('#gRecApply'); if (ap) ap.onclick = () => { S.cfg.setGameSettings(ip.gameId, r.lines, g.folder); cfgChanged(); toast(t('Recomendação aplicada. Salve na aba Configuração.', 'Recommendation applied. Save in the Settings tab.')); openGame(g); };
  });
  const ap = b.querySelector('#gRecApply');
  if (ap && rec) ap.onclick = () => { S.cfg.setGameSettings(ip.gameId, rec.lines, g.folder); cfgChanged(); toast(t('Recomendação aplicada. Salve na aba Configuração.', 'Recommendation applied. Save in the Settings tab.')); openGame(g); };
}
function recHtml(g, rec, cur) {
  const same = sameLines(rec.lines, cur);
  return `<div class="panel" style="padding:12px;margin:0">${t('Recomendado por', 'Recommended by')} <b>${esc(rec.src)}</b>: <code>${rec.lines.map(esc).join(' · ')}</code> ${same ? `<span class="badge b-ok">${t('já aplicado', 'already applied')}</span>` : `<button class="acc" id="gRecApply" style="margin-top:8px">${t('Aplicar recomendação', 'Apply recommendation')}</button>`}</div>`;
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
      <h3>${total ? t(`O cover.bin tem ${total} capas; o firmware lê só ${C.COVER_FW_LIMIT}.`, `cover.bin has ${total} covers; the firmware only reads ${C.COVER_FW_LIMIT}.`) : t('Ainda não há cover.bin no cartão.', 'There is no cover.bin on the card yet.')}</h3>
      <div class="meter" aria-label="${t('Uso do índice', 'Index usage')}"><i class="${total > C.COVER_FW_LIMIT ? 'over' : ''}" style="width:${pct}%"></i></div>
      <p class="mute small">${total ? `${fmtBytes(S.coverU8.length)} · ${Math.max(0, C.COVER_FW_LIMIT - total)} ${t('vagas livres antes do limite.', 'free slots before the limit.')} ` : ''}${t(`O firmware procura a capa pelo ID do jogo e por um hash do IP.BIN, só nas primeiras ${C.COVER_FW_LIMIT} entradas do índice. Ao salvar, o gerenciador coloca os jogos do seu cartão no começo do arquivo.`, `The firmware looks up each cover by game ID and an IP.BIN hash, only in the first ${C.COVER_FW_LIMIT} index entries. When saving, the manager puts your card's games at the start of the file.`)}</p>
    </div>
    <div class="stats">
      <div class="stat"><b>${(st.ok || 0) + (st.nova || 0)}</b><span>${t('jogos com capa no menu', 'games with a cover in the menu')}</span></div>
      <div class="stat"><b style="color:var(--warn)">${(st.sem || 0) + (st.removida || 0)}</b><span>${t('sem capa', 'no cover')}</span></div>
      <div class="stat"><b style="color:var(--warn)">${st.fora || 0}</b><span>${t('capa fora do limite', 'cover past the limit')}</span></div>
      <div class="stat"><b>${[...S.coverMods.values()].filter(Boolean).length}</b><span>${t('capas novas não salvas', 'new unsaved covers')}</span></div>
    </div>
    <div class="cols">
      <div class="panel"><h3>${t('Completar capas', 'Fill in covers')}</h3><p class="mute">${t('Procura na base libretro os jogos sem capa e aplica quando o ID do disco ou o nome bater com segurança. Precisa de internet.', 'Looks up games without a cover in the libretro database and applies one when the disc ID or name is a safe match. Needs internet.')}</p><button class="pri" id="cAuto">${t('Baixar capas que faltam', 'Download missing covers')}</button> <button id="cSem">${t('Ver jogos sem capa', 'Show games without cover')}</button></div>
      <div class="panel"><h3>${t('Gravar cover.bin', 'Write cover.bin')}</h3>
        <p class="mute">${t(`<b>Completo</b> (${fullN} capas): mantém a base inteira, para jogos que você ainda vai copiar.<br><b>Enxuto</b> (${slimN} capas): só os jogos do cartão. Arquivo bem menor e sobra espaço para capas suas.`, `<b>Full</b> (${fullN} covers): keeps the whole database, for games you will copy later.<br><b>Slim</b> (${slimN} covers): only the games on the card. Much smaller file, with room for your own covers.`)}</p>
        <div class="row"><button class="pri" id="cFull">${t('Gravar completo', 'Write full')}</button><button id="cSlim">${t('Gravar enxuto', 'Write slim')}</button>${S.coverDirty ? `<button id="cUndo">${t('Descartar mudanças', 'Discard changes')}</button>` : ''}</div>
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
    ${S.cfgDirty || !S.cfgExists ? `<div class="panel" style="border-color:var(--acc)"><div class="row"><b style="flex:1">${S.cfgExists ? t('Há mudanças não gravadas no saroocfg.txt.', 'There are unsaved changes in saroocfg.txt.') : t('O cartão ainda não tem saroocfg.txt. Este é o arquivo proposto.', 'The card has no saroocfg.txt yet. This is the proposed file.')}</b><button class="acc" id="kSave">${t('Gravar saroocfg.txt', 'Write saroocfg.txt')}</button></div></div>` : ''}
    <div class="cols">
      <div class="panel"><h3>Menu</h3>
        <div class="field"><label for="kLang">${t('Idioma do menu (lang_id)', 'Menu language (lang_id)')}</label><select id="kLang">${C.LANGS.map(([i, n]) => `<option value="${i}" ${lang === i ? 'selected' : ''}>${i} · ${esc(n)}</option>`).join('')}${lang === undefined ? `<option value="" selected>${t('Não definido (chinês)', 'Not set (Chinese)')}</option>` : ''}</select></div>
        <div class="field"><label for="kSort">${t('Ordem dos jogos (sort_mode)', 'Game order (sort_mode)')}</label><select id="kSort"><option value="0" ${!sort ? 'selected' : ''}>0 · ${t('Ordem em que foram copiados', 'Order they were copied')}</option><option value="1" ${sort === 1 ? 'selected' : ''}>1 · ${t('A a Z', 'A to Z')}</option><option value="2" ${sort === 2 ? 'selected' : ''}>2 · ${t('Z a A', 'Z to A')}</option></select></div>
        <div class="field"><label for="kMd">${t('Troca de disco para todos os jogos (multi_disc no [global])', 'Disc swapping for all games (multi_disc in [global])')}</label><input type="text" id="kMd" placeholder='Disc ' value="${esc(cfg.getGlobal('multi_disc') || '')}"></div>
      </div>
      <div class="panel"><h3>${t('Categorias', 'Categories')}</h3>
        <p class="mute small">${t('Até 12. Cada categoria é uma subpasta em SAROO/ISO. Com categorias ativas, jogos soltos em ISO somem do menu.', 'Up to 12. Each category is a subfolder of SAROO/ISO. With categories enabled, games loose in ISO disappear from the menu.')}</p>
        <div class="chips" id="kCats">${cats.map((c, i) => `<span class="chip">${esc(c)}<button data-i="${i}" aria-label="${t('Remover', 'Remove')} ${esc(c)}">×</button></span>`).join('') || `<span class="mute small">${t('Nenhuma', 'None')}</span>`}</div>
        <div class="row" style="margin-top:10px"><input type="text" id="kNewCat" placeholder="${t('Nova categoria', 'New category')}" maxlength="31"><button id="kAddCat">${t('Adicionar', 'Add')}</button></div>
      </div>
    </div>
    <div class="panel"><h3>${t('Recomendações da comunidade', 'Community recommendations')}</h3>
      <p class="mute small">${t('Compara os jogos do seu cartão com as listas do williamdsw e do tpunix (precisa de internet).', 'Compares the games on your card with the williamdsw and tpunix lists (needs internet).')}</p>
      <button id="kRec">${S.rec ? t('Atualizar comparação', 'Refresh comparison') : t('Comparar com as recomendações', 'Compare with recommendations')}</button>
      <div id="kRecOut" style="margin-top:12px"></div>
    </div>
    <div class="panel"><h3>${t('Verificação do arquivo', 'File check')}</h3>
      ${issues.length ? issues.map(i => `<div class="issue"><span class="lvl ${i.level}"></span><span>${i.line ? `<span class="where">${t('Linha', 'Line')} ${i.line}</span><br>` : ''}${esc(i.msg)}</span><span></span></div>`).join('') : `<p class="mute">${t('Nenhum problema: o firmware vai ler o arquivo inteiro.', 'No problems: the firmware will read the whole file.')}</p>`}
    </div>
    <div class="panel"><h3>${t('Texto do saroocfg.txt', 'saroocfg.txt text')}</h3>
      <textarea class="code" id="kTxt" spellcheck="false" aria-label="saroocfg.txt">${esc(cfg.toString())}</textarea>
      <div class="row" style="margin-top:10px"><button id="kApply">${t('Aplicar texto editado', 'Apply edited text')}</button><span class="mute small">${t('Os campos acima e o texto são o mesmo arquivo.', 'The fields above and this text are the same file.')}</span></div>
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
    if (cats.length >= 12) { toast(t('O firmware aceita no máximo 12 categorias.', 'The firmware accepts at most 12 categories.')); return; }
    cfg.setCategories([...cats, n]); cfgChanged();
    const iso = await S.saroo.dir('ISO');
    if (iso && iso.mkdir && !await iso.dir(n) && await ask(t('Criar pasta', 'Create folder'), t(`Criar a pasta SAROO/ISO/${esc(n)} no cartão?`, `Create the folder SAROO/ISO/${esc(n)} on the card?`), t('Criar', 'Create'))) { await iso.mkdir(n); toast(t('Pasta criada. Mova os jogos para dentro dela e clique em Reler cartão.', 'Folder created. Move the games into it and click Reread card.')); }
  });
  on('#kApply', 'onclick', () => { S.cfg = new C.SarooCfg(v.querySelector('#kTxt').value); cfgChanged(); toast(t('Texto aplicado.', 'Text applied.')); });
  on('#kRec', 'onclick', async () => {
    try { busy(true, t('Buscando recomendações…', 'Fetching recommendations…'), 'GitHub', 50); await loadRec(); }
    catch (e) { toast(t('Não consegui baixar: ', 'Could not download: ') + e.message, 6000); return; }
    finally { busy(false); }
    renderRecTable(v.querySelector('#kRecOut'));
  });
  if (S.rec) renderRecTable(v.querySelector('#kRecOut'));
}
function renderRecTable(el) {
  const rows = S.games.map(g => ({ g, r: recFor(g), cur: g.ip ? S.cfg.gameSettings(g.ip.gameId) : null })).filter(x => x.r && !sameLines(x.r.lines, x.cur));
  if (!rows.length) { el.innerHTML = `<p class="mute">${t('Todos os jogos do cartão já seguem as recomendações.', 'All games on the card already follow the recommendations.')}</p>`; return; }
  el.innerHTML = `<p><b>${rows.length}</b> ${t('jogo(s) com recomendação diferente do que está configurado.', 'game(s) with a recommendation different from the current settings.')}</p>
    <div class="scroll"><table class="tbl"><thead><tr><th><input type="checkbox" id="rAll" checked aria-label="${t('Marcar todos', 'Select all')}"></th><th>${t('Jogo', 'Game')}</th><th>${t('Atual', 'Current')}</th><th>${t('Recomendado', 'Recommended')}</th></tr></thead><tbody>
    ${rows.map((x, i) => `<tr><td><input type="checkbox" data-i="${i}" checked aria-label="${t('Aplicar em', 'Apply to')} ${esc(x.g.folder)}"></td><td>${esc(x.g.folder)}<br><span class="mute small">${esc(x.g.ip.gameId)}</span></td><td><code>${esc((x.cur || []).join(' · ') || '—')}</code></td><td><code>${esc(x.r.lines.join(' · '))}</code><br><span class="mute small">${esc(x.r.src)}</span></td></tr>`).join('')}
    </tbody></table></div><button class="acc" id="rApply" style="margin-top:12px">${t('Aplicar nos marcados', 'Apply to selected')}</button>`;
  el.querySelector('#rAll').onchange = e => el.querySelectorAll('tbody input').forEach(c => c.checked = e.target.checked);
  el.querySelector('#rApply').onclick = () => {
    let n = 0;
    el.querySelectorAll('tbody input:checked').forEach(c => { const x = rows[+c.dataset.i]; S.cfg.setGameSettings(x.g.ip.gameId, x.r.lines, x.g.folder); n++; });
    cfgChanged(); toast(t(`${n} jogo(s) atualizados. Grave o saroocfg.txt no topo da página.`, `${n} game(s) updated. Write saroocfg.txt at the top of the page.`));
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
        <p class="mute">${t('Baixa um .zip com os arquivos que só existem no seu cartão. Faça antes de atualizar o firmware ou formatar.', 'Downloads a .zip with the files that only exist on your card. Do it before updating the firmware or formatting.')}</p>
        ${files.map(n => `<label class="row small"><input type="checkbox" data-f="${n}" ${n === 'cover.bin' ? '' : 'checked'}> ${n} <span class="mute">${fmtBytes(S.files[n].size)}</span></label>`).join('') || `<p class="mute">${t('Nenhum arquivo de save ou config no cartão.', 'No save or config files on the card.')}</p>`}
        <button class="pri" id="sZip" style="margin-top:10px" ${files.length ? '' : 'disabled'}>${t('Baixar backup (.zip)', 'Download backup (.zip)')}</button>
      </div>
      <div class="panel"><h3>${used.length} ${t('jogo(s) com save', 'game(s) with saves')}</h3>
        <p class="mute small">${t(`SS_SAVE.BIN guarda 64 KB de save por jogo, identificados pelos 8 primeiros caracteres do ID. ${S.saves.length} slots criados, ${fmtBytes(S.savesSize || 0)}. SS_MEMS.BIN é o cartão de memória virtual (copie saves pelo gerenciador de memória do Saturn).`, `SS_SAVE.BIN holds 64 KB of save data per game, identified by the first 8 characters of the ID. ${S.saves.length} slots created, ${fmtBytes(S.savesSize || 0)}. SS_MEMS.BIN is the virtual memory card (copy saves with the Saturn memory manager).`)}</p>
      </div>
    </div>
    <div class="panel"><div class="scroll"><table class="tbl"><thead><tr><th>Slot</th><th>ID</th><th>${t('Jogo no cartão', 'Game on card')}</th><th>${t('Dados', 'Data')}</th></tr></thead><tbody>
      ${S.saves.map(s => { const g = byKey.get(s.key8); return `<tr><td>${s.slot}</td><td><code>${esc(s.gameId)}</code></td><td>${g ? esc(g.folder) : `<span class="mute">${t('não está no cartão', 'not on the card')}</span>`}</td><td>${s.used ? `<span class="badge b-ok">${t('tem save', 'has save')}</span>` : `<span class="badge">${t('vazio', 'empty')}</span>`}</td></tr>`; }).join('') || `<tr><td colspan="4" class="mute">${t('Nenhum save ainda.', 'No saves yet.')}</td></tr>`}
    </tbody></table></div></div>`;
  v.querySelector('#sZip').onclick = async () => {
    const sel = [...v.querySelectorAll('[data-f]:checked')].map(c => c.dataset.f);
    if (!sel.length) return;
    busy(true, t('Montando backup…', 'Building backup…'), sel.join(', '), 50);
    try {
      const list = [];
      for (const n of sel) list.push({ name: 'SAROO/' + n, data: new Uint8Array(await S.files[n].arrayBuffer()), date: new Date(S.files[n].lastModified) });
      const d = new Date(); const p = x => String(x).padStart(2, '0');
      download(`saroo-backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.zip`, C.makeZip(list));
    } catch (e) { toast(t('Erro no backup: ', 'Backup error: ') + e.message, 6000); }
    finally { busy(false); }
  };
}

function renderAvisos(iss) {
  const v = $('#v-avisos');
  const lv = { grave: t('Grave', 'Serious'), atencao: t('Atenção', 'Warning'), info: t('Dica', 'Tip') };
  const fw = [S.files['ssfirm.bin'], S.files['mcuapp.bin']].filter(Boolean).map(f => `${f.name} ${t('de', 'from')} ${new Date(f.lastModified).toLocaleDateString(LANG === 'en' ? 'en-US' : 'pt-BR')}`).join(' · ');
  v.innerHTML = `
    <div class="panel"><h3>${iss.filter(i => i.level === 'grave').length ? t('Há problemas que impedem jogos de carregar.', 'Some problems keep games from loading.') : iss.filter(i => i.level === 'atencao').length ? t('Tudo carrega, mas há pontos de atenção.', 'Everything loads, but some things need attention.') : t('Cartão em ordem.', 'Card is in order.')}</h3>
    <p class="mute small">${t('Firmware no cartão', 'Firmware on the card')}: ${esc(fw || t('não encontrado', 'not found'))}.</p></div>
    <div class="panel">${iss.length ? iss.map((i, k) => `<div class="issue"><span class="lvl ${i.level}"></span><span><span class="where">${lv[i.level]} · ${esc(i.area)}${i.game ? ' · ' + esc(i.game.folder) : ''}</span><br>${esc(i.msg)}</span>${i.fix ? `<button data-k="${k}">${esc(i.fix.label)}</button>` : '<span></span>'}</div>`).join('') : `<p class="mute">${t('Nenhum aviso.', 'No warnings.')}</p>`}</div>`;
  v.querySelectorAll('[data-k]').forEach(b => b.onclick = () => iss[+b.dataset.k].fix.fn());
}

// ------------------------------------------------------------------ eventos
$('#btnOpen').onclick = openSD;
$('#btnOpen2').onclick = openSD;
$('#roLink').onclick = e => { e.preventDefault(); $('#roInput').click(); };
$('#roInput').onchange = async e => { const fs = [...e.target.files]; if (fs.length) await loadRoot(VDir.fromList(fs), true); };
$('#dlgX').onclick = closeDlg;
window.addEventListener('error', e => toast(t('Erro: ', 'Error: ') + e.message, 15000));
window.addEventListener('unhandledrejection', e => toast(t('Erro: ', 'Error: ') + (e.reason && e.reason.message || e.reason), 15000));
function applyStatic() {
  document.documentElement.lang = LANG === 'en' ? 'en' : 'pt-BR';
  document.querySelectorAll('[data-en]').forEach(el => {
    if (el.dataset.pt === undefined) el.dataset.pt = el.innerHTML;
    el.innerHTML = LANG === 'en' ? el.dataset.en : el.dataset.pt;
  });
  document.querySelectorAll('#langSw button').forEach(b => b.classList.toggle('on', b.dataset.l === LANG));
  document.title = 'SAROO Manager';
  sdInfo();
}
async function setLang(l) {
  if (l === LANG) return;
  LANG = l; C.setLang(l);
  try { localStorage.setItem('saroo-lang', l); } catch (e) { }
  applyStatic();
  if (!S.saroo) return;
  // mensagens da leitura são geradas na hora: relê o cartão se não houver config pendente
  if (!S.cfgDirty) { await rescan(); sdInfo(); }
  else toast(t('Alguns avisos só mudam de idioma depois de gravar a configuração e reler o cartão.', 'Some warnings switch language only after you save the settings and reread the card.'), 7000);
  render();
}
document.querySelectorAll('#langSw button').forEach(b => b.onclick = () => setLang(b.dataset.l));
applyStatic();
window.addEventListener('beforeunload', e => { if (S.cfgDirty || S.coverDirty) { e.preventDefault(); e.returnValue = ''; } });
window.SarooApp = { S, loadRoot, VDir, FSDir, rescan, render, showTab };
}
