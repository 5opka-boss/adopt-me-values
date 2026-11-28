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

const OUTPUT_FILE = path.join(__dirname, 'matrix.js');
const RIDE_POT_MULTIPLIER = 143;

// Итоговый порядок индексов в массиве:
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

// Собираем ключи видимых карточек: для петов — data-pet-name, для предметов — текст h2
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

    // Карточки предметов: ищем контейнеры, внутри которых есть h2 и span "Value"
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
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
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
        return {
          name: entry.name,
          values: [0, 0, 0, val, 0, 0, 0, 0, 0, 0, 0, 0],
        };
      }

      // Карточка питомца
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

      const isActive = (toggleLabel) => {
        const btn = card.querySelector(
          `button[aria-label="Toggle ${toggleLabel}"]`
        );
        return btn ? !btn.className.includes('bg-white/5') : false;
      };

      const setToggle = async (toggleLabel, want) => {
        const btn = card.querySelector(
          `button[aria-label="Toggle ${toggleLabel}"]`
        );
        if (!btn) return;
        if (isActive(toggleLabel) !== want) {
          btn.click();
          await wait(8);
        }
      };

      const waitForValueChange = async (oldValue, timeout = 75) => {
        const start = performance.now();
        while (performance.now() - start < timeout) {
          const current = readValueFromCard(card);
          if (current !== oldValue) return current;
          await wait(8);
        }
        return readValueFromCard(card);
      };

      const hasToggles = Boolean(
        card.querySelector('button[aria-label^="Toggle "]')
      );

      if (!hasToggles) {
        const baseVal = toRidePots(readValueFromCard(card));
        return {
          name,
          values: [0, 0, 0, baseVal, 0, 0, 0, 0, 0, 0, 0, 0],
        };
      }

      const values = Array(12).fill(0);

      for (const st of states) {
        const before = readValueFromCard(card);
        await setToggle('Neon', st.n);
        await setToggle('Mega', st.m);
        await setToggle('Fly', st.f);
        await setToggle('Ride', st.r);

        await wait(5);
        await waitForValueChange(before, 75);
        values[st.idx] = toRidePots(readValueFromCard(card));
      }

      return { name, values };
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

async function scrapePage(page, pageCfg, matrix, processed) {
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
        parsedInSection++;
        console.log(`✔ [${pageCfg.name}] ${item.name}: [${item.values.join(', ')}]`);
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

  console.log(`[${pageCfg.name}] Обработано карточек: ${parsedInSection}`);
}

function saveMatrix(filePath, matrix) {
  const entries = Object.entries(matrix).map(
    ([name, vals]) => `  ${JSON.stringify(name)}: [${vals.join(', ')}]`
  );
  const content = `window.amvggMatrix = {\n${entries.join(',\n')}\n};\n`;
  fs.writeFileSync(filePath, content, 'utf8');
}

async function main() {
  const startedAt = Date.now();
  const browser = await puppeteer.launch({
    headless: 'new',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--blink-settings=imagesEnabled=false',
    ],
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });

    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (BLOCKED_RESOURCE_TYPES.has(req.resourceType())) {
        req.abort();
      } else {
        req.continue();
      }
    });

    const matrix = {};
    const processed = new Set();

    for (const pageCfg of PAGES) {
      await scrapePage(page, pageCfg, matrix, processed);
    }

    saveMatrix(OUTPUT_FILE, matrix);
    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `\nГотово за ${elapsedSec}с! Всего записей в ${path.basename(OUTPUT_FILE)}: ${Object.keys(matrix).length}`
    );
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('Ошибка выполнения парсера:', err);
  process.exit(1);
});
