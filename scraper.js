import fs from 'node:fs/promises';
import path from 'node:path';

const BASE_URL = 'https://amvgg.com';
const ENTRY_PAGE_URL = `${BASE_URL}/values/pets`;
const CHUNK_PATH_REGEX = /\/_next\/static\/chunks\/app\/values\/pets\/page-[a-zA-Z0-9_-]+\.js/;

const MATRIX_FILE = path.resolve('matrix.js');
const HISTORY_FILE = path.resolve('history.jsonl');

const MULTIPLIER = 143;
const HISTORY_INTERVAL_MS = 6 * 60 * 60 * 1000; // раз в 6 часов

// Подставь сюда коэффициенты по категориям из коэффициенты.txt (если для категории не задан — берётся 1)
const CATEGORY_COEFFICIENTS = {
  13: 1,
  // 68: 1,
};

// Порядок слотов:
// [0: FR, 1: F, 2: R, 3: NoPot, 4: NFR, 5: NF, 6: NR, 7: NNoPot, 8: MFR, 9: MF, 10: MR, 11: MNoPot]
const SLOT_KEYS = [
  'FR', 'F', 'R', 'NoPot',
  'NFR', 'NF', 'NR', 'NNoPot',
  'MFR', 'MF', 'MR', 'MNoPot',
];

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': '*/*',
};

function toNum(val) {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(String(val).replace(',', '.').trim());
  return Number.isFinite(num) ? num : null;
}

function scaleVal(raw, factor = 1) {
  const num = toNum(raw);
  if (num === null || num === 0) return 0;
  return Number((num * factor).toFixed(2));
}

async function findPetsChunkUrl() {
  const res = await fetch(ENTRY_PAGE_URL, { headers: HEADERS });
  if (!res.ok) {
    throw new Error(`Не удалось открыть ${ENTRY_PAGE_URL}: HTTP ${res.status}`);
  }
  const html = await res.text();
  const match = html.match(CHUNK_PATH_REGEX);
  if (!match) {
    throw new Error('Не найден путь /_next/static/chunks/app/values/pets/page-...js на странице');
  }
  return new URL(match[0], BASE_URL).toString();
}

/**
 * Извлекает объекты айтемов/питомцев из JS-чанка Next.js.
 * Ищет JSON-подобные объекты, содержащие name и поля значений.
 */
function extractItemsFromChunk(jsCode) {
  const results = [];
  const seenIds = new Set();

  // Ищем объекты, в которых есть "name" и "regularValue"
  let idx = 0;
  while ((idx = jsCode.indexOf('"regularValue"', idx)) !== -1) {
    // Ищем начало объекта '{' левее "regularValue"
    let start = idx;
    let depth = 0;
    while (start > 0) {
      const ch = jsCode[start];
      if (ch === '}') depth++;
      else if (ch === '{') {
        if (depth === 0) break;
        depth--;
      }
      start--;
    }

    if (jsCode[start] === '{') {
      // Ищем конец объекта '}' правее start с учётом строк и скобок
      let end = start;
      let braceDepth = 0;
      let inString = false;
      let escaped = false;

      for (let i = start; i < jsCode.length; i++) {
        const ch = jsCode[i];
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === '\\' && inString) {
          escaped = true;
          continue;
        }
        if (ch === '"') {
          inString = !inString;
          continue;
        }
        if (!inString) {
          if (ch === '{') braceDepth++;
          else if (ch === '}') {
            braceDepth--;
            if (braceDepth === 0) {
              end = i + 1;
              break;
            }
          }
        }
      }

      if (end > start) {
        const candidate = jsCode.slice(start, end);
        try {
          const obj = JSON.parse(candidate);
          if (obj && typeof obj === 'object' && obj.name) {
            const uniqueKey = obj.id ? String(obj.id) : String(obj.name);
            if (!seenIds.has(uniqueKey)) {
              seenIds.add(uniqueKey);
              results.push(obj);
            }
          }
        } catch {
          // Если внутри объекта есть JS-выражения вместо чистого JSON — пропускаем
        }
      }
    }

    idx += '"regularValue"'.length;
  }

  return results;
}

