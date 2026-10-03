/* DipTrace ASCII Element Library (.asc) — ядро: разбор, модель, сериализация, CSV, XLSX.
   Не зависит от DOM (кроме DOMParser для чтения XLSX, если он есть), тестируется в Node. */
'use strict';
const DT = (() => {
  const EOL = '\r\n';

  /* ---------- Кодировки ---------- */
  let _cp1251dec = null, _cp1251enc = null;
  function cp1251Tables() {
    if (!_cp1251enc) {
      _cp1251dec = new TextDecoder('windows-1251');
      const bytes = new Uint8Array(256); for (let i = 0; i < 256; i++) bytes[i] = i;
      const s = _cp1251dec.decode(bytes);
      _cp1251enc = new Map();
      for (let i = 0; i < 256; i++) { const ch = s[i]; if (ch !== '\ufffd' && !_cp1251enc.has(ch)) _cp1251enc.set(ch, i); }
    }
    return _cp1251enc;
  }
  function detectEncoding(u8) {
    let hi = false;
    for (let i = 0; i < Math.min(u8.length, 4000000); i++) if (u8[i] > 127) { hi = true; break; }
    if (!hi) return 'windows-1251';
    try { new TextDecoder('utf-8', { fatal: true }).decode(u8); return 'utf-8'; } catch (e) { return 'windows-1251'; }
  }
  function decode(u8, enc) {
    if (!enc || enc === 'auto') enc = detectEncoding(u8);
    let s = new TextDecoder(enc).decode(u8);
    if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
    return { text: s, encoding: enc };
  }
  function canEncode(ch, enc) { return enc === 'utf-8' || ch.charCodeAt(0) < 128 || cp1251Tables().has(ch); }
  function encode(str, enc) {
    if (enc === 'utf-8') return { bytes: new TextEncoder().encode(str), bad: [] };
    const map = cp1251Tables(), out = new Uint8Array(str.length), bad = new Map();
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c < 128) { out[i] = c; continue; }
      const b = map.get(str[i]);
      if (b === undefined) { out[i] = 63; bad.set(str[i], (bad.get(str[i]) || 0) + 1); } else out[i] = b;
    }
    return { bytes: out, bad: [...bad.entries()] };
  }

  /* ---------- Токены и строки ---------- */
  function classify(s) { // s начинается с '('
    let i = 1; const n = s.length;
    while (i < n) { const c = s.charCodeAt(i); if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95) i++; else break; }
    const key = s.slice(1, i), argStart = i;
    while (i < n) {
      const ch = s[i];
      if (ch === '"') { const j = s.indexOf('"', i + 1); if (j < 0) { i = n; break; } i = j + 1; }
      else if (ch === ')') { if (i === n - 1) return { key, args: s.slice(argStart, i), leaf: true }; i++; }
      else i++;
    }
    return { key, args: s.slice(argStart), leaf: false };
  }
  function tokens(a) { // -> [{v, q}]
    const out = []; let i = 0; const n = a.length;
    while (i < n) {
      const ch = a[i];
      if (ch === ' ' || ch === '\t') { i++; continue; }
      if (ch === '"') { const j = a.indexOf('"', i + 1); const e = j < 0 ? n : j; out.push({ v: a.slice(i + 1, e), q: true }); i = e + 1; }
      else { let j = i; while (j < n && a[j] !== ' ' && a[j] !== '\t') j++; out.push({ v: a.slice(i, j), q: false }); i = j; }
    }
    return out;
  }
  function untok(t) { return t.map(x => ' ' + (x.q ? '"' + x.v + '"' : x.v)).join(''); }
  function clean(v) { // строка, допустимая в формате DipTrace
    return String(v == null ? '' : v).replace(/\r\n|\r|\n|\t/g, ' ').replace(/"/g, '\u201D');
  }
  const q = v => '"' + clean(v) + '"';

  /* ---------- Разбор дерева ----------
     Узел: {k, a, i, c}  c=null — лист, c=[] — блок; raw — блок, сохранённый как текст (геометрия). */
  const KEEP = {
    Part: new Set(['UserFields', 'Suppliers', 'CategoryTypes']),
    Pattern: new Set(['UserFields', 'Model3D', 'CategoryTypes', 'PossibleNames'])
  };
  function parse(text) {
    const lines = text.split(/\r?\n/);
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    const root = { k: null, a: '', i: '', c: [] }; const st = [root];
    for (let li = 0; li < lines.length; li++) {
      const l = lines[li]; if (l === '') continue;
      let p = 0; while (l.charCodeAt(p) === 32) p++;
      const s = l.slice(p), ind = l.slice(0, p);
      if (s === ')') { st.pop(); if (!st.length) throw new Error('Лишняя закрывающая скобка, строка ' + (li + 1)); continue; }
      if (s[0] !== '(') throw new Error('Неожиданная строка ' + (li + 1) + ': ' + l.slice(0, 80));
      const cl = classify(s), parent = st[st.length - 1];
      if (!cl.leaf && KEEP[parent.k] && !KEEP[parent.k].has(cl.key) && st.length >= 4) {
        // блок геометрии — хранится как есть
        const start = li; let depth = 1;
        while (depth > 0) {
          li++; if (li >= lines.length) throw new Error('Незакрытый блок ' + cl.key);
          const t = lines[li].trimStart();
          if (t === ')') depth--; else if (t[0] === '(' && !classify(t).leaf) depth++;
        }
        parent.c.push({ k: cl.key, a: cl.args, i: ind, c: null, raw: lines.slice(start, li + 1).join(EOL) });
        continue;
      }
      const node = { k: cl.key, a: cl.args, i: ind, c: cl.leaf ? null : [] };
      parent.c.push(node);
      if (!cl.leaf) st.push(node);
    }
    if (st.length !== 1) throw new Error('Файл обрезан: не закрыто блоков — ' + (st.length - 1));
    return root;
  }
  function serialize(root) {
    const out = [];
    const w = n => {
      if (n.raw != null) { out.push(n.raw); return; }
      if (n.c === null) { out.push(n.i + '(' + n.k + n.a + ')'); return; }
      out.push(n.i + '(' + n.k + n.a);
      for (const c of n.c) w(c);
      out.push(n.i + ')');
    };
    for (const c of root.c) w(c);
    return out.join(EOL) + EOL;
  }
  function cloneNode(n) { return n.c === null ? { ...n } : { k: n.k, a: n.a, i: n.i, c: n.c.map(cloneNode) }; }
  const child = (n, k) => n && n.c ? n.c.find(x => x.k === k) : undefined;
  const leafTok = (n, k) => { const x = child(n, k); return x && x.c === null && x.raw == null ? tokens(x.a) : null; };
  const leafStr = (n, k) => { const t = leafTok(n, k); return t && t.length ? t[0].v : ''; };
  function childIndent(block) { return block.c.length ? block.c[0].i : block.i + '  '; }
  function setLeaf(n, k, argStr) { const x = child(n, k); if (x && x.c === null) { x.a = argStr; return true; } return false; }

  /* ---------- Описание полей ---------- */
  // src: P — первая секция (Part 1), S — Suppliers, T — Pattern, M — Model3D
  const FIELDS = [
    { key: 'Name', label: 'Имя компонента', g: 'svc' },
    { key: 'RefDes', label: 'Позиционное обозначение', g: 'svc' },
    { key: 'Value', label: 'Значение (Value)', g: 'svc', src: 'P', leaf: 'Value' },
    { key: 'Manufacturer', label: 'Производитель', g: 'svc', src: 'P', leaf: 'Manufacturer' },
    { key: 'Datasheet', label: 'Datasheet', g: 'svc', src: 'P', leaf: 'Datasheet' },
    { key: 'Subfolder', label: 'Подпапка библиотеки', g: 'svc' },
    { key: 'LockProperties', label: 'Блокировка свойств (Y/N)', g: 'svc', src: 'P', leaf: 'LockProperties', yn: true },
    { key: 'Verification', label: 'Верификация — 7 флагов Y/N', g: 'svc' },
    { key: 'Category', label: 'Категория компонента (только чтение; копируется из донора)', g: 'svc', ro: true },
    { key: 'Parts', label: 'Секции (только чтение)', g: 'svc', ro: true },
    { key: 'SupPartNumber', label: 'Поставщик: Part Number', g: 'sup', src: 'S', leaf: 'PartNumber' },
    { key: 'SupManufacturer', label: 'Поставщик: производитель', g: 'sup', src: 'S', leaf: 'Manufacturer' },
    { key: 'SupPattern', label: 'Поставщик: корпус', g: 'sup', src: 'S', leaf: 'Pattern' },
    { key: 'Supplier', label: 'Поставщик', g: 'sup', src: 'S', leaf: 'Supplier' },
    { key: 'SupCurrency', label: 'Поставщик: валюта', g: 'sup', src: 'S', leaf: 'Currency' },
    { key: 'Pattern', label: 'Имя корпуса (Pattern)', g: 'pat' },
    { key: 'PatManufacturer', label: 'Корпус: производитель', g: 'pat', src: 'T', leaf: 'Manufacturer' },
    { key: 'PatDescription', label: 'Корпус: описание (Name_Description)', g: 'pat', src: 'T', leaf: 'Name_Description' },
    { key: 'PatUnique', label: 'Корпус: уникальное имя (Name_Unique)', g: 'pat', src: 'T', leaf: 'Name_Unique' },
    { key: 'PatPossibleNames', label: 'Корпус: альтернативные имена (через " | ")', g: 'pat' },
    { key: 'PatCategory', label: 'Категория корпуса (только чтение)', g: 'pat', ro: true },
    { key: 'Model3DFile', label: '3D-модель: путь', g: 'pat', src: 'M', leaf: 'Model3DFile' },
    { key: 'Model3DVar', label: '3D-модель: путь с переменной (%maindir%…)', g: 'pat', src: 'M', leaf: 'Model3DFile_Variable' }
  ];
  const FMAP = Object.fromEntries(FIELDS.map(f => [f.key, f]));
  const PNS = ' | ';

  function catText(n) {
    if (!n) return '';
    const name = leafStr(n, 'CategoryName'); const ct = child(n, 'CategoryTypes');
    const types = ct && ct.c ? ct.c.map(x => { const t = tokens(x.a); return t[1] && t[1].v ? t[0].v + ' / ' + t[1].v : (t[0] ? t[0].v : ''); }) : [];
    return name ? name + (types.length ? ': ' + [...new Set(types)].join('; ') : '') : '';
  }
  function readUF(block) {
    if (!block || !block.c) return [];
    return block.c.filter(x => x.k === 'UserField').map(x => { const t = tokens(x.a); return { n: t[0] ? t[0].v : '', v: t[1] ? t[1].v : '', t: t[2] ? +t[2].v || 0 : 0 }; });
  }
  function writeUF(block, list) {
    const ind = childIndent(block);
    block.c = list.map(f => ({ k: 'UserField', a: ' ' + q(f.n) + ' ' + q(f.v) + ' ' + (f.t | 0), i: ind, c: null }));
  }

  /* ---------- Библиотека ---------- */
  function extract(comp, lib) {
    const P = comp.part1, T = comp.pattern, S = child(P, 'Suppliers'), M = child(T, 'Model3D');
    const h = tokens(P.a), d = {};
    d.Name = h[0] ? h[0].v : ''; d.RefDes = h[1] ? h[1].v : '';
    for (const f of FIELDS) if (f.src) {
      const n = f.src === 'P' ? P : f.src === 'S' ? S : f.src === 'T' ? T : M;
      d[f.key] = n ? leafStr(n, f.leaf) : '';
    }
    const si = leafTok(P, 'SubfolderIndex'); const idx = si && si[0] ? +si[0].v : -1;
    d.Subfolder = idx >= 0 && lib.subfolders[idx] != null ? lib.subfolders[idx] : '';
    comp.sfDangling = idx >= 0 && lib.subfolders[idx] == null ? idx : null;
    const vt = leafTok(P, 'Verification'); d.Verification = vt ? vt.map(x => x.v).join('') : '';
    d.Category = catText(P); d.PatCategory = catText(T);
    d.Parts = comp.parts.length > 1 ? comp.parts.length + ': ' + comp.parts.map(p => leafStr(p, 'PartName')).join(', ') : '1';
    d.Pattern = T ? (tokens(T.a)[0] || { v: '' }).v : '';
    const pn = child(T, 'PossibleNames'); d.PatPossibleNames = pn && pn.c ? pn.c.map(x => (tokens(x.a)[0] || { v: '' }).v).join(PNS) : '';
    comp.d = d; comp.uf = readUF(child(P, 'UserFields')); comp.puf = readUF(child(T, 'UserFields'));
    comp.cat = null; // донор категории (id), если назначен
  }
  function snapshot(c) { return { d: { ...c.d }, uf: c.uf.map(x => ({ ...x })), puf: c.puf.map(x => ({ ...x })), status: c.status, cat: c.cat }; }
  function restore(c, s) { c.d = { ...s.d }; c.uf = s.uf.map(x => ({ ...x })); c.puf = s.puf.map(x => ({ ...x })); c.status = s.status; c.cat = s.cat; }

  function load(text, info = {}) {
    const root = parse(text);
    const src = root.c.find(x => x.k === 'Source');
    const L = root.c.find(x => x.k === 'Library');
    if (!src || !L) throw new Error('Это не библиотека компонентов DipTrace (нет Source/Library)');
    const st = tokens(src.a);
    if (!st[0] || st[0].v !== 'DipTrace-ElementLibrary') throw new Error('Тип файла: ' + (st[0] ? st[0].v : '?') + '. Ожидается DipTrace-ElementLibrary (библиотека компонентов .asc)');
    const lib = { root, L, info, version: st[1] ? st[1].v : '', comps: [], history: [], redo: [] };
    lib.name = leafStr(L, 'Name'); lib.hint = leafStr(L, 'Hint');
    const sf = child(L, 'Subfolders'); lib.subfolders = sf && sf.c ? sf.c.map(x => (tokens(x.a)[0] || { v: '' }).v) : [];
    lib.orig = { name: lib.name, hint: lib.hint, subfolders: [...lib.subfolders] };
    const CS = child(L, 'Components');
    if (!CS) throw new Error('Нет блока Components');
    lib.CS = CS;
    CS.c.forEach((node, i) => {
      if (node.k !== 'Component') return;
      const parts = node.c.filter(x => x.k === 'Part');
      if (!parts.length) return;
      const comp = { id: i + 1, node, parts, part1: parts[0], pattern: node.c.find(x => x.k === 'Pattern') || null, status: 'orig' };
      extract(comp, lib);
      comp.o = snapshot(comp);
      lib.comps.push(comp);
    });
    lib.nextId = lib.comps.length ? Math.max(...lib.comps.map(c => c.id)) + 1 : 1;
    return lib;
  }

  /* ---------- Поля: чтение/запись для таблицы ----------
     key: имя поля FIELDS | 'UF:имя' | 'PUF:имя' */
  function ufList(c, key) { return key.startsWith('UF:') ? c.uf : c.puf; }
  const ufName = key => key.slice(key.indexOf(':') + 1);
  function isUF(key) { return key.startsWith('UF:') || key.startsWith('PUF:'); }
  function getVal(c, key) {
    if (isUF(key)) { const f = ufList(c, key).find(x => x.n === ufName(key)); return f ? f.v : undefined; }
    if (key === 'Category' && c.cat != null) return '← из #' + c.cat;
    return c.d[key];
  }
  function getType(c, key) { const f = ufList(c, key).find(x => x.n === ufName(key)); return f ? f.t : undefined; }
  function isRO(key, c) {
    if (isUF(key)) return key.startsWith('PUF:') && c && !c.pattern;
    const f = FMAP[key]; if (!f) return true;
    if (f.ro) return true;
    if (c && !c.pattern && (f.g === 'pat')) return true;
    return false;
  }
  function normVal(key, v) {
    v = clean(v);
    const f = FMAP[key];
    if (f && f.yn) { v = v.trim().toUpperCase(); v = /^(Y|1|ДА|TRUE|Д|YES)$/.test(v) ? 'Y' : 'N'; }
    if (key === 'Verification') { v = v.toUpperCase().replace(/[^YN]/g, ''); v = (v + 'NNNNNNN').slice(0, 7); }
    return v;
  }
  // defType — тип для вновь создаваемого пользовательского поля
  function setVal(c, key, v, opt = {}) {
    if (isRO(key, c)) return false;
    if (isUF(key)) {
      const list = ufList(c, key), n = ufName(key);
      const f = list.find(x => x.n === n);
      if (v === null || v === '#DEL') { if (!f) return false; list.splice(list.indexOf(f), 1); return true; }
      v = clean(v);
      if (!f) { if (opt.noCreate) return false; list.push({ n, v, t: opt.type != null ? opt.type : 0 }); return true; }
      if (f.v === v && (opt.type == null || f.t === opt.type)) return false;
      f.v = v; if (opt.type != null) f.t = opt.type; return true;
    }
    v = normVal(key, v);
    if (c.d[key] === v) return false;
    c.d[key] = v; return true;
  }
  function setType(c, key, t) { const f = ufList(c, key).find(x => x.n === ufName(key)); if (!f || f.t === t) return false; f.t = t; return true; }
  function isChanged(c, key) {
    if (c.status === 'new') return true;
    if (isUF(key)) {
      const a = ufList(c, key).find(x => x.n === ufName(key)), b = (key.startsWith('UF:') ? c.o.uf : c.o.puf).find(x => x.n === ufName(key));
      if (!a && !b) return false; if (!a || !b) return true; return a.v !== b.v || a.t !== b.t;
    }
    if (key === 'Category') return c.cat != null;
    return c.d[key] !== c.o.d[key];
  }
  function compChanged(c) {
    if (c.status !== 'orig') return true;
    if (c.cat != null) return true;
    for (const k in c.d) if (c.d[k] !== c.o.d[k]) return true;
    return JSON.stringify(c.uf) !== JSON.stringify(c.o.uf) || JSON.stringify(c.puf) !== JSON.stringify(c.o.puf);
  }
  function diffComp(c) { // список изменений для журнала
    const out = [];
    if (c.status === 'new') out.push({ f: '(компонент)', a: '', b: 'создан из #' + c.src });
    if (c.status === 'del') { out.push({ f: '(компонент)', a: '', b: 'удалён' }); return out; }
    for (const f of FIELDS) if (!f.ro && c.d[f.key] !== c.o.d[f.key]) out.push({ f: f.key, a: c.o.d[f.key], b: c.d[f.key] });
    if (c.cat != null) out.push({ f: 'Category', a: c.o.d.Category, b: 'из #' + c.cat });
    for (const [pre, cur, old] of [['UF:', c.uf, c.o.uf], ['PUF:', c.puf, c.o.puf]]) {
      const names = [...new Set([...old.map(x => x.n), ...cur.map(x => x.n)])];
      for (const n of names) {
        const a = old.find(x => x.n === n), b = cur.find(x => x.n === n);
        if (!a) out.push({ f: pre + n, a: '(нет)', b: b.v + (b.t ? ' [ссылка]' : '') });
        else if (!b) out.push({ f: pre + n, a: a.v, b: '(удалено)' });
        else if (a.v !== b.v || a.t !== b.t) out.push({ f: pre + n, a: a.v + (a.t ? ' [ссылка]' : ''), b: b.v + (b.t ? ' [ссылка]' : '') });
      }
      const oo = old.map(x => x.n).filter(n => cur.some(y => y.n === n)).join('\u0001'), co = cur.map(x => x.n).filter(n => old.some(y => y.n === n)).join('\u0001');
      if (oo !== co) out.push({ f: pre + '(порядок)', a: '', b: 'изменён' });
    }
    return out;
  }

  /* ---------- Подстановки {Name} {UF:p/n} ... ---------- */
  function expand(tpl, c) {
    return String(tpl).replace(/\{([^{}]+)\}/g, (m, k) => {
      if (k === '#' || k === 'ID') return String(c.id);
      const v = getVal(c, k); return v === undefined ? '' : v;
    });
  }

  /* ---------- История (отмена/повтор) ---------- */
  function begin(lib, label) { return { label, items: new Map(), created: [], libBefore: libState(lib) }; }
  function touch(tx, c) { if (!tx.items.has(c)) tx.items.set(c, snapshot(c)); }
  function libState(lib) { return { name: lib.name, hint: lib.hint, subfolders: [...lib.subfolders] }; }
  function commit(lib, tx) {
    // отбросить пустые транзакции
    let changed = tx.created.length > 0 || JSON.stringify(libState(lib)) !== JSON.stringify(tx.libBefore);
    if (!changed) for (const [c, s] of tx.items) if (JSON.stringify(snapshot(c)) !== JSON.stringify(s)) { changed = true; break; }
    if (!changed) return false;
    lib.history.push(tx); if (lib.history.length > 100) lib.history.shift(); lib.redo = [];
    return true;
  }
  function swap(lib, tx) { // применяет состояние tx и возвращает обратную транзакцию
    const inv = { label: tx.label, items: new Map(), created: tx.created, libBefore: libState(lib), removed: !tx.removed };
    for (const [c, s] of tx.items) { inv.items.set(c, snapshot(c)); restore(c, s); }
    if (tx.created.length) {
      if (!tx.removed) lib.comps = lib.comps.filter(c => !tx.created.includes(c));
      else for (const c of tx.created) insertComp(lib, c);
    }
    Object.assign(lib, { name: tx.libBefore.name, hint: tx.libBefore.hint, subfolders: [...tx.libBefore.subfolders] });
    return inv;
  }
  function undo(lib) { const tx = lib.history.pop(); if (!tx) return null; lib.redo.push(swap(lib, tx)); return tx.label; }
  function redoOp(lib) { const tx = lib.redo.pop(); if (!tx) return null; lib.history.push(swap(lib, tx)); return tx.label; }

  /* ---------- Создание / удаление ---------- */
  function insertComp(lib, c) {
    const i = lib.comps.findIndex(x => x.id === c.after);
    // после донора и уже созданных из него копий
    let j = i; while (j + 1 < lib.comps.length && lib.comps[j + 1].status === 'new' && lib.comps[j + 1].after === c.after) j++;
    lib.comps.splice(j < 0 ? lib.comps.length : j + 1, 0, c);
  }
  function cloneComp(lib, srcComp, tx) {
    const node = cloneNode(srcComp.node);
    const parts = node.c.filter(x => x.k === 'Part');
    const c = { id: lib.nextId++, node, parts, part1: parts[0], pattern: node.c.find(x => x.k === 'Pattern') || null, status: 'new', src: srcComp.id, after: srcComp.id };
    const s = snapshot(srcComp); restore(c, s); c.status = 'new'; c.cat = srcComp.cat;
    c.o = snapshot(srcComp); c.o.status = 'new';
    insertComp(lib, c);
    if (tx) tx.created.push(c);
    return c;
  }
  function uniqueName(lib, base) {
    const names = new Set(lib.comps.map(c => c.d.Name)); if (!names.has(base)) return base;
    for (let i = 2; ; i++) { const n = base + '_' + i; if (!names.has(n)) return n; }
  }

  /* ---------- Применение модели к дереву и сохранение ---------- */
  function copyCategory(dstNode, srcNode) {
    if (!dstNode || !srcNode) return;
    for (const k of ['CategoryName', 'CategoryIndex', 'CategoryTypes']) {
      const s = child(srcNode, k), di = dstNode.c.findIndex(x => x.k === k);
      if (s && di >= 0) { const n = cloneNode(s); const ind = dstNode.c[di].i; const fix = x => { const delta = x.i.length - s.i.length; x.i = ind + ' '.repeat(Math.max(0, delta)); if (x.c) x.c.forEach(fix); }; fix(n); dstNode.c[di] = n; }
    }
  }
  function applyComp(lib, c) {
    const P = c.part1, T = c.pattern, S = child(P, 'Suppliers'), M = child(T, 'Model3D'), d = c.d, o = c.o.d;
    const ch = k => c.status === 'new' || d[k] !== o[k];
    if (ch('Name') || ch('RefDes')) { const t = tokens(P.a); while (t.length < 2) t.push({ v: '', q: true }); t[0] = { v: clean(d.Name), q: true }; t[1] = { v: clean(d.RefDes), q: true }; P.a = untok(t); }
    for (const f of FIELDS) if (f.src && !f.ro && ch(f.key)) {
      const n = f.src === 'P' ? P : f.src === 'S' ? S : f.src === 'T' ? T : M;
      if (n) setLeaf(n, f.leaf, ' ' + q(d[f.key]));
    }
    if (ch('Subfolder')) { const i = d.Subfolder ? lib.subfolders.indexOf(d.Subfolder) : -1; setLeaf(P, 'SubfolderIndex', ' ' + i); }
    else if (d.Subfolder) { // индексы могли сместиться при правке списка подпапок
      const i = lib.subfolders.indexOf(d.Subfolder); const cur = leafTok(P, 'SubfolderIndex');
      if (cur && +cur[0].v !== i) setLeaf(P, 'SubfolderIndex', ' ' + i);
    }
    if (ch('Verification') && d.Verification) setLeaf(P, 'Verification', (d.Verification + 'NNNNNNN').slice(0, 7).split('').map(x => ' "' + x + '"').join(''));
    if (T && ch('Pattern')) { const t = tokens(T.a); t[0] = { v: clean(d.Pattern), q: true }; T.a = untok(t); }
    if (T && ch('PatPossibleNames')) {
      const pn = child(T, 'PossibleNames');
      if (pn) { const list = d.PatPossibleNames.split('|').map(s => s.trim()).filter(Boolean); const ind = childIndent(pn); pn.a = ' ' + list.length; pn.c = list.map(s => ({ k: 'PossibleName', a: ' ' + q(s), i: ind, c: null })); }
    }
    if (c.status === 'new' || JSON.stringify(c.uf) !== JSON.stringify(c.o.uf)) { const b = child(P, 'UserFields'); if (b) writeUF(b, c.uf); }
    if (T && (c.status === 'new' || JSON.stringify(c.puf) !== JSON.stringify(c.o.puf))) { const b = child(T, 'UserFields'); if (b) writeUF(b, c.puf); }
    if (c.cat != null) { const donor = lib.comps.find(x => x.id === c.cat); if (donor) copyCategory(P, donor.part1); }
  }
  function build(lib) {
    // работаем на копии узлов, чтобы повторный экспорт/отмена оставались корректными
    const work = lib.comps.filter(c => c.status !== 'del').map(c => {
      const w = { ...c, node: cloneNode(c.node) };
      w.parts = w.node.c.filter(x => x.k === 'Part'); w.part1 = w.parts[0]; w.pattern = w.node.c.find(x => x.k === 'Pattern') || null;
      return w;
    });
    const donors = new Map(lib.comps.map(c => [c.id, c]));
    const tmpLib = { ...lib, comps: [...donors.values()] };
    for (const w of work) applyComp(tmpLib, w);
    const L = cloneNode({ ...lib.L, c: lib.L.c.map(x => x.k === 'Components' ? { ...x, c: [] } : x) });
    setLeaf(L, 'Name', ' ' + q(lib.name)); setLeaf(L, 'Hint', ' ' + q(lib.hint));
    const sf = child(L, 'Subfolders'); if (sf) { const ind = childIndent(child(lib.L, 'Subfolders')); sf.c = lib.subfolders.map(s => ({ k: 'Subfolder', a: ' ' + q(s), i: ind, c: null })); }
    child(L, 'Components').c = work.map(w => w.node);
    const root = { ...lib.root, c: lib.root.c.map(x => x === lib.L ? L : x) };
    return serialize(root);
  }

  /* ---------- Проверка ---------- */
  function validate(lib, enc) {
    const out = []; const add = (lvl, c, msg) => out.push({ lvl, id: c ? c.id : '', name: c ? c.d.Name : '', msg });
    const live = lib.comps.filter(c => c.status !== 'del');
    const cnt = new Map(); for (const c of live) cnt.set(c.d.Name, (cnt.get(c.d.Name) || 0) + 1);
    const badChars = new Map();
    const chk = (c, where, s) => { if (s == null) return; for (const ch of s) if (!canEncode(ch, enc)) { const k = ch; badChars.set(k, (badChars.get(k) || 0) + 1); add('err', c, `${where}: символ «${ch}» (U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}) не кодируется в ${enc} — будет заменён на «?»`); return; } };
    for (const c of live) {
      if (!c.d.Name) add('err', c, 'Пустое имя компонента');
      else if (cnt.get(c.d.Name) > 1) add('err', c, 'Имя компонента повторяется (' + cnt.get(c.d.Name) + ' раз)');
      if (!c.d.RefDes) add('warn', c, 'Пустое позиционное обозначение');
      if (c.d.Verification && !/^[YN]{7}$/.test(c.d.Verification)) add('warn', c, 'Verification должна содержать 7 символов Y/N');
      if (c.d.Subfolder && !lib.subfolders.includes(c.d.Subfolder)) add('err', c, 'Подпапка «' + c.d.Subfolder + '» отсутствует в списке подпапок библиотеки');
      for (const f of FIELDS) if (!f.ro) chk(c, f.key, c.d[f.key]);
      for (const [pre, list] of [['UF:', c.uf], ['PUF:', c.puf]]) {
        const seen = new Set();
        for (const f of list) {
          if (!f.n.trim()) add('err', c, pre + ' пустое имя пользовательского поля');
          if (seen.has(f.n)) add('warn', c, pre + f.n + ': поле повторяется'); seen.add(f.n);
          chk(c, pre + f.n + ' (имя)', f.n); chk(c, pre + f.n, f.v);
          if (f.t === 1 && f.v && !/^(https?:|ftp:|file:|mailto:|[a-z]:\\|\\\\|%|\.{0,2}[\\/])/i.test(f.v)) add('info', c, pre + f.n + ': тип «ссылка», но значение не похоже на URL/путь');
        }
      }
      if (c.sfDangling != null && !c.d.Subfolder) add('info', c, 'SubfolderIndex=' + c.sfDangling + ' ссылается на несуществующую подпапку (сохраняется как есть)');
      if (c.cat != null && !lib.comps.find(x => x.id === c.cat)) add('err', c, 'Донор категории #' + c.cat + ' не найден');
    }
    chk(null, 'Имя библиотеки', lib.name); chk(null, 'Описание библиотеки', lib.hint);
    lib.subfolders.forEach(s => chk(null, 'Подпапка', s));
    return out;
  }

  /* ---------- Статистика полей и шаблон ---------- */
  function ufStats(lib, pre) { // [{n, count, t (преобладающий тип)}] в порядке первого появления
    const m = new Map();
    for (const c of lib.comps) { if (c.status === 'del') continue; for (const f of (pre === 'UF:' ? c.uf : c.puf)) { let s = m.get(f.n); if (!s) m.set(f.n, s = { n: f.n, count: 0, t1: 0 }); s.count++; if (f.t === 1) s.t1++; } }
    return [...m.values()].map(s => ({ n: s.n, count: s.count, t: s.t1 * 2 > s.count ? 1 : 0 }));
  }
  function templateFromLib(lib, minShare = 0.5) {
    const live = lib.comps.filter(c => c.status !== 'del').length || 1, out = [];
    for (const [pre, scope] of [['UF:', 'C'], ['PUF:', 'P']]) for (const s of ufStats(lib, pre)) if (s.count / live >= minShare) {
      const e = out.find(x => x.n === s.n);
      if (e) { if (e.scope !== scope) e.scope = 'CP'; } else out.push({ n: s.n, t: s.t, v: '', scope });
    }
    return out;
  }
  // op: add | fill | order | types | purge
  function applyTemplate(lib, comps, tpl, op, tx) {
    let n = 0;
    for (const c of comps) {
      if (c.status === 'del') continue;
      for (const [pre, list, sc] of [['UF:', 'uf', 'C'], ['PUF:', 'puf', 'P']]) {
        if (sc === 'P' && !c.pattern) continue;
        const T = tpl.filter(x => x.n && x.scope.includes(sc)); if (!T.length && op !== 'purge') continue;
        const before = JSON.stringify(c[list]); touch(tx, c);
        const L = c[list];
        if (op === 'add') for (const f of T) { if (!L.some(x => x.n === f.n)) L.push({ n: f.n, v: f.v ? clean(expand(f.v, c)) : '', t: f.t | 0 }); }
        if (op === 'fill') for (const f of T) { const x = L.find(y => y.n === f.n); if (x && x.v === '' && f.v) x.v = clean(expand(f.v, c)); }
        if (op === 'types') for (const f of T) for (const x of L) if (x.n === f.n) x.t = f.t | 0;
        if (op === 'order') { const inT = L.filter(x => T.some(f => f.n === x.n)).sort((a, b) => T.findIndex(f => f.n === a.n) - T.findIndex(f => f.n === b.n)); const rest = L.filter(x => !T.some(f => f.n === x.n)); c[list] = [...inT, ...rest]; }
        if (op === 'purge') c[list] = L.filter(x => x.v !== '' || T.some(f => f.n === x.n));
        if (JSON.stringify(c[list]) !== before) n++;
      }
    }
    return n;
  }

  /* ---------- Табличный обмен (CSV / XLSX) ---------- */
  const SYS = ['ID', 'Action', 'Template'];
  function tableColumns(lib, opts = {}) {
    const cols = [...SYS, ...FIELDS.map(f => f.key)];
    const uf = ufStats(lib, 'UF:').map(s => 'UF:' + s.n), puf = ufStats(lib, 'PUF:').map(s => 'PUF:' + s.n);
    const extra = (opts.template || []);
    for (const f of extra) { if (f.scope.includes('C') && !uf.includes('UF:' + f.n)) uf.push('UF:' + f.n); if (f.scope.includes('P') && !puf.includes('PUF:' + f.n)) puf.push('PUF:' + f.n); }
    return [...cols, ...uf, ...(opts.noPUF ? [] : puf)];
  }
  function tableRows(lib, comps, cols) {
    return comps.map(c => cols.map(k => {
      if (k === 'ID') return String(c.id);
      if (k === 'Action') return c.status === 'del' ? 'DEL' : '';
      if (k === 'Template') return c.status === 'new' ? String(c.src) : '';
      const v = getVal(c, k); return v === undefined ? '' : v;
    }));
  }
  function typeRows(lib, comps, cols) {
    return comps.map(c => cols.map(k => k === 'ID' ? String(c.id) : isUF(k) ? (v => v === undefined ? '' : String(v))(getType(c, k)) : ''));
  }
  function csvEsc(s) { s = String(s == null ? '' : s); return /[;"\r\n]/.test(s) || /^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  function toCSV(rows, sep = ';') { return '\ufeff' + rows.map(r => r.map(csvEsc).join(sep)).join('\r\n') + '\r\n'; }
  function parseCSV(text) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const first = text.split(/\r?\n/, 1)[0];
    const sep = [';', '\t', ','].map(s => [s, first.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
    const rows = []; let row = [], f = '', i = 0, inq = false; const n = text.length;
    while (i < n) {
      const ch = text[i];
      if (inq) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i += 2; continue; } inq = false; i++; continue; } f += ch; i++; continue; }
      if (ch === '"' && f === '') { inq = true; i++; continue; }
      if (ch === sep) { row.push(f); f = ''; i++; continue; }
      if (ch === '\r' || ch === '\n') { row.push(f); rows.push(row); row = []; f = ''; if (ch === '\r' && text[i + 1] === '\n') i++; i++; continue; }
      f += ch; i++;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return rows.filter(r => r.some(x => x !== ''));
  }

  /* Импорт таблицы: rows[0] — заголовок из ключей. opts: {types: rows, keepOnEmpty, template} */
  function importTable(lib, rows, opts = {}) {
    const rep = { changed: 0, cells: 0, created: 0, deleted: 0, restored: 0, errors: [], warnings: [], unknownCols: [] };
    if (!rows.length) { rep.errors.push('Пустая таблица'); return rep; }
    const hdr = rows[0].map(h => { h = String(h == null ? '' : h); return isUF(h.trimStart()) ? h.trimStart() : h.trim(); });
    const col = k => hdr.indexOf(k);
    if (col('ID') < 0) { rep.errors.push('Нет столбца ID — таблица должна быть получена экспортом из этого инструмента'); return rep; }
    const known = new Set([...SYS, ...FIELDS.map(f => f.key)]);
    hdr.forEach(h => { if (h && !known.has(h) && !isUF(h)) rep.unknownCols.push(h); });
    const typeMap = new Map();
    if (opts.types && opts.types.length > 1) {
      const th = opts.types[0].map(String), ti = th.indexOf('ID');
      for (const r of opts.types.slice(1)) { const id = String(r[ti] || '').trim(); if (!id) continue; const m = {}; th.forEach((h, j) => { if (isUF(h) && r[j] !== '' && r[j] != null) m[h] = +r[j] ? 1 : 0; }); typeMap.set(id, m); }
    }
    const defType = {};
    for (const s of ufStats(lib, 'UF:')) defType['UF:' + s.n] = s.t;
    for (const s of ufStats(lib, 'PUF:')) defType['PUF:' + s.n] = s.t;
    for (const f of opts.template || []) { if (f.scope.includes('C')) defType['UF:' + f.n] = f.t; if (f.scope.includes('P')) defType['PUF:' + f.n] = f.t; }
    const tx = begin(lib, 'Импорт таблицы');
    const byId = new Map(lib.comps.map(c => [String(c.id), c])), byName = new Map(lib.comps.map(c => [c.d.Name, c]));
    const seen = new Set();
    rows.slice(1).forEach((r, ri) => {
      const line = ri + 2, cell = k => { const j = col(k); return j < 0 ? undefined : (r[j] == null ? '' : String(r[j])); };
      const id = (cell('ID') || '').trim(), act = (cell('Action') || '').trim().toUpperCase(), tplRef = (cell('Template') || '').trim();
      let c;
      if (id) {
        c = byId.get(id);
        if (!c) { rep.errors.push(`Строка ${line}: компонент ID=${id} не найден в загруженной библиотеке`); return; }
        if (seen.has(id)) { rep.errors.push(`Строка ${line}: ID=${id} повторяется, строка пропущена`); return; }
        seen.add(id);
        if (c.status === 'new' && tplRef === '' && act !== 'DEL') {/* ok */ }
      } else if (act === 'NEW' || tplRef) {
        const donor = byId.get(tplRef) || byName.get(tplRef);
        if (!donor) { rep.errors.push(`Строка ${line}: донор «${tplRef}» (столбец Template: ID или имя компонента) не найден`); return; }
        c = cloneComp(lib, donor, tx); rep.created++;
        byId.set(String(c.id), c);
      } else { if (r.some(x => String(x).trim())) rep.errors.push(`Строка ${line}: пустой ID и не указан Template — строка пропущена`); return; }
      touch(tx, c);
      if (act === 'DEL') { if (c.status !== 'del') { c.status = 'del'; rep.deleted++; } return; }
      if (c.status === 'del') { c.status = c.o.status === 'new' ? 'new' : 'orig'; rep.restored++; }
      const before = JSON.stringify(snapshot(c));
      const tm = typeMap.get(id) || {};
      hdr.forEach((h, j) => {
        if (!h || SYS.includes(h) || (!isUF(h) && (!FMAP[h] || FMAP[h].ro))) return;
        let v = r[j] == null ? '' : String(r[j]);
        if (isUF(h)) {
          const cur = getVal(c, h);
          if (v.trim().toUpperCase() === '#DEL') { if (setVal(c, h, null)) rep.cells++; return; }
          if (v === '' && (cur === undefined || opts.keepOnEmpty)) return;
          const t = tm[h] != null ? tm[h] : (cur === undefined ? (defType[h] || 0) : undefined);
          if (h.startsWith('PUF:') && !c.pattern) return;
          if (setVal(c, h, v, { type: t })) rep.cells++;
        } else {
          if (v === '' && opts.keepOnEmpty) return;
          if (setVal(c, h, v)) rep.cells++;
        }
      });
      // типы для существующих полей из листа типов
      for (const h in tm) if (getVal(c, h) !== undefined && setType(c, h, tm[h])) rep.cells++;
      if (JSON.stringify(snapshot(c)) !== before) rep.changed++;
      if (c.d.Subfolder && !lib.subfolders.includes(c.d.Subfolder)) { lib.subfolders.push(c.d.Subfolder); rep.warnings.push(`Добавлена подпапка «${c.d.Subfolder}»`); }
    });
    rep.tx = tx; rep.committed = commit(lib, tx);
    return rep;
  }

  /* ---------- ZIP / XLSX ---------- */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  async function deflateRaw(u8) {
    if (typeof CompressionStream === 'undefined') return null;
    try { const s = new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate-raw')); return new Uint8Array(await new Response(s).arrayBuffer()); } catch (e) { return null; }
  }
  async function inflateRaw(u8) {
    const s = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  async function zip(files) { // files: [{name, data: string|Uint8Array}]
    const enc = new TextEncoder(), parts = [], central = []; let off = 0;
    for (const f of files) {
      const name = enc.encode(f.name), raw = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
      const crc = crc32(raw); let comp = await deflateRaw(raw), method = 8;
      if (!comp || comp.length >= raw.length) { comp = raw; method = 0; }
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, method, true);
      h.setUint16(10, 0, true); h.setUint16(12, 0x21, true); h.setUint32(14, crc, true); h.setUint32(18, comp.length, true); h.setUint32(22, raw.length, true);
      h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
      parts.push(new Uint8Array(h.buffer), name, comp);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, method, true);
      c.setUint16(12, 0, true); c.setUint16(14, 0x21, true); c.setUint32(16, crc, true); c.setUint32(20, comp.length, true); c.setUint32(24, raw.length, true);
      c.setUint16(28, name.length, true); c.setUint32(42, off, true);
      central.push(new Uint8Array(c.buffer), name);
      off += 30 + name.length + comp.length;
    }
    const csize = central.reduce((s, x) => s + x.length, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
    return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  async function unzip(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); let e = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('Файл не является ZIP/XLSX');
    const cnt = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true); const out = {}; const dec = new TextDecoder();
    for (let k = 0; k < cnt; k++) {
      const method = dv.getUint16(p + 10, true), csz = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nl));
      const lnl = dv.getUint16(lo + 26, true), lxl = dv.getUint16(lo + 28, true), ds = lo + 30 + lnl + lxl;
      const data = u8.subarray(ds, ds + csz);
      out[name] = method === 0 ? data : method === 8 ? await inflateRaw(data) : null;
      p += 46 + nl + xl + cl;
    }
    return out;
  }
  const xesc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  function colName(i) { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = (i - 1 - m) / 26; } return s; }
  function colIndex(ref) { let n = 0; for (const ch of ref) { const c = ch.charCodeAt(0); if (c < 65 || c > 90) break; n = n * 26 + c - 64; } return n - 1; }
  function sheetXml(rows, o = {}) {
    const widths = o.widths || [];
    let x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">';
    const fc = o.freezeCols || 0, fr = o.freezeRows || 0;
    x += '<sheetViews><sheetView workbookViewId="0"' + (o.tabSelected ? ' tabSelected="1"' : '') + '>';
    if (fr || fc) x += `<pane${fc ? ` xSplit="${fc}"` : ''}${fr ? ` ySplit="${fr}"` : ''} topLeftCell="${colName(fc)}${fr + 1}" activePane="${fc && fr ? 'bottomRight' : fr ? 'bottomLeft' : 'topRight'}" state="frozen"/>`;
    x += '</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>';
    const nc = Math.max(1, ...rows.map(r => r.length));
    x += '<cols>'; for (let i = 0; i < nc; i++) x += `<col min="${i + 1}" max="${i + 1}" width="${widths[i] || 14}" style="${o.textStyle ? 2 : 0}" customWidth="1"/>`; x += '</cols><sheetData>';
    rows.forEach((r, ri) => {
      x += `<row r="${ri + 1}">`;
      r.forEach((v, ci) => { if (v === '' || v == null) return; const st = ri < (o.headerRows || 0) ? 1 : (o.cellStyle ? o.cellStyle(ri, ci) : (o.textStyle ? 2 : 0)); x += `<c r="${colName(ci)}${ri + 1}" t="inlineStr" s="${st}"><is><t xml:space="preserve">${xesc(v)}</t></is></c>`; });
      x += '</row>';
    });
    x += '</sheetData>';
    if (o.autoFilter && rows.length) x += `<autoFilter ref="A1:${colName(nc - 1)}${rows.length}"/>`;
    if (o.validations) { x += `<dataValidations count="${o.validations.length}">`; for (const v of o.validations) x += `<dataValidation type="list" allowBlank="1" sqref="${v.ref}"><formula1>"${xesc(v.list)}"</formula1></dataValidation>`; x += '</dataValidations>'; }
    return x + '</worksheet>';
  }
  const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font><font><i/><sz val="10"/><color rgb="FF777777"/><name val="Arial"/></font></fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDCE6F1"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEFEFEF"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="5"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf numFmtId="49" applyNumberFormat="1"/><xf numFmtId="49" fontId="2" fillId="3" applyNumberFormat="1" applyFont="1" applyFill="1"/><xf numFmtId="49" fillId="4" applyNumberFormat="1" applyFill="1"/></cellXfs></styleSheet>';
  async function writeXlsx(sheets) { // [{name, rows, opts}]
    const files = [];
    files.push({ name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' + sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') + '</Types>' });
    files.push({ name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' });
    files.push({ name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="0"/></bookViews><sheets>' + sheets.map((s, i) => `<sheet name="${xesc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets><definedNames>' + sheets.map((s, i) => s.opts && s.opts.autoFilter && s.rows.length ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${xesc(s.name)}'!$A$1:$${colName(Math.max(...s.rows.map(r => r.length)) - 1)}$${s.rows.length}</definedName>` : '').join('') + '</definedNames></workbook>' });
    files.push({ name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` });
    files.push({ name: 'xl/styles.xml', data: STYLES });
    sheets.forEach((s, i) => files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s.rows, s.opts || {}) }));
    return zip(files);
  }
  // Минимальный XML-разбор без DOM (для Node и браузера одинаково)
  function xunesc(s) { return s.replace(/&(lt|gt|amp|quot|apos|#x[0-9a-fA-F]+|#\d+);/g, (m, e) => e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'amp' ? '&' : e === 'quot' ? '"' : e === 'apos' ? "'" : e[1] === 'x' ? String.fromCodePoint(parseInt(e.slice(2), 16)) : String.fromCodePoint(+e.slice(1))); }
  function textOf(xml) { // конкатенация всех <t>…</t> вне <rPh>
    xml = xml.replace(/<rPh[\s\S]*?<\/rPh>/g, '');
    let s = ''; const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g; let m; while ((m = re.exec(xml))) s += m[1] ? xunesc(m[1]) : ''; return s;
  }
  function fmtNum(v) { const n = +v; if (!isFinite(n)) return v; const r = Math.round(n * 1e10) / 1e10; return String(r); }
  async function readXlsx(u8) {
    const f = await unzip(u8), dec = new TextDecoder(), S = n => f[n] ? dec.decode(f[n]) : '';
    const wb = S('xl/workbook.xml'), rels = S('xl/_rels/workbook.xml.rels');
    const relMap = {}; for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) { const id = /Id="([^"]+)"/.exec(m[0]), t = /Target="([^"]+)"/.exec(m[0]); if (id && t) relMap[id[1]] = t[1]; }
    const sst = []; const ss = S('xl/sharedStrings.xml'); for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) sst.push(textOf(m[1]));
    const sheets = {};
    for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
      const name = xunesc((/name="([^"]*)"/.exec(m[0]) || [])[1] || ''), rid = (/r:id="([^"]+)"/.exec(m[0]) || /\bid="([^"]+)"/.exec(m[0]) || [])[1];
      let target = relMap[rid] || ''; target = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
      const xml = S(target); const rows = [];
      for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
        const rn = +((/\br="(\d+)"/.exec(rm[1]) || [])[1] || rows.length + 1); const row = []; let ci = 0;
        for (const cm of (rm[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const at = cm[1], body = cm[2] || ''; const r = /\br="([A-Z]+)\d+"/.exec(at); if (r) ci = colIndex(r[1]);
          const t = (/\bt="(\w+)"/.exec(at) || [])[1]; let v = '';
          const vm = /<v>([\s\S]*?)<\/v>/.exec(body);
          if (t === 's') v = sst[+(vm ? vm[1] : 0)] || ''; else if (t === 'inlineStr') v = textOf(body); else if (t === 'str' || t === 'e') v = vm ? xunesc(vm[1]) : ''; else if (t === 'b') v = vm && vm[1] === '1' ? 'TRUE' : 'FALSE'; else v = vm ? fmtNum(xunesc(vm[1])) : '';
          row[ci] = v; ci++;
        }
        for (let i = 0; i < row.length; i++) if (row[i] == null) row[i] = '';
        rows[rn - 1] = row;
      }
      for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
      sheets[name] = rows;
    }
    return sheets;
  }

  return { parse, serialize, load, build, decode, encode, detectEncoding, canEncode, tokens, FIELDS, FMAP, SYS, getVal, getType, setVal, setType, isUF, ufName, isRO, isChanged, compChanged, diffComp, expand, begin, touch, commit, undo, redo: redoOp, cloneComp, uniqueName, validate, ufStats, templateFromLib, applyTemplate, tableColumns, tableRows, typeRows, toCSV, parseCSV, importTable, writeXlsx, readXlsx, snapshot, clean, colName };
})();
if (typeof module !== 'undefined') module.exports = DT;
