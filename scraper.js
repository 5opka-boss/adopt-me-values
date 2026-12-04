// scraper.js
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

const PAGES = [
  { name: 'pets', url: 'https://amvgg.com/values/pets' },
  { name: 'eggs', url: 'https://amvgg.com/values/eggs' },
  { name: 'petwear', url: 'https://amvgg.com/values/petwear' },
  { name: 'strollers', url: 'https://amvgg.com/values/strollers' },
  { name: 'food', url: 'https://amvgg.com/values/food' },
  { name: 'vehicles', url: 'https://amvgg.com/values/vehicles' },
  { name: 'toys', url: 'https://amvgg.com/values/toys' },
  { name: 'gifts', url: 'https://amvgg.com/values/gifts' },
];

const MATRIX_FILE = path.join(__dirname, 'matrix.js');
const HISTORY_FILE = path.join(__dirname, 'history.jsonl');
const RIDE_POT_MULTIPLIER = 143;
const HISTORY_INTERVAL_MS = 6 * 60 * 60 * 1000; // 4 раза в день (раз в 6 часов)

// [FR, F, R, NoPot, NFR, NF, NR, N, MFR, MF, MR, M]
const STATES = [
  { f: true,  r: true,  n: false, m: false, idx: 0 },  // FR
  { f: false, r: true,  n: false, m: false, idx: 2 },  // R
  { f: false, r: false, n: false, m: false, idx: 3 },  // NoPot
  { f: true,  r: false, n: false, m: false, idx: 1 },  // F
  { f: true,  r: false, n: true,  m: false, idx: 5 },  // NF
  { f: true,  r: true,  n: true,  m: false, idx: 4 },  // NFR
  { f: false, r: true,  n: true,  m: false, idx: 6 },  // NR
  { f: false, r: false, n: true,  m: false, idx: 7 },  // N
  { f: false, r: false, n: false, m: true,  idx: 11 }, // M
  { f: true,  r: false, n: false, m: true,  idx: 9 },  // MF
  { f: true,  r: true,  n: false, m: true,  idx: 8 },  // MFR
  { f: false, r: true,  n: false, m: true,  idx: 10 }, // MR
];

