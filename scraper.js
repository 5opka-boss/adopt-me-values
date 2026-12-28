import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';

const BASE_URL = 'https://amvgg.com';
const ENTRY_PAGE_URL = `${BASE_URL}/values/pets`;
const CHUNK_REGEX = /\/_next\/static\/chunks\/app\/values\/pets\/page-[a-zA-Z0-9_-]+\.js/;

const PETS_FILE = path.resolve('AMVGG_ALL_PETS.txt');
const OTHER_ITEMS_FILE = path.resolve('AMVGG_ALL_OTHER_ITEMS.txt');
const MATRIX_FILE = path.resolve('matrix.js');
const META_FILE = path.resolve('meta.js');
const HISTORY_DIR = path.resolve('history');

const SAVE_META_FILE = true; // поставь false, если временно не нужно обновлять meta.js
const DISPLAY_MODE = 'ridePotion'; // 'baseless' | 'frostDragon' | 'ridePotion'

// [0: fr, 1: f, 2: r, 3: nopot, 4: nfr, 5: nf, 6: nr, 7: nnopot, 8: mfr, 9: mf, 10: mr, 11: mnopot]
const SLOT_ORDER = [
  'fr', 'f', 'r', 'nopot',
  'nfr', 'nf', 'nr', 'nnopot',
  'mfr', 'mf', 'mr', 'mnopot',
];

const DEM_PACK = {
  'Very High': 'V',
  'High': 'H',
  'Medium': 'M',
  'Low': 'L',
  'Very Low': 'W',
};

