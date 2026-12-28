import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';

const INPUT = path.resolve('history.jsonl');
const OUT_DIR = path.resolve('history');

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

function packDemand(d) {
  if (!d || typeof d !== 'object') return '------------';
  const chars = [];
  for (const slot of SLOT_ORDER) {
    const val = d[slot];
    if (val == null) chars.push('-');
    else if (DEM_PACK[val]) chars.push(DEM_PACK[val]);
    else return d; // нестандартное значение — оставляем как есть
  }
  return chars.join('');
}

function packItems(items) {
  const out = {};
  for (const [name, entry] of Object.entries(items || {})) {
    if (!entry || typeof entry !== 'object') continue;
    out[name] = { v: entry.v || [], d: packDemand(entry.d) };
  }
  return out;
}

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  await fsp.mkdir(OUT_DIR, { recursive: true });

  const rl = readline.createInterface({
    input: fs.createReadStream(INPUT, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  const streams = new Map();
  let curMonth = null;
  let prevState = null;
  let inLines = 0;
  let outLines = 0;
  let skipped = 0;

  function getStream(month) {
    if (!streams.has(month)) {
      const file = path.join(OUT_DIR, `${month}.jsonl`);
      streams.set(month, fs.createWriteStream(file, { encoding: 'utf8' }));
    }
    return streams.get(month);
  }

  for await (const line of rl) {
    const t = line.trim();
    if (!t) continue;
    inLines++;

    let obj;
    try { obj = JSON.parse(t); } catch { continue; }
    if (!obj.ts || !obj.items) continue;

    const month = String(obj.ts).slice(0, 7); // YYYY-MM
    const packed = packItems(obj.items);
    const out = getStream(month);

    if (month !== curMonth || !prevState) {
      curMonth = month;
      prevState = packed;
      out.write(JSON.stringify({
        type: 'full',
        ts: obj.ts,
        source: obj.source || 'amvgg',
        slots: SLOT_ORDER,
        items: packed,
      }) + '\n');
      outLines++;
      continue;
    }

    const changes = {};
    for (const [name, cur] of Object.entries(packed)) {
      const prev = prevState[name];
      if (!prev || !eq(cur.v, prev.v) || !eq(cur.d, prev.d)) {
        changes[name] = cur;
      }
    }

    const removed = [];
    for (const name of Object.keys(prevState)) {
      if (!(name in packed)) removed.push(name);
    }

    if (!Object.keys(changes).length && !removed.length) {
      skipped++;
      continue;
    }

    prevState = packed;
    const delta = { type: 'delta', ts: obj.ts, changes };
    if (removed.length) delta.removed = removed;
    out.write(JSON.stringify(delta) + '\n');
    outLines++;
  }

  for (const s of streams.values()) {
    await new Promise((res) => s.end(res));
  }

  const inStat = await fsp.stat(INPUT);
  let outBytes = 0;
  for (const month of streams.keys()) {
    const st = await fsp.stat(path.join(OUT_DIR, `${month}.jsonl`));
    outBytes += st.size;
  }

  console.log(`Строк прочитано: ${inLines}, записано: ${outLines}, пропущено дублей: ${skipped}`);
  console.log(`Было: ${(inStat.size / 1024 / 1024).toFixed(2)} МБ -> стало: ${(outBytes / 1024 / 1024).toFixed(2)} МБ`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