const BLOCKED_RESOURCE_TYPES = new Set([
  'image',
  'media',
  'font',
  'stylesheet',
]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getVisibleKeys(page) {
  return page.evaluate(() => {
    const petCards = Array.from(document.querySelectorAll('[data-pet-name]'));
    if (petCards.length > 0) {
      return petCards.map((card, i) => ({
        key: `pet:${card.getAttribute('data-pet-name') || i}`,
        kind: 'pet',
        attrName: card.getAttribute('data-pet-name') || '',
        index: i,
      }));
    }

    const headings = Array.from(document.querySelectorAll('h2'));
    const items = [];
    const seenEl = new Set();

    for (const h2 of headings) {
      const name = h2.innerText.trim();
      if (!name) continue;

      let card = h2.parentElement;
      while (card && card !== document.body) {
        const hasValue = Array.from(card.querySelectorAll('span')).some(
          (s) => s.innerText.trim() === 'Value'
        );
        if (hasValue) break;
        card = card.parentElement;
      }

      if (card && card !== document.body && !seenEl.has(card)) {
        seenEl.add(card);
        items.push({
          key: `item:${name}`,
          kind: 'item',
          name,
        });
      }
    }

    return items;
  });
}

async function parseCard(page, entry, multiplier) {
  return page.evaluate(
    async ({ entry, states, multiplier }) => {
      const toRidePots = (num) => {
        if (!Number.isFinite(num) || num === 0) return 0;
        return Number((num * multiplier).toFixed(2));
      };

      const readValueFromCard = (card) => {
        const label = Array.from(card.querySelectorAll('span')).find(
          (s) => s.innerText.trim() === 'Value'
        );
        if (label && label.nextElementSibling) {
          const num = parseFloat(
            label.nextElementSibling.innerText.replace(',', '.').trim()
          );
          return Number.isNaN(num) ? 0 : num;
        }
        return 0;
      };

      const readDemandFromCard = (card) => {
        const label = Array.from(card.querySelectorAll('span')).find(
          (s) => s.innerText.trim() === 'Demand'
        );
        if (!label || !label.nextElementSibling) return '';
        return label.nextElementSibling.innerText.replace(/\s+/g, ' ').trim();
      };

      if (entry.kind === 'item') {
        const h2 = Array.from(document.querySelectorAll('h2')).find(
          (el) => el.innerText.trim() === entry.name
        );
        if (!h2) return null;

        let card = h2.parentElement;
        while (card && card !== document.body) {
          const hasValue = Array.from(card.querySelectorAll('span')).some(
            (s) => s.innerText.trim() === 'Value'
          );
          if (hasValue) break;
          card = card.parentElement;
        }
        if (!card || card === document.body) return null;

        const rect = card.getBoundingClientRect();
        if (rect.top < 0 || rect.bottom > window.innerHeight) {
          card.scrollIntoView({ block: 'center', behavior: 'instant' });
        }

        const rawVal = readValueFromCard(card);
        const val = toRidePots(rawVal);
        const demand = readDemandFromCard(card);

        return {
          name: entry.name,
          values: [0, 0, 0, val, 0, 0, 0, 0, 0, 0, 0, 0],
          demand,
        };
      }

      const selector = entry.attrName
        ? `[data-pet-name="${CSS.escape(entry.attrName)}"]`
        : null;
      const card = selector
        ? document.querySelector(selector)
        : document.querySelectorAll('[data-pet-name]')[entry.index];
      if (!card) return null;

      const rect = card.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) {
        card.scrollIntoView({ block: 'center', behavior: 'instant' });
      }

      const h2 = card.querySelector('h2');
      const name = h2 ? h2.innerText.trim() : entry.attrName.replace(/-/g, ' ');
      const demand = readDemandFromCard(card);

      const getToggleBtn = (toggleLabel) =>
        card.querySelector(`button[aria-label="Toggle ${toggleLabel}"]`);

      const isActive = (btn) =>
        btn ? !btn.className.includes('bg-white/5') : false;

      const setToggle = (toggleLabel, want) => {
        const btn = getToggleBtn(toggleLabel);
        if (!btn) return false;
        if (isActive(btn) !== want) {
          btn.click();
          return true;
        }
        return false;
      };

      const waitForValueChange = (oldValue, timeout = 35) =>
        new Promise((resolve) => {
          const immediate = readValueFromCard(card);
          if (immediate !== oldValue) {
            resolve(immediate);
            return;
          }

          let done = false;
          const finish = (val) => {
            if (done) return;
            done = true;
            observer.disconnect();
            clearTimeout(timer);
            resolve(val);
          };

          const observer = new MutationObserver(() => {
            const current = readValueFromCard(card);
            if (current !== oldValue) finish(current);
          });

          observer.observe(card, {
            childList: true,
            subtree: true,
            characterData: true,
          });

          const timer = setTimeout(() => {
            finish(readValueFromCard(card));
          }, timeout);
        });

      const hasToggles = Boolean(
        card.querySelector('button[aria-label^="Toggle "]')
      );

      if (!hasToggles) {
        const baseVal = toRidePots(readValueFromCard(card));
        return {
          name,
          values: [0, 0, 0, baseVal, 0, 0, 0, 0, 0, 0, 0, 0],
          demand,
        };
      }

      const values = Array(12).fill(0);

      for (const st of states) {
        const before = readValueFromCard(card);
        const c1 = setToggle('Neon', st.n);
        const c2 = setToggle('Mega', st.m);
        const c3 = setToggle('Fly', st.f);
        const c4 = setToggle('Ride', st.r);
        const didToggle = c1 || c2 || c3 || c4;

        const currentVal = didToggle
          ? await waitForValueChange(before, 35)
          : before;

        values[st.idx] = toRidePots(currentVal);
      }

      return { name, values, demand };
    },
    { entry, states: STATES, multiplier }
  );
}