function buildItemEntry(item) {
  const category = item.category ?? null;
  const catCoeff =
    category !== null && Object.prototype.hasOwnProperty.call(CATEGORY_COEFFICIENTS, category)
      ? CATEGORY_COEFFICIENTS[category]
      : 1;

  const factor = MULTIPLIER * catCoeff;

  // Базовые значения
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

  // Для category === 13 используем прямые поля, если они заданы;
  // для остальных категорий — опираемся на доступные значения и множитель.
  const frRaw = item.frValue ?? reg ?? fVal ?? rVal ?? npReg ?? 0;
  const fRaw = fVal ?? reg ?? npReg ?? 0;
  const rRaw = rVal ?? reg ?? npReg ?? 0;
  const noPotRaw = npReg ?? reg ?? 0;

  const nfrRaw = item.nfrValue ?? neon ?? nfVal ?? nrVal ?? npNeon ?? 0;
  const nfRaw = nfVal ?? neon ?? npNeon ?? 0;
  const nrRaw = nrVal ?? neon ?? npNeon ?? 0;
  const nNoPotRaw = npNeon ?? neon ?? 0;

  const mfrRaw = item.mfrValue ?? mega ?? mfVal ?? mrVal ?? npMega ?? 0;
  const mfRaw = mfVal ?? mega ?? npMega ?? 0;
  const mrRaw = mrVal ?? mega ?? npMega ?? 0;
  const mNoPotRaw = npMega ?? mega ?? 0;

  const values = [
    scaleVal(frRaw, factor),     // 0: FR
    scaleVal(fRaw, factor),      // 1: F
    scaleVal(rRaw, factor),      // 2: R
    scaleVal(noPotRaw, factor),  // 3: NoPot
    scaleVal(nfrRaw, factor),    // 4: NFR
    scaleVal(nfRaw, factor),     // 5: NF
    scaleVal(nrRaw, factor),     // 6: NR
    scaleVal(nNoPotRaw, factor), // 7: NNoPot
    scaleVal(mfrRaw, factor),    // 8: MFR
    scaleVal(mfRaw, factor),     // 9: MF
    scaleVal(mrRaw, factor),     // 10: MR
    scaleVal(mNoPotRaw, factor), // 11: MNoPot
  ];

  const demand = {
    FR: item.regularDemand ?? item.npRegularDemand ?? null,
    F: item.fDemand ?? item.regularDemand ?? null,
    R: item.rDemand ?? item.regularDemand ?? null,
    NoPot: item.npRegularDemand ?? item.regularDemand ?? null,
    NFR: item.neonDemand ?? item.npNeonDemand ?? null,
    NF: item.nfDemand ?? item.neonDemand ?? null,
    NR: item.nrDemand ?? item.neonDemand ?? null,
    NNoPot: item.npNeonDemand ?? item.neonDemand ?? null,
    MFR: item.megaDemand ?? item.npMegaDemand ?? null,
    MF: item.mfDemand ?? item.megaDemand ?? null,
    MR: item.mrDemand ?? item.megaDemand ?? null,
    MNoPot: item.npMegaDemand ?? item.megaDemand ?? null,
  };

  return {
    name: String(item.name).trim(),
    category,
    values,
    demand,
  };
}

function formatMatrixJs(matrixObj) {
  const entries = Object.entries(matrixObj).map(([name, entry]) => {
    const valsStr = entry.values.join(', ');
    const demStr = JSON.stringify(entry.demand);
    return `  ${JSON.stringify(name)}: { values: [${valsStr}], demand: ${demStr} }`;
  });
  return `window.amvggMatrix = {\n${entries.join(',\n')}\n};\n`;
}

async function readLastHistoryEntry() {
  try {
    const raw = await fs.readFile(HISTORY_FILE, 'utf8');
    const lines = raw.trim().split('\n').filter(Boolean);
    if (!lines.length) return null;
    return JSON.parse(lines[lines.length - 1]);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

async function main() {
  const chunkUrl = await findPetsChunkUrl();
  console.log(`Найден chunk: ${chunkUrl}`);

  const chunkRes = await fetch(chunkUrl, { headers: HEADERS });
  if (!chunkRes.ok) {
    throw new Error(`Не удалось скачать chunk: HTTP ${chunkRes.status}`);
  }
  const chunkCode = await chunkRes.text();

  const rawItems = extractItemsFromChunk(chunkCode);
  if (!rawItems.length) {
    throw new Error('В chunk не найдено ни одного объекта с данными');
  }
  console.log(`Извлечено записей из chunk: ${rawItems.length}`);

  const matrixObj = {};
  const historyItems = {};

  for (const item of rawItems) {
    const parsed = buildItemEntry(item);
    matrixObj[parsed.name] = {
      values: parsed.values,
      demand: parsed.demand,
    };
    historyItems[parsed.name] = {
      v: parsed.values,
      d: parsed.demand,
    };
  }

  const nextMatrixContent = formatMatrixJs(matrixObj);
  let prevMatrixContent = '';
  try {
    prevMatrixContent = await fs.readFile(MATRIX_FILE, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  if (nextMatrixContent !== prevMatrixContent) {
    await fs.writeFile(MATRIX_FILE, nextMatrixContent, 'utf8');
    console.log('matrix.js обновлён.');
  } else {
    console.log('matrix.js без изменений.');
  }

  const lastHistory = await readLastHistoryEntry();
  const prevHistoryItems =
    lastHistory && typeof lastHistory.items === 'object' ? lastHistory.items : null;

  const dataChanged = JSON.stringify(historyItems) !== JSON.stringify(prevHistoryItems);
  const lastTsMs = lastHistory?.ts ? Date.parse(lastHistory.ts) : NaN;
  const periodicDue =
    !lastHistory ||
    Number.isNaN(lastTsMs) ||
    Date.now() - lastTsMs >= HISTORY_INTERVAL_MS;

  if (dataChanged || periodicDue) {
    const snapshot = {
      ts: new Date().toISOString(),
      source: 'amvgg-chunk',
      slots: SLOT_KEYS,
      items: historyItems,
    };
    await fs.appendFile(HISTORY_FILE, JSON.stringify(snapshot) + '\n', 'utf8');
    console.log(
      `Запись добавлена в history.jsonl (${dataChanged ? 'обнаружены изменения' : 'плановый снимок раз в 6ч'}).`
    );
  } else {
    console.log('history.jsonl не обновлён: изменений нет и 6ч ещё не прошло.');
  }
}

main().catch((err) => {
  console.error('Ошибка:', err);
  process.exit(1);
});