const DEFAULT_COEFFS = {
  NP: 1, R: 1, F: 1,
  NNP: 1, NR: 1, NF: 1,
  MNP: 1, MR: 1, MF: 1,
};

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': '*/*',
};

function toNum(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(String(val).replace(',', '.').trim());
  return Number.isFinite(n) ? n : null;
}

function roundDecimal(num, decimals) {
  if (!Number.isFinite(num)) return 0;
  const factor = 10 ** decimals;
  return Math.round((num + Number.EPSILON) * factor) / factor;
}

function applyRoundingModule36(val, { kind = 'base', regularValue = null } = {}) {
  if (!Number.isFinite(val) || val === 0) return 0;

  let precision = 4;
  if (kind === 'base' && regularValue !== null && regularValue >= 0.0175) {
    precision = 3;
  } else if (kind === 'neon' || kind === 'mega') {
    precision = 5;
  }

  if (Math.abs(val) < 0.001) {
    precision = Math.max(precision, 5);
  }

  return roundDecimal(val, precision);
}

function applyDisplayMode(val, mode = DISPLAY_MODE) {
  if (!Number.isFinite(val) || val === 0) return 0;

  if (mode === 'baseless') {
    return roundDecimal(val, 4);
  }

  if (mode === 'frostDragon') {
    const scaled = val * (5 / 9);
    const abs = Math.abs(scaled);
    const decimals = abs >= 10 ? 2 : abs >= 1 ? 3 : 4;
    return roundDecimal(scaled, decimals);
  }

  // ridePotion: value * 143, затем округление до ближайших 0.05
  const pots = val * 143;
  if (Math.abs(pots) < 0.05) {
    return roundDecimal(pots, 3);
  }
  return roundDecimal(Math.round(pots / 0.05) * 0.05, 2);
}

async function fetchPageChunkUrl() {
  const res = await fetch(ENTRY_PAGE_URL, { headers: HEADERS });
  if (!res.ok) {
    throw new Error(`Не удалось загрузить ${ENTRY_PAGE_URL}: HTTP ${res.status}`);
  }
  const html = await res.text();
  const match = html.match(CHUNK_REGEX);
  if (!match) {
    throw new Error('Не найден скрипт /_next/static/chunks/app/values/pets/page-*.js');
  }
  return new URL(match[0], BASE_URL).toString();
}

function extractCoefficientsFromChunk(jsCode) {
  const table = {};

  const modMarkers = ['134:', '"134"', 'module 134', '134,'];
  let searchStart = 0;
  for (const marker of modMarkers) {
    const idx = jsCode.indexOf(marker);
    if (idx !== -1) {
      searchStart = Math.max(0, idx - 200);
      break;
    }
  }

  const scope = jsCode.slice(searchStart, searchStart + 120000);
  const objRegex = /\{[^{}]*(?:\bNP\b|\bnp\b)[^{}]*(?:\bNNP\b|\bnnp\b)[^{}]*(?:\bMNP\b|\bmnp\b)[^{}]*\}/g;
  const matches = [...scope.matchAll(objRegex)];

  for (const m of matches) {
    const rawObjStr = m[0];
    const matchIndex = m.index ?? 0;

    const prefix = scope.slice(Math.max(0, matchIndex - 40), matchIndex);
    const catMatch = prefix.match(/["']?(\d+)["']?\s*:\s*$/);
    if (!catMatch) continue;

    const catId = Number(catMatch[1]);
    try {
      const evaluated = vm.runInNewContext(`(${rawObjStr})`, Object.create(null), { timeout: 100 });
      if (evaluated && typeof evaluated === 'object') {
        const pick = (upper, lower) =>
          toNum(evaluated[upper] ?? evaluated[lower]) ?? 1;

        table[catId] = {
          NP: pick('NP', 'np'),
          R: pick('R', 'r'),
          F: pick('F', 'f'),
          NNP: pick('NNP', 'nnp'),
          NR: pick('NR', 'nr'),
          NF: pick('NF', 'nf'),
          MNP: pick('MNP', 'mnp'),
          MR: pick('MR', 'mr'),
          MF: pick('MF', 'mf'),
        };
      }
    } catch {
      // Пропускаем фрагменты, которые не оцениваются как чистый объект
    }
  }

  return table;
}

function computePetVariants(item, coeffTable) {
  const category = toNum(item.category);
  const reg = toNum(item.regularValue);
  const npReg = toNum(item.npRegularValue);
  const rVal = toNum(item.rValue);
  const fVal = toNum(item.fValue);

  const neon = toNum(item.neonValue);
  const npNeon = toNum(item.npNeonValue);
  const nrVal = toNum(item.nrValue);
  const nfVal = toNum(item.nfValue);

  const mega = toNum(item.megaValue);
  const npMega = toNum(item.npMegaValue);
  const mrVal = toNum(item.mrValue);
  const mfVal = toNum(item.mfValue);

  let rawMap;

  if (category === 13) {
    rawMap = {
      fr: reg ?? fVal ?? rVal ?? npReg ?? 0,
      f: fVal ?? reg ?? npReg ?? 0,
      r: rVal ?? reg ?? npReg ?? 0,
      nopot: npReg ?? reg ?? 0,

      nfr: neon ?? nfVal ?? nrVal ?? npNeon ?? 0,
      nf: nfVal ?? neon ?? npNeon ?? 0,
      nr: nrVal ?? neon ?? npNeon ?? 0,
      nnopot: npNeon ?? neon ?? 0,

      mfr: mega ?? mfVal ?? mrVal ?? npMega ?? 0,
      mf: mfVal ?? mega ?? npMega ?? 0,
      mr: mrVal ?? mega ?? npMega ?? 0,
      mnopot: npMega ?? mega ?? 0,
    };
  } else {
    const coeffs = {
      ...DEFAULT_COEFFS,
      ...(category !== null && coeffTable[category] ? coeffTable[category] : {}),
    };

    let np = reg !== null ? reg * coeffs.NP : 0;
    let r = reg !== null ? reg * coeffs.R : 0;
    let f = reg !== null ? reg * coeffs.F : 0;

    if (category === 11 && reg !== null && reg > 0.08) {
      np = roundDecimal(reg * 0.95, 3);
      r = roundDecimal(reg * 0.975, 3);
      f = roundDecimal(reg * 0.975, 3);
    } else {
      np = applyRoundingModule36(np, { kind: 'base', regularValue: reg });
      r = applyRoundingModule36(r, { kind: 'base', regularValue: reg });
      f = applyRoundingModule36(f, { kind: 'base', regularValue: reg });
    }

    let nnp = neon !== null ? applyRoundingModule36(neon * coeffs.NNP, { kind: 'neon' }) : 0;
    let nr = neon !== null ? applyRoundingModule36(neon * coeffs.NR, { kind: 'neon' }) : 0;
    let nf = neon !== null ? applyRoundingModule36(neon * coeffs.NF, { kind: 'neon' }) : 0;

    if (neon !== null && neon > 0.2) {
      nr = applyRoundingModule36(neon, { kind: 'neon' });
      nf = applyRoundingModule36(neon, { kind: 'neon' });
    }

    let mnp = mega !== null ? applyRoundingModule36(mega * coeffs.MNP, { kind: 'mega' }) : 0;
    let mr = mega !== null ? applyRoundingModule36(mega * coeffs.MR, { kind: 'mega' }) : 0;
    let mf = mega !== null ? applyRoundingModule36(mega * coeffs.MF, { kind: 'mega' }) : 0;

    if (mega !== null && mega > 0.9) {
      mr = applyRoundingModule36(mega, { kind: 'mega' });
      mf = applyRoundingModule36(mega, { kind: 'mega' });
    }

    rawMap = {
      fr: reg !== null ? applyRoundingModule36(reg, { kind: 'base', regularValue: reg }) : 0,
      f,
      r,
      nopot: np,

      nfr: neon !== null ? applyRoundingModule36(neon, { kind: 'neon' }) : 0,
      nf,
      nr,
      nnopot: nnp,

      mfr: mega !== null ? applyRoundingModule36(mega, { kind: 'mega' }) : 0,
      mf,
      mr,
      mnopot: mnp,
    };
  }

  return SLOT_ORDER.map((slot) => applyDisplayMode(rawMap[slot] ?? 0, DISPLAY_MODE));
}

function buildPetDemand(item) {
  const category = toNum(item.category);

  if (category === 13) {
    return {
      fr: item.regularDemand ?? null,
      f: item.fDemand ?? item.regularDemand ?? null,
      r: item.rDemand ?? item.regularDemand ?? null,
      nopot: item.npRegularDemand ?? item.regularDemand ?? null,
      nfr: item.neonDemand ?? null,
      nf: item.nfDemand ?? item.neonDemand ?? null,
      nr: item.nrDemand ?? item.neonDemand ?? null,
      nnopot: item.npNeonDemand ?? item.neonDemand ?? null,
      mfr: item.megaDemand ?? null,
      mf: item.mfDemand ?? item.megaDemand ?? null,
      mr: item.mrDemand ?? item.megaDemand ?? null,
      mnopot: item.npMegaDemand ?? item.megaDemand ?? null,
    };
  }

  const baseDemand = item.regularDemand ?? item.npRegularDemand ?? null;
  const neonDemand = item.neonDemand ?? item.npNeonDemand ?? baseDemand;
  const megaDemand = item.megaDemand ?? item.npMegaDemand ?? baseDemand;

  return {
    fr: baseDemand,
    f: baseDemand,
    r: baseDemand,
    nopot: baseDemand,
    nfr: neonDemand,
    nf: neonDemand,
    nr: neonDemand,
    nnopot: neonDemand,
    mfr: megaDemand,
    mf: megaDemand,
    mr: megaDemand,
    mnopot: megaDemand,
  };
}

function buildOtherItemRow(item) {
  const rawVal = toNum(item.value);
  const rounded =
    rawVal !== null ? applyRoundingModule36(rawVal, { kind: 'base', regularValue: rawVal }) : 0;
  const scaled = applyDisplayMode(rounded, DISPLAY_MODE);

  // Для предметов не из раздела pets кладём значение в слот nopot (индекс 3), остальные слоты — 0
  const values = SLOT_ORDER.map((slot) => (slot === 'nopot' ? scaled : 0));
  const d = item.demand ?? null;
  const demand = Object.fromEntries(SLOT_ORDER.map((slot) => [slot, d]));
  const section = item.section ? String(item.section) : 'other';

  return {
    values,
    demand,
    category: section,
    origin: null,
    lastUpdatedAt: cleanDate(item.lastUpdatedAt),
  };
}

function cleanDate(val) {
  if (!val) return null;
  return String(val).replace(/^\$D/, '');
}

function packDemand(d) {
  if (!d || typeof d !== 'object') return '------------';
  const chars = [];
  for (const slot of SLOT_ORDER) {
    const val = d[slot];
    if (val == null) chars.push('-');
    else if (DEM_PACK[val]) chars.push(DEM_PACK[val]);
    else return d;
  }
  return chars.join('');
}

async function loadJsonlOrArray(filePath, { optional = false } = {}) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const trimmed = raw.trim();
    if (!trimmed) return [];

    if (trimmed.startsWith('[')) {
      const arr = JSON.parse(trimmed);
      return Array.isArray(arr) ? arr : [];
    }

    return trimmed
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (err) {
    if (optional && err.code === 'ENOENT') return [];
    throw err;
  }
}

function formatMatrixJs(entries) {
  const lines = [];

  for (const [name, row] of Object.entries(entries)) {
    const dSummary =
      typeof row.category === 'string'
        ? `${row.demand.nopot ?? '-'}`
        : [
            `base:${row.demand.fr ?? '-'}`,
            `neon:${row.demand.nfr ?? '-'}`,
            `mega:${row.demand.mfr ?? '-'}`,
          ].join('/');

    const extra = [
      `demand(${dSummary})`,
      row.category !== null ? `cat:${row.category}` : null,
      row.origin ? `origin:${row.origin}` : null,
      row.lastUpdatedAt ? `upd:${row.lastUpdatedAt}` : null,
    ].filter(Boolean);

    lines.push(`  ${JSON.stringify(name)}: [${row.values.join(', ')}], // ${extra.join(' | ')}`);
  }

  return `window.amvggMatrix = {\n${lines.join('\n')}\n};\n`;
}

function formatMetaJs(entries) {
  const meta = {};
  for (const [name, row] of Object.entries(entries)) {
    meta[name] = {
      demand: row.demand,
      category: row.category,
      origin: row.origin,
      lastUpdatedAt: row.lastUpdatedAt,
    };
  }
  return `window.amvggMeta = ${JSON.stringify(meta, null, 2)};\n`;
}

async function writeIfChanged(filePath, nextContent, label) {
  let prevContent = '';
  try {
    prevContent = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  if (nextContent !== prevContent) {
    await fs.writeFile(filePath, nextContent, 'utf8');
    console.log(`${label} обновлён.`);
  } else {
    console.log(`${label} без изменений.`);
  }
}

async function appendCompactHistory(rawHistoryItems) {
  await fs.mkdir(HISTORY_DIR, { recursive: true });
  const ts = new Date().toISOString();
  const month = ts.slice(0, 7); // YYYY-MM
  const filePath = path.join(HISTORY_DIR, `${month}.jsonl`);

  const packed = {};
  for (const [name, entry] of Object.entries(rawHistoryItems)) {
    packed[name] = { v: entry.v, d: packDemand(entry.d) };
  }

  let prevState = null;
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const lines = raw.trim().split('\n').filter(Boolean);
    if (lines.length) {
      prevState = {};
      for (const line of lines) {
        const rec = JSON.parse(line);
        if (rec.type === 'full' && rec.items) {
          prevState = { ...rec.items };
        } else if (rec.type === 'delta') {
          if (rec.changes) Object.assign(prevState, rec.changes);
          if (rec.removed) for (const k of rec.removed) delete prevState[k];
        } else if (rec.items) {
          prevState = {};
          for (const [n, e] of Object.entries(rec.items)) {
            prevState[n] = { v: e.v, d: packDemand(e.d) };
          }
        }
      }
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  if (!prevState) {
    await fs.appendFile(
      filePath,
      JSON.stringify({ type: 'full', ts, source: 'amvgg', slots: SLOT_ORDER, items: packed }) + '\n',
      'utf8',
    );
    console.log(`Создан полный снимок в history/${month}.jsonl.`);
    return;
  }

  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const changes = {};
  for (const [name, cur] of Object.entries(packed)) {
    const prev = prevState[name];
    if (!prev || !eq(cur.v, prev.v) || !eq(cur.d, prev.d)) {
      changes[name] = cur;
    }
  }

  const removed = Object.keys(prevState).filter((k) => !(k in packed));

  if (!Object.keys(changes).length && !removed.length) {
    console.log('Изменений нет — запись в history не требуется.');
    return;
  }

  const delta = { type: 'delta', ts, changes };
  if (removed.length) delta.removed = removed;
  await fs.appendFile(filePath, JSON.stringify(delta) + '\n', 'utf8');
  console.log(`Записан delta в history/${month}.jsonl (изм.: ${Object.keys(changes).length}, уд.: ${removed.length}).`);
}

async function main() {
  const chunkUrl = await fetchPageChunkUrl();
  console.log(`Найден chunk: ${chunkUrl}`);

  const chunkRes = await fetch(chunkUrl, { headers: HEADERS });
  if (!chunkRes.ok) {
    throw new Error(`Не удалось скачать chunk: HTTP ${chunkRes.status}`);
  }
  const chunkCode = await chunkRes.text();
  const coeffTable = extractCoefficientsFromChunk(chunkCode);
  console.log(`Извлечено категорий коэффициентов из module 134: ${Object.keys(coeffTable).length}`);

  const pets = await loadJsonlOrArray(PETS_FILE, { optional: false });
  if (!pets.length) {
    throw new Error(`Файл ${path.basename(PETS_FILE)} пуст или не найден`);
  }

  const otherItems = await loadJsonlOrArray(OTHER_ITEMS_FILE, { optional: true });
  console.log(`Загружено петов: ${pets.length}, остальных предметов: ${otherItems.length}`);

  const entries = {};
  const historyItems = {};

  for (const item of pets) {
    if (!item || !item.name) continue;
    const name = String(item.name).trim();
    const values = computePetVariants(item, coeffTable);
    const demand = buildPetDemand(item);
    const category = toNum(item.category);
    const origin = item.origin ?? null;
    const lastUpdatedAt = cleanDate(item.lastUpdatedAt);

    entries[name] = { values, demand, category, origin, lastUpdatedAt };
    historyItems[name] = { v: values, d: demand };
  }

  for (const item of otherItems) {
    if (!item || !item.name) continue;
    const name = String(item.name).trim();
    const row = buildOtherItemRow(item);

    entries[name] = row;
    historyItems[name] = { v: row.values, d: row.demand };
  }

  await writeIfChanged(MATRIX_FILE, formatMatrixJs(entries), 'matrix.js');

  if (SAVE_META_FILE) {
    await writeIfChanged(META_FILE, formatMetaJs(entries), 'meta.js');
  }

  await appendCompactHistory(historyItems);
}

main().catch((err) => {
  console.error('Ошибка scraper:', err);
  process.exit(1);
});