async function scrollList(page) {
  await page.evaluate(() => {
    const firstCard =
      document.querySelector('[data-pet-name]') ||
      document.querySelector('h2');
    let scrollTarget = null;
    let el = firstCard?.parentElement || null;

    while (el && el !== document.body) {
      const style = window.getComputedStyle(el);
      if (
        (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
        el.scrollHeight > el.clientHeight
      ) {
        scrollTarget = el;
        break;
      }
      el = el.parentElement;
    }

    if (scrollTarget) {
      scrollTarget.scrollBy({
        top: scrollTarget.clientHeight * 1.2,
        behavior: 'instant',
      });
    } else {
      window.scrollBy({
        top: window.innerHeight * 1.2,
        behavior: 'instant',
      });
    }
  });
}

async function scrapePage(page, pageCfg, matrix, historyItems, processed, lap) {
  const navStart = Date.now();
  console.log(`\n[${pageCfg.name}] Открываю ${pageCfg.url}`);
  await page.goto(pageCfg.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page
    .waitForFunction(
      () =>
        document.querySelectorAll('[data-pet-name]').length > 0 ||
        document.querySelectorAll('h2').length > 0,
      { timeout: 20000 }
    )
    .catch(() => {});
  console.log(
    `  goto ${pageCfg.name}: ${((Date.now() - navStart) / 1000).toFixed(1)}s`
  );

  const parseStart = Date.now();
  let emptyScrolls = 0;
  let parsedInSection = 0;

  while (true) {
    const visibleEntries = await getVisibleKeys(page);
    let foundNew = false;

    for (const entry of visibleEntries) {
      if (!entry.key || processed.has(entry.key)) continue;

      processed.add(entry.key);
      foundNew = true;

      const item = await parseCard(page, entry, RIDE_POT_MULTIPLIER);
      if (item) {
        matrix[item.name] = item.values;
        historyItems[item.name] = {
          v: item.values,
          d: item.demand,
        };
        parsedInSection++;
        console.log(
          `✔ [${pageCfg.name}] ${item.name} (${item.demand || '-'}): [${item.values.join(', ')}]`
        );
      }
    }

    if (!foundNew) {
      emptyScrolls++;
      if (emptyScrolls >= 3) {
        console.log(`[${pageCfg.name}] Новых карточек больше нет.`);
        break;
      }
    } else {
      emptyScrolls = 0;
    }

    await scrollList(page);
    await sleep(150);
  }

  console.log(
    `  parse ${pageCfg.name}: ${((Date.now() - parseStart) / 1000).toFixed(1)}s`
  );
  console.log(`[${pageCfg.name}] Обработано карточек: ${parsedInSection}`);
  if (lap) lap(`done section: ${pageCfg.name}`);
}

function generateMatrix(matrix) {
  const entries = Object.entries(matrix).map(
    ([name, vals]) => `  ${JSON.stringify(name)}: [${vals.join(', ')}]`
  );
  return `window.amvggMatrix = {\n${entries.join(',\n')}\n};\n`;
}

function getLastHistoryEntry(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw) return null;
    const lines = raw.split('\n');
    const lastLine = lines[lines.length - 1];
    const parsed = JSON.parse(lastLine);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function main() {
  const t0 = Date.now();
  const lap = (label) =>
    console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${label}`);

  lap('start');
  const browser = await puppeteer.launch({
    headless: 'new',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--blink-settings=imagesEnabled=false',
    ],
  });
  lap('browser launched');

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    lap('page created');

    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (BLOCKED_RESOURCE_TYPES.has(req.resourceType())) {
        req.abort();
      } else {
        req.continue();
      }
    });

    const matrix = {};
    const historyItems = {};
    const processed = new Set();

    for (const pageCfg of PAGES) {
      await scrapePage(page, pageCfg, matrix, historyItems, processed, lap);
    }
    lap('all sections scraped');

    const newMatrix = generateMatrix(matrix);
    let oldMatrix = '';
    try {
      oldMatrix = fs.readFileSync(MATRIX_FILE, 'utf8');
    } catch {}

    const lastEntry = getLastHistoryEntry(HISTORY_FILE);
    const prevItems =
      lastEntry && typeof lastEntry.items === 'object' ? lastEntry.items : null;

    const matrixChanged = newMatrix !== oldMatrix;
    const dataChanged =
      JSON.stringify(historyItems) !== JSON.stringify(prevItems);

    const lastTsMs = lastEntry?.ts ? Date.parse(lastEntry.ts) : NaN;
    const periodicDue =
      !lastEntry ||
      Number.isNaN(lastTsMs) ||
      Date.now() - lastTsMs >= HISTORY_INTERVAL_MS;

    if (matrixChanged) {
      fs.writeFileSync(MATRIX_FILE, newMatrix, 'utf8');
      console.log('matrix.js обновлён.');
    } else {
      console.log('matrix.js без изменений.');
    }

    if (dataChanged || periodicDue) {
      const snapshot = {
        ts: new Date().toISOString(),
        source: 'amvgg',
        items: historyItems,
      };
      fs.appendFileSync(HISTORY_FILE, JSON.stringify(snapshot) + '\n', 'utf8');
      console.log(
        `Добавлен снимок в history.jsonl (${dataChanged ? 'изменение данных' : 'плановый снимок раз в 6ч'}).`
      );
    } else {
      console.log('Снимок в history.jsonl не нужен: изменений нет и 6ч ещё не прошло.');
    }

    lap(`all done! Всего записей: ${Object.keys(matrix).length}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('Ошибка выполнения парсера:', err);
  process.exit(1);
});
