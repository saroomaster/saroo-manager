/*
 * SAROO Manager - núcleo (formatos e regras do firmware oficial tpunix/SAROO)
 * Tudo aqui é puro (sem DOM) para poder ser testado no Node.
 * Referências no firmware: Firm_MCU/Saturn/saturn_utils.c, cdimg.c
 */
(function (root) {
  'use strict';

  const IP_SIG = 'SEGA SEGASATURN ';
  const COVER_INDEX_MAX = 0x4000;        // entradas reservadas no índice (covertool)
  const COVER_INDEX_BYTES = COVER_INDEX_MAX * 32;
  const COVER_FW_LIMIT = 2048;           // o firmware só lê 64 KB do índice (find_cover)
  const COVER_SIZES = [[128, 192], [128, 128]];

  let LANG = 'pt';
  const T = (pt, en) => LANG === 'en' ? en : pt;
  function setLang(l) { LANG = l === 'en' ? 'en' : 'pt'; }
  const LANGS = [
    [0, '中文 (Chinese)'], [1, 'English'], [2, 'Português do Brasil'], [3, '日本語 (Japanese)'],
    [4, 'Français'], [5, 'Русский (Russian)'], [6, '繁中 (Trad. Chinese)'], [7, 'Deutsch'],
    [8, 'Español'], [9, 'Italiano'], [10, 'Polski'], [11, 'Svenska'], [12, 'Ελληνικά (Greek)'],
    [13, 'Română'],
  ];

  // ---------------------------------------------------------------- utilidades
  function latin1(u8, start, len) {
    let s = '';
    const end = Math.min(u8.length, start + len);
    for (let i = start; i < end; i++) s += String.fromCharCode(u8[i]);
    return s;
  }
  function cstr(u8, start, len) {
    const s = latin1(u8, start, len);
    const z = s.indexOf('\0');
    return z >= 0 ? s.slice(0, z) : s;
  }
  function hex8(n) { return (n >>> 0).toString(16).toUpperCase().padStart(8, '0'); }

  function adler32(u8, start = 0, len = u8.length - start) {
    let a = 1, b = 0;
    for (let i = start; i < start + len; i++) {
      a = (a + u8[i]) % 65521;
      b = (b + a) % 65521;
    }
    return ((b << 16) | a) >>> 0;
  }

  let CRC_TABLE = null;
  function crc32(u8) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        CRC_TABLE[n] = c >>> 0;
      }
    }
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  // ---------------------------------------------------------------- IP.BIN
  // Mesma lógica de load_cover()/get_gameid(): se não começar com a assinatura,
  // assume setor raw de 2352 bytes (cabeçalho de 16 bytes).
  function coverIdFrom16(gid16) {
    let g = gid16;
    const z = g.indexOf('\0'); if (z >= 0) g = g.slice(0, z);
    const v = g.lastIndexOf('V'); if (v >= 0) g = g.slice(0, v);
    const sp = g.indexOf(' '); if (sp >= 0) g = g.slice(0, sp);
    return g;
  }

  const AREA_NAMES = { J: ['Japão', 'Japan'], T: ['Ásia (NTSC)', 'Asia (NTSC)'], U: ['EUA', 'USA'], B: ['Brasil', 'Brazil'], K: ['Coreia', 'Korea'], A: ['Ásia (PAL)', 'Asia (PAL)'], E: ['Europa', 'Europe'], L: ['América Latina', 'Latin America'] };

  function parseIP(buf) {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (u8.length < 0x70) return { ok: false, error: T('Arquivo pequeno demais para conter o IP.BIN', 'File too small to contain an IP.BIN') };
    let base;
    if (latin1(u8, 0, 16) === IP_SIG) base = 0;
    else if (latin1(u8, 16, 16) === IP_SIG) base = 16;
    else return { ok: false, error: T('Não é imagem de Sega Saturn (assinatura "SEGA SEGASATURN" não encontrada no início)', 'Not a Sega Saturn image ("SEGA SEGASATURN" signature not found at the start)') };
    const ip = u8.subarray(base);
    const gameId = latin1(ip, 0x20, 16);
    const coverId = coverIdFrom16(gameId);
    const area = latin1(ip, 0x40, 10).trim();
    const res = {
      ok: true,
      raw2352: base === 16,
      maker: latin1(ip, 0x10, 16).trim(),
      productId: latin1(ip, 0x20, 10).trim(),
      version: latin1(ip, 0x2A, 6).trim(),
      gameId,                      // 16 chars, usado no saroocfg.txt e no SS_SAVE.BIN
      coverId,                     // id usado no cover.bin
      date: latin1(ip, 0x30, 8).trim(),
      device: latin1(ip, 0x38, 8).trim(),
      area,
      areaNames: area.split('').filter(c => AREA_NAMES[c]).map(c => AREA_NAMES[c][LANG === 'en' ? 1 : 0]),
      peripherals: latin1(ip, 0x50, 16).trim(),
      title: ip.length >= 0xD0 ? latin1(ip, 0x60, 112).replace(/\s+/g, ' ').trim() : '',
      hash: adler32(ip, 0x30, 64),
    };
    res.hashHex = hex8(res.hash);
    res.coverIdTooLong = coverId.length > 11;
    const dm = /^(\d{4})(\d{2})(\d{2})$/.exec(res.date);
    res.dateFmt = dm ? T(`${dm[3]}/${dm[2]}/${dm[1]}`, `${dm[1]}-${dm[2]}-${dm[3]}`) : res.date;
    const disc = /CD-(\d+)\/(\d+)/.exec(res.device);
    res.discNum = disc ? +disc[1] : null;
    res.discTotal = disc ? +disc[2] : null;
    return res;
  }

  // gameid_split()/gameid_match() do firmware, reproduzidos fielmente
  function gameidSplit(gid) {
    let id = gid, ver = null, len2 = 0;
    const sp = gid.indexOf(' ');
    if (sp >= 0) {
      id = gid.slice(0, sp);
      let rest = gid.slice(sp + 1).replace(/^ +/, '');
      const p = rest.indexOf(' ');
      if (p >= 0) rest = rest.slice(0, p);
      ver = rest; len2 = ver.length;
    }
    if (id.length + len2 === 16 && ver !== null) { id = id + ver; ver = null; }
    return [id, ver];
  }
  function gameidMatch(a, b) {
    const [i1, v1] = gameidSplit(a), [i2, v2] = gameidSplit(b);
    if (i1 !== i2) return false;
    if (v1 !== null) return v2 !== null && v1 === v2;
    return v2 === null;
  }

  // ---------------------------------------------------------------- CUE
  function cueTokens(line) {
    const out = [];
    let s = line;
    for (;;) {
      s = s.replace(/^[ \t]+/, '');
      if (!s) break;
      if (s[0] === '"') {
        const e = s.indexOf('"', 1);
        if (e < 0) { out.push(s.slice(1)); break; }
        out.push(s.slice(1, e)); s = s.slice(e + 1);
      } else {
        const e = s.indexOf(' ');
        if (e < 0) { out.push(s); break; }
        out.push(s.slice(0, e)); s = s.slice(e + 1);
      }
    }
    return out;
  }

  function parseCue(text) {
    const files = [], tracks = [], errors = [], warnings = [];
    const lines = text.split(/\r\n|\r|\n/);
    for (const line of lines) {
      const t = cueTokens(line);
      if (!t.length) continue;
      const kw = t[0];
      if (kw.toUpperCase() === 'FILE') {
        if (kw !== 'FILE') errors.push(T('Palavra "FILE" em minúsculas — o SAROO só aceita em maiúsculas', 'Keyword "FILE" in lowercase — SAROO only accepts it in uppercase'));
        if (t.length < 2) { errors.push(T('Linha FILE sem nome de arquivo', 'FILE line without a file name')); continue; }
        const type = t[2] || '';
        if (type !== 'BINARY') errors.push(T(`Arquivo "${t[1]}" declarado como "${type || '(vazio)'}"; o SAROO só aceita BINARY`, `File "${t[1]}" declared as "${type || '(empty)'}"; SAROO only accepts BINARY`));
        files.push({ name: t[1], type });
      } else if (kw.toUpperCase() === 'TRACK') {
        tracks.push({ num: +t[1], mode: (t[2] || '').toUpperCase(), file: files.length - 1 });
      }
    }
    if (!files.length) errors.push(T('O .cue não referencia nenhum arquivo (FILE)', 'The .cue references no file (FILE)'));
    if (!tracks.length) warnings.push(T('O .cue não tem nenhuma linha TRACK', 'The .cue has no TRACK line'));
    return { files, tracks, errors, warnings };
  }

  function makeCue(binName, raw2352) {
    return `FILE "${binName}" BINARY\r\n  TRACK 01 ${raw2352 ? 'MODE1/2352' : 'MODE1/2048'}\r\n    INDEX 01 00:00:00\r\n`;
  }

  // ---------------------------------------------------------------- cover.bin
  function parseCoverBin(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const entries = [];
    for (let i = 0; i < COVER_INDEX_MAX; i++) {
      const o = i * 32;
      if (o + 32 > u8.length || u8[o] === 0) break;
      const e = {
        index: i,
        serial: cstr(u8, o, 12),
        hash: dv.getUint32(o + 12, true),
        offset: dv.getUint32(o + 16, true),
        w: dv.getUint16(o + 20, true),
        h: dv.getUint16(o + 22, true),
      };
      e.hashHex = hex8(e.hash);
      e.valid = e.offset + 1024 + e.w * e.h <= u8.length && e.w > 0 && e.h > 0;
      e.sizeOk = COVER_SIZES.some(([w, h]) => w === e.w && h === e.h);
      entries.push(e);
    }
    return entries;
  }
  function coverImage(u8, e) {
    return {
      w: e.w, h: e.h,
      palette: u8.slice(e.offset, e.offset + 1024),
      pixels: u8.slice(e.offset + 1024, e.offset + 1024 + e.w * e.h),
    };
  }
  // Mesma ordem de busca do firmware: o primeiro serial+hash que bater vence.
  function findCover(entries, coverId, hash) {
    const lim = Math.min(entries.length, COVER_FW_LIMIT);
    for (let i = 0; i < lim; i++) {
      if (entries[i].serial === coverId && entries[i].hash === hash) return entries[i];
    }
    return null;
  }
  function findCoverAny(entries, coverId, hash) {
    return entries.find(e => e.serial === coverId && e.hash === hash) || null;
  }

  // list: [{serial, hash, w, h, palette(1024), pixels(w*h)}]
  function buildCoverBin(list) {
    if (list.length > COVER_INDEX_MAX) throw new Error(T('Capas demais (máx. ', 'Too many covers (max. ') + COVER_INDEX_MAX + ')');
    const index = new Uint8Array(COVER_INDEX_BYTES);
    const dv = new DataView(index.buffer);
    const blobs = [];
    const seen = new Map();
    let pos = COVER_INDEX_BYTES;
    list.forEach((c, i) => {
      if (c.serial.length > 11) throw new Error(T(`ID "${c.serial}" tem mais de 11 caracteres`, `ID "${c.serial}" is longer than 11 characters`));
      if (c.palette.length !== 1024 || c.pixels.length !== c.w * c.h) throw new Error(T(`Imagem inválida em ${c.serial}`, `Invalid image for ${c.serial}`));
      const key = adler32(c.palette) + ':' + adler32(c.pixels) + ':' + c.w + 'x' + c.h;
      let off = null;
      const cand = seen.get(key);
      if (cand) {
        for (const k of cand) if (bytesEq(k.c.palette, c.palette) && bytesEq(k.c.pixels, c.pixels)) { off = k.off; break; }
      }
      if (off === null) {
        off = pos;
        blobs.push(c.palette, c.pixels);
        pos += 1024 + c.pixels.length;
        if (!cand) seen.set(key, [{ c, off }]); else cand.push({ c, off });
      }
      const o = i * 32;
      for (let k = 0; k < c.serial.length; k++) index[o + k] = c.serial.charCodeAt(k) & 0xFF;
      dv.setUint32(o + 12, c.hash >>> 0, true);
      dv.setUint32(o + 16, off, true);
      dv.setUint16(o + 20, c.w, true);
      dv.setUint16(o + 22, c.h, true);
    });
    const out = new Uint8Array(pos);
    out.set(index, 0);
    let p = COVER_INDEX_BYTES;
    for (const b of blobs) { out.set(b, p); p += b.length; }
    return out;
  }
  function bytesEq(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // ---------------------------------------------------------------- BMP 8 bits
  function encodeBMP8(w, h, palette, pixels) {
    const stride = (w + 3) & ~3;
    const dataOff = 54 + 1024;
    const size = dataOff + stride * h;
    const out = new Uint8Array(size);
    const dv = new DataView(out.buffer);
    out[0] = 0x42; out[1] = 0x4D;
    dv.setUint32(2, size, true); dv.setUint32(10, dataOff, true);
    dv.setUint32(14, 40, true); dv.setInt32(18, w, true); dv.setInt32(22, h, true);
    dv.setUint16(26, 1, true); dv.setUint16(28, 8, true);
    dv.setUint32(34, stride * h, true);
    dv.setUint32(38, 2835, true); dv.setUint32(42, 2835, true);
    dv.setUint32(46, 256, true);
    out.set(palette.subarray(0, 1024), 54);
    for (let y = 0; y < h; y++) out.set(pixels.subarray((h - 1 - y) * w, (h - y) * w), dataOff + y * stride);
    return out;
  }
  // Lê BMP 8 bits sem compressão (para importar sem perda). Retorna null se não for.
  function decodeBMP8(u8) {
    if (u8.length < 54 || u8[0] !== 0x42 || u8[1] !== 0x4D) return null;
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const dataOff = dv.getUint32(10, true), hsz = dv.getUint32(14, true);
    const w = dv.getInt32(18, true); let h = dv.getInt32(22, true);
    const bpp = dv.getUint16(28, true), comp = dv.getUint32(30, true);
    let colors = dv.getUint32(46, true) || 256;
    if (bpp !== 8 || comp !== 0 || w <= 0 || h === 0) return null;
    const topDown = h < 0; h = Math.abs(h);
    const palette = new Uint8Array(1024);
    palette.set(u8.subarray(14 + hsz, 14 + hsz + Math.min(colors, 256) * 4));
    for (let i = 0; i < 256; i++) palette[i * 4 + 3] = 0;
    const stride = (w + 3) & ~3;
    const pixels = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const src = dataOff + (topDown ? y : h - 1 - y) * stride;
      pixels.set(u8.subarray(src, src + w), y * w);
    }
    return { w, h, palette, pixels };
  }
  // palette BGRA + índices -> RGBA (para desenhar no canvas)
  function indexedToRGBA(img) {
    const out = new Uint8ClampedArray(img.w * img.h * 4);
    const p = img.palette;
    for (let i = 0; i < img.pixels.length; i++) {
      const c = img.pixels[i] * 4;
      out[i * 4] = p[c + 2]; out[i * 4 + 1] = p[c + 1]; out[i * 4 + 2] = p[c]; out[i * 4 + 3] = 255;
    }
    return out;
  }

  // ---------------------------------------------------------------- quantização
  // Median-cut no espaço RGB555 (o Saturn usa 5 bits por canal na CRAM),
  // paleta ordenada por luminância (índice 0 = mais escuro, como nas capas oficiais).
  function quantize(rgba, w, h, opts = {}) {
    const dither = !!opts.dither;
    const n = w * h;
    // compõe alfa sobre preto e reduz a 5 bits
    const r5 = new Uint8Array(n), g5 = new Uint8Array(n), b5 = new Uint8Array(n);
    const hist = new Uint32Array(32768);
    for (let i = 0; i < n; i++) {
      const a = rgba[i * 4 + 3] / 255;
      const r = Math.round(rgba[i * 4] * a), g = Math.round(rgba[i * 4 + 1] * a), b = Math.round(rgba[i * 4 + 2] * a);
      r5[i] = r >> 3; g5[i] = g >> 3; b5[i] = b >> 3;
      hist[(r5[i] << 10) | (g5[i] << 5) | b5[i]]++;
    }
    const colors = [];
    for (let k = 0; k < 32768; k++) if (hist[k]) colors.push(k);
    let pal5;
    if (colors.length <= 256) {
      pal5 = colors.map(k => [k >> 10, (k >> 5) & 31, k & 31]);
    } else {
      let boxes = [makeBox(colors, hist)];
      while (boxes.length < 256) {
        let bi = -1, best = 0;
        for (let i = 0; i < boxes.length; i++) {
          const b = boxes[i];
          if (b.colors.length < 2) continue;
          const score = b.range * Math.sqrt(b.count);
          if (score > best) { best = score; bi = i; }
        }
        if (bi < 0) break;
        const [a, b] = splitBox(boxes[bi], hist);
        boxes.splice(bi, 1, a, b);
      }
      pal5 = boxes.map(b => boxAvg(b, hist));
    }
    pal5.sort((x, y) => lum(x) - lum(y));
    const palette = new Uint8Array(1024);
    pal5.forEach(([r, g, b], i) => {
      palette[i * 4] = (b << 3) | (b >> 2);
      palette[i * 4 + 1] = (g << 3) | (g >> 2);
      palette[i * 4 + 2] = (r << 3) | (r >> 2);
    });
    const cache = new Int16Array(32768).fill(-1);
    const nearest = (r, g, b) => {
      const k = (r << 10) | (g << 5) | b;
      if (cache[k] >= 0) return cache[k];
      let bi = 0, bd = Infinity;
      for (let i = 0; i < pal5.length; i++) {
        const p = pal5[i];
        const d = (p[0] - r) ** 2 * 3 + (p[1] - g) ** 2 * 4 + (p[2] - b) ** 2 * 2;
        if (d < bd) { bd = d; bi = i; }
      }
      cache[k] = bi;
      return bi;
    };
    const pixels = new Uint8Array(n);
    if (!dither) {
      for (let i = 0; i < n; i++) pixels[i] = nearest(r5[i], g5[i], b5[i]);
    } else {
      const er = new Float32Array(n), eg = new Float32Array(n), eb = new Float32Array(n);
      for (let i = 0; i < n; i++) { er[i] = r5[i]; eg[i] = g5[i]; eb[i] = b5[i]; }
      const cl = v => v < 0 ? 0 : v > 31 ? 31 : Math.round(v);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const idx = nearest(cl(er[i]), cl(eg[i]), cl(eb[i]));
        pixels[i] = idx;
        const p = pal5[idx];
        const dr = er[i] - p[0], dg = eg[i] - p[1], db = eb[i] - p[2];
        const spread = (j, f) => { er[j] += dr * f; eg[j] += dg * f; eb[j] += db * f; };
        if (x + 1 < w) spread(i + 1, 7 / 16);
        if (y + 1 < h) {
          if (x > 0) spread(i + w - 1, 3 / 16);
          spread(i + w, 5 / 16);
          if (x + 1 < w) spread(i + w + 1, 1 / 16);
        }
      }
    }
    return { w, h, palette, pixels };
  }
  function lum(c) { return c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114; }
  function makeBox(colors, hist) {
    let rmin = 31, rmax = 0, gmin = 31, gmax = 0, bmin = 31, bmax = 0, count = 0;
    for (const k of colors) {
      const r = k >> 10, g = (k >> 5) & 31, b = k & 31;
      if (r < rmin) rmin = r; if (r > rmax) rmax = r;
      if (g < gmin) gmin = g; if (g > gmax) gmax = g;
      if (b < bmin) bmin = b; if (b > bmax) bmax = b;
      count += hist[k];
    }
    const rr = (rmax - rmin) * 1.0, gr = (gmax - gmin) * 1.2, br = (bmax - bmin) * 0.8;
    const range = Math.max(rr, gr, br);
    const axis = range === gr ? 1 : range === rr ? 0 : 2;
    return { colors, count, range, axis };
  }
  function splitBox(box, hist) {
    const sh = box.axis === 0 ? 10 : box.axis === 1 ? 5 : 0;
    const cs = box.colors.slice().sort((a, b) => ((a >> sh) & 31) - ((b >> sh) & 31));
    const half = box.count / 2;
    let acc = 0, cut = 1;
    for (let i = 0; i < cs.length - 1; i++) {
      acc += hist[cs[i]];
      if (acc >= half) { cut = i + 1; break; }
      cut = i + 1;
    }
    return [makeBox(cs.slice(0, cut), hist), makeBox(cs.slice(cut), hist)];
  }
  function boxAvg(box, hist) {
    let r = 0, g = 0, b = 0, t = 0;
    for (const k of box.colors) {
      const c = hist[k];
      r += (k >> 10) * c; g += ((k >> 5) & 31) * c; b += (k & 31) * c; t += c;
    }
    return [Math.round(r / t), Math.round(g / t), Math.round(b / t)];
  }

  // ---------------------------------------------------------------- saroocfg.txt
  const CFG_KEYS = [
    // [nome, só no global?, tipo]
    ['lang_id', true, 'dec'], ['debug', true, 'hex'], ['log_mask', true, 'hex'],
    ['auto_update', true, 'dec'], ['category', true, 'str'], ['sector_delay', false, 'dec'],
    ['play_delay', false, 'dec'], ['pend_delay', false, 'dec'], ['exmem_', false, 'non'],
    ['M_', false, 'non'], ['multi_disc', false, 'str'], ['sort_mode', true, 'dec'],
  ];
  const GAME_KEYS = ['sector_delay', 'play_delay', 'pend_delay', 'exmem_', 'M_', 'multi_disc'];

  function cfgKeyOf(line) {
    for (const [k] of CFG_KEYS) if (line.startsWith(k)) return k;
    return null;
  }
  function cfgValue(line, key) {
    const def = CFG_KEYS.find(k => k[0] === key);
    if (!def) return null;
    if (def[2] === 'str') { const m = /"([^"]*)"/.exec(line.slice(key.length)); return m ? m[1] : null; }
    if (def[2] === 'non') return line.slice(key.length);
    const eq = line.indexOf('=', key.length);
    if (eq < 0) return null;
    const n = parseInt(line.slice(eq + 1).trim(), def[2] === 'hex' ? 16 : 10);
    return isNaN(n) ? 0 : n;
  }
  function isHeader(line) { return line[0] === '['; }

  class SarooCfg {
    constructor(text) {
      text = (text || '').replace(/^﻿/, '');
      this.eol = /\r\n/.test(text) ? '\r\n' : '\n';
      this.lines = text.length ? text.split(/\r\n|\r|\n/) : [];
      this.finalEol = !text.length || /[\r\n]$/.test(text);
      if (this.lines.length && this.lines[this.lines.length - 1] === '') this.lines.pop();
    }
    toString() { return this.lines.join(this.eol) + (this.finalEol ? this.eol : ''); }
    sections() {
      const secs = [];
      let cur = null;
      this.lines.forEach((l, i) => {
        if (isHeader(l)) {
          if (cur) cur.end = i;
          const close = l.lastIndexOf(']');
          cur = { name: close > 0 ? l.slice(1, close) : l.slice(1), line: i, end: this.lines.length, broken: close < 0 };
          secs.push(cur);
        }
      });
      return secs;
    }
    globalSection() {
      const s = this.sections();
      return s.length && s[0].name === 'global' ? s[0] : null;
    }
    settings(sec) {
      const out = [];
      for (let i = sec.line + 1; i < sec.end; i++) {
        const l = this.lines[i];
        const key = cfgKeyOf(l);
        if (key) out.push({ i, key, line: l, value: cfgValue(l, key) });
      }
      return out;
    }
    getGlobal(key) {
      const g = this.globalSection();
      if (!g) return undefined;
      const s = this.settings(g).filter(x => x.key === key);
      return s.length ? s[s.length - 1].value : undefined;
    }
    categories() {
      const g = this.globalSection();
      if (!g) return [];
      return this.settings(g).filter(x => x.key === 'category' && x.value !== null).map(x => x.value);
    }
    _ensureGlobal() {
      let g = this.globalSection();
      if (!g) {
        this.lines.splice(0, 0, '[global]', '');
        g = this.globalSection();
      }
      return g;
    }
    _globalInsertPos(g) {
      let p = g.end;
      while (p - 1 > g.line && (this.lines[p - 1].trim() === '' || this.lines[p - 1].startsWith('#'))) p--;
      return p;
    }
    setGlobal(key, value) {
      const g = this._ensureGlobal();
      const def = CFG_KEYS.find(k => k[0] === key);
      const txt = def && def[2] === 'str' ? `${key} = "${value}"` : `${key} = ${value}`;
      const s = this.settings(g).filter(x => x.key === key);
      if (value === null || value === undefined) {
        s.reverse().forEach(x => this.lines.splice(x.i, 1));
        return;
      }
      if (s.length) {
        this.lines[s[0].i] = txt;
        s.slice(1).reverse().forEach(x => this.lines.splice(x.i, 1));
      } else {
        this.lines.splice(this._globalInsertPos(g), 0, txt);
      }
    }
    setCategories(list) {
      let g = this._ensureGlobal();
      this.settings(g).filter(x => x.key === 'category').reverse().forEach(x => this.lines.splice(x.i, 1));
      g = this.globalSection();
      const pos = this._globalInsertPos(g);
      this.lines.splice(pos, 0, ...list.map(c => `category = "${c}"`));
    }
    // primeira seção de jogo que casa (o firmware usa só a primeira)
    gameSection(gameId) {
      const s = this.sections();
      for (let i = 1; i < s.length; i++) if (!s[i].broken && gameidMatch(s[i].name, gameId)) return s[i];
      return null;
    }
    gameSections(gameId) {
      return this.sections().slice(1).filter(s => !s.broken && gameidMatch(s.name, gameId));
    }
    gameSettings(gameId) {
      const sec = this.gameSection(gameId);
      return sec ? this.settings(sec).map(x => x.line.trim()) : null;
    }
    // settingsLines: ['sector_delay = 2000', ...]. Comentários existentes ficam.
    setGameSettings(gameId, settingsLines, comment) {
      const sec = this.gameSection(gameId);
      if (sec) {
        const old = this.settings(sec);
        old.reverse().forEach(x => this.lines.splice(x.i, 1));
        if (!settingsLines.length) { this._removeSection(this.gameSection(gameId)); return; }
        this.lines.splice(sec.line + 1, 0, ...settingsLines);
        return;
      }
      if (!settingsLines.length) return;
      this._ensureGlobal();
      while (this.lines.length && this.lines[this.lines.length - 1].trim() === '') this.lines.pop();
      this.lines.push('', '');
      if (comment) this.lines.push('# ' + comment.replace(/[\r\n]+/g, ' '));
      this.lines.push(`[${gameId}]`, ...settingsLines);
    }
    _removeSection(sec) {
      if (!sec) return;
      let start = sec.line;
      while (start - 1 >= 0 && this.lines[start - 1].startsWith('#')) start--;
      let end = sec.line + 1;
      while (end < sec.end && (this.lines[end].trim() === '' || cfgKeyOf(this.lines[end]))) end++;
      this.lines.splice(start, end - start);
    }
    validate() {
      const issues = [];
      const secs = this.sections();
      const add = (level, msg, line) => issues.push({ level, msg, line: line === undefined ? null : line + 1 });
      if (!secs.length) { add('grave', T('O arquivo não tem nenhuma seção. O firmware exige [global] como primeira seção.', 'The file has no sections. The firmware requires [global] as the first section.')); return issues; }
      if (secs[0].name !== 'global') add('grave', T(`A primeira seção é [${secs[0].name}], mas o firmware exige que seja [global]. Do jeito que está, o arquivo inteiro é ignorado.`, `The first section is [${secs[0].name}], but the firmware requires [global]. As it is, the whole file is ignored.`), secs[0].line);
      secs.forEach(s => { if (s.broken) add('grave', T(`Cabeçalho de seção sem "]": o firmware para de ler o arquivo nesse ponto.`, `Section header without "]": the firmware stops reading the file here.`), s.line); });
      const seen = [];
      secs.slice(1).forEach(s => {
        if (s.broken) return;
        if (s.name === 'global') { add('atencao', T('Há uma segunda seção [global]; ela é tratada como jogo e não vale.', 'There is a second [global] section; it is treated as a game and ignored.'), s.line); return; }
        const dup = seen.find(o => gameidMatch(o.name, s.name));
        if (dup) add('atencao', T(`A seção [${s.name}] repete [${dup.name}] (linha ${dup.line + 1}). Só a primeira vale.`, `Section [${s.name}] repeats [${dup.name}] (line ${dup.line + 1}). Only the first one counts.`), s.line);
        else seen.push(s);
      });
      this.lines.forEach((l, i) => {
        if (!l.trim() || l.startsWith('#') || isHeader(l)) return;
        if (/^[ \t]+/.test(l) && cfgKeyOf(l.trim())) { add('atencao', T(`Linha com espaço no começo é ignorada pelo firmware: "${l.trim()}"`, `Line starting with a space is ignored by the firmware: "${l.trim()}"`), i); return; }
        if (!cfgKeyOf(l)) add('info', T(`Linha não reconhecida (o firmware ignora): "${l.trim()}"`, `Unrecognized line (ignored by the firmware): "${l.trim()}"`), i);
      });
      if (secs[0].name === 'global') {
        const g = secs[0];
        this.settings(g).forEach(x => {
          if (x.key === 'lang_id' && (x.value < 0 || x.value > 13)) add('atencao', T(`lang_id = ${x.value} não existe (use 0 a 13).`, `lang_id = ${x.value} does not exist (use 0 to 13).`), x.i);
          if (x.key === 'sort_mode' && ![0, 1, 2].includes(x.value)) add('atencao', T(`sort_mode = ${x.value} não é 0, 1 ou 2.`, `sort_mode = ${x.value} is not 0, 1 or 2.`), x.i);
          if (x.key === 'exmem_' && !/^[14]M/.test(x.value)) add('atencao', T(`exmem_ só aceita 1M ou 4M.`, `exmem_ only accepts 1M or 4M.`), x.i);
        });
        const cats = this.categories();
        if (cats.length > 12) add('atencao', T(`Há ${cats.length} categorias; o firmware só usa as 12 primeiras.`, `There are ${cats.length} categories; the firmware only uses the first 12.`));
        cats.forEach(c => { if (c.length > 31) add('atencao', T(`Categoria "${c}" tem mais de 31 caracteres e será cortada.`, `Category "${c}" is longer than 31 characters and will be cut.`)); });
      }
      secs.slice(1).forEach(s => this.settings(s).forEach(x => {
        if (CFG_KEYS.find(k => k[0] === x.key)[1]) add('atencao', T(`"${x.key}" só funciona dentro do [global]; na seção [${s.name}] é ignorado.`, `"${x.key}" only works inside [global]; in section [${s.name}] it is ignored.`), x.i);
      }));
      return issues;
    }
  }

  // ---------------------------------------------------------------- SS_SAVE.BIN
  function parseSaveIndex(u8) {
    const out = [];
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    for (let i = 1; i < 4096; i++) {
      if ((i + 1) * 16 > u8.length || dv.getUint32(i * 16, true) === 0) break;
      const gameId = latin1(u8, i * 16, 16).replace(/\0.*$/, '');
      const off = i * 0x10000;
      let used = false;
      if (off < u8.length) {
        const end = Math.min(u8.length, off + 0x10000);
        for (let k = off; k < end; k++) if (u8[k]) { used = true; break; }
      }
      out.push({ slot: i, gameId, key8: gameId.slice(0, 8), used, present: off < u8.length });
    }
    return out;
  }

  // ---------------------------------------------------------------- ZIP (store)
  function makeZip(files) { // [{name, data:Uint8Array, date:Date}]
    const enc = new TextEncoder();
    const chunks = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const crc = crc32(f.data);
      const d = f.date || new Date();
      const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
      const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
      const lh = new Uint8Array(30 + name.length); const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true);
      lv.setUint16(10, dosTime, true); lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true); lv.setUint32(18, f.data.length, true); lv.setUint32(22, f.data.length, true);
      lv.setUint16(26, name.length, true); lh.set(name, 30);
      const ch = new Uint8Array(46 + name.length); const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
      cv.setUint16(12, dosTime, true); cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true); cv.setUint32(20, f.data.length, true); cv.setUint32(24, f.data.length, true);
      cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true); ch.set(name, 46);
      chunks.push(lh, f.data); central.push(ch);
      offset += lh.length + f.data.length;
    }
    const cdSize = central.reduce((a, c) => a + c.length, 0);
    const end = new Uint8Array(22); const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
    return new Blob([...chunks, ...central, end], { type: 'application/zip' });
  }

  // ---------------------------------------------------------------- capas (libretro)
  function normTitle(s) {
    return s.toLowerCase()
      .replace(/\.(cue|iso|bin)$/i, '')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\((disc|cd|disco)\s*\d+[^)]*\)/gi, ' ')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/[_&]/g, ' ')
      .replace(/['’`.,!?:;~"]/g, '')
      .replace(/\s*-\s*/g, ' ')
      .replace(/^the\s+/, '')
      .replace(/,\s*the\b/, '')
      .replace(/\s+/g, ' ').trim();
  }
  function trigrams(s) {
    const t = new Set(); const x = `  ${s} `;
    for (let i = 0; i < x.length - 2; i++) t.add(x.slice(i, i + 3));
    return t;
  }
  function similarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const ta = trigrams(a), tb = trigrams(b);
    let inter = 0; for (const g of ta) if (tb.has(g)) inter++;
    return (2 * inter) / (ta.size + tb.size);
  }
  // names: lista de nomes no padrão No-Intro/Redump (sem .png)
  function rankBoxarts(names, query, opts = {}) {
    const q = normTitle(query);
    const qt = opts.title ? normTitle(opts.title) : '';
    const regionPref = opts.regions || [];
    const discM = /\((?:disc|disco|cd)\s*(\d+)/i.exec(query);
    const disc = discM ? +discM[1] : (opts.disc || null);
    const scored = [];
    for (const n of names) {
      const nn = normTitle(n);
      let s = Math.max(similarity(q, nn), qt ? similarity(qt, nn) * 0.92 : 0);
      if (s < 0.35) continue;
      if (n.toLowerCase() === query.toLowerCase()) s += 1;
      const reg = /\(([^)]*)\)/.exec(n);
      if (reg && regionPref.some(r => reg[1].includes(r))) s += 0.08;
      const nd = /\(Disc (\d+)/.exec(n);
      if (disc && nd) s += +nd[1] === disc ? 0.05 : -0.05;
      scored.push({ name: n, score: s });
    }
    (opts.serialHits || []).forEach((n, i) => {
      const ex = scored.find(x => x.name === n);
      if (ex) ex.score = 3 - i * 0.01; else scored.push({ name: n, score: 3 - i * 0.01, bySerial: true });
      (ex || scored[scored.length - 1]).bySerial = true;
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, opts.limit || 8);
  }
  function regionHints(area) {
    const map = { J: 'Japan', U: 'USA', E: 'Europe', B: 'Brazil', K: 'Korea', T: 'Asia', A: 'Asia' };
    return String(area || '').split('').map(c => map[c]).filter(Boolean);
  }


  // ---------------------------------------------------------------- capas por ID do disco (libretro-database)
  function serialKey(s) {
    return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(MK|GM)(?=\d)/, '');
  }
  // map: {serialNormalizado: [nomes]} ; devolve nomes da libretro para o ID, filtrando pelo disco
  function boxartsBySerial(map, productId, disc) {
    if (!map || !productId) return [];
    const k = serialKey(productId);
    if (!k) return [];
    let out = (map[k] || []).slice();
    for (const kk in map) if (kk !== k && kk.startsWith(k) && /^\d$/.test(kk.slice(k.length))) out.push(...map[kk]);
    out = [...new Set(out)];
    if (disc) {
      const same = out.filter(n => new RegExp('\\(Disc ' + disc + '\\)').test(n));
      if (same.length) out = same;
      else if (disc > 1) out = out.filter(n => !/\(Disc \d+\)/.test(n)).concat(out);
    }
    return [...new Set(out)];
  }

  const api = {
    setLang, IP_SIG, COVER_INDEX_MAX, COVER_FW_LIMIT, COVER_SIZES, LANGS, GAME_KEYS, CFG_KEYS,
    latin1, cstr, hex8, adler32, crc32,
    parseIP, coverIdFrom16, gameidSplit, gameidMatch,
    cueTokens, parseCue, makeCue,
    parseCoverBin, coverImage, findCover, findCoverAny, buildCoverBin,
    encodeBMP8, decodeBMP8, indexedToRGBA, quantize,
    SarooCfg, cfgKeyOf, cfgValue,
    parseSaveIndex, makeZip,
    normTitle, similarity, rankBoxarts, regionHints, serialKey, boxartsBySerial,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SarooCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
