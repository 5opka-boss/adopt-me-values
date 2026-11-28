// scraper.js
const puppeteer = require('puppeteer');
const fs = require('fs');

// --- КОНФИГУРАЦИЯ ---
const URL = 'https://amvgg.com/values/pets';
const OUTPUT_FILE = 'matrix.json';

// Оптимизированный порядок кликов (12 шагов)
const STATES = [
    { f: true,  r: true,  n: false, m: false, idx: 0 },
    { f: false, r: true,  n: false, m: false, idx: 2 },
    { f: false, r: false, n: false, m: false, idx: 3 },
    { f: true,  r: false, n: false, m: false, idx: 1 },
    { f: true,  r: false, n: true,  m: false, idx: 5 },
    { f: true,  r: true,  n: true,  m: false, idx: 4 },
    { f: false, r: true,  n: true,  m: false, idx: 6 },
    { f: false, r: false, n: true,  m: false, idx: 7 },
    { f: false, r: false, n: false, m: true,  idx: 11 },
    { f: true,  r: false, n: false, m: true,  idx: 9 },
    { f: true,  r: true,  n: false, m: true,  idx: 8 },
    { f: false, r: true,  n: false, m: true,  idx: 10 },
];

const wait = (ms) => new Promise(r => setTimeout(r, ms));

async function main() {
    console.log('Starting AMVGG parser...');
    
    const browser = await puppeteer.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    
    const page = await browser.newPage();
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

    console.log(`Navigating to ${URL}`);
    await page.goto(URL, { waitUntil: 'networkidle2', timeout: 60000 });
    await page.waitForSelector('[data-pet-name]', { timeout: 30000 });
    console.log('Page loaded. Starting data extraction.');

    const matrix = {};
    const processedNames = new Set();
    let emptyScrolls = 0;
    let lastCardCount = 0;

    // Основной цикл
    while (true) {
        const cards = await page.$$('[data-pet-name]');
        let newFound = false;

        for (const card of cards) {
            const name = await page.evaluate(el => {
                const h2 = el.querySelector('h2');
                if (h2) return h2.innerText.trim();
                const dataName = el.getAttribute('data-pet-name');
                return dataName ? dataName.replace(/-/g, ' ') : '';
            }, card);

            // Защита от пустых карточек
            if (!name || name === '') continue; 
            if (processedNames.has(name)) continue;

            processedNames.add(name);
            newFound = true;
            console.log(`Processing: ${name}`);

            const values = Array(12).fill(0);
            for (const st of STATES) {
                await setState(page, card, st);
                const val = await getValue(page, card);
                values[st.idx] = val;
            }
            matrix[name] = values;
            console.log(`Extracted: ${name} -> [${values.join(', ')}]`);
        }

        if (!newFound) {
            emptyScrolls++;
            if (emptyScrolls >= 2) {
                console.log('End of list reached. Stopping.');
                break;
            }
        } else {
            emptyScrolls = 0;
        }

        // === УМНЫЙ СКРОЛЛ (как в консоли) ===
        await page.evaluate(() => {
            const cards = document.querySelectorAll('[data-pet-name]');
            if (!cards.length) return;
            
            let scrollTarget = null;
            let el = cards[0].parentElement;
            
            while (el && el !== document.body) {
                const style = window.getComputedStyle(el);
                if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight) {
                    scrollTarget = el;
                    break;
                }
                el = el.parentElement;
            }

            if (scrollTarget) {
                scrollTarget.scrollBy({ top: scrollTarget.clientHeight * 0.8, behavior: 'instant' });
            } else {
                window.scrollBy({ top: window.innerHeight * 0.8, behavior: 'instant' });
            }
        });

        // Ждём подгрузки
        await wait(1000);
        
        const newCount = (await page.$$('[data-pet-name]')).length;
        if (newCount > lastCardCount) {
            emptyScrolls = 0; 
        }
        lastCardCount = newCount;
    }

    fs.writeFileSync(OUTPUT_FILE, JSON.stringify(matrix, null, 2));
    console.log(`Data saved to ${OUTPUT_FILE}. Total pets: ${Object.keys(matrix).length}`);
    
    await browser.close();
}

// --- ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ---
async function getValue(page, card) {
    return await page.evaluate(el => {
        const label = Array.from(el.querySelectorAll('span')).find(s => s.innerText.trim() === 'Value');
        if (label && label.nextElementSibling) {
            const num = parseFloat(label.nextElementSibling.innerText.replace(',', '.'));
            return isNaN(num) ? 0 : num;
        }
        return 0;
    }, card);
}

async function isActive(page, card, label) {
    return await page.evaluate((el, lbl) => {
        const b = el.querySelector(`button[aria-label="Toggle ${lbl}"]`);
        return b ? !b.className.includes('bg-white/5') : false;
    }, card, label);
}

async function setToggle(page, card, label, want) {
    const active = await isActive(page, card, label);
    if (active !== want) {
        await page.evaluate((el, lbl) => {
            const b = el.querySelector(`button[aria-label="Toggle ${lbl}"]`);
            if (b) b.click();
        }, card, label);
        await wait(80);
    }
}

async function setState(page, card, st) {
    const before = await getValue(page, card);
    await setToggle(page, card, 'Neon', st.n);
    await setToggle(page, card, 'Mega', st.m);
    await setToggle(page, card, 'Fly', st.f);
    await setToggle(page, card, 'Ride', st.r);

    const start = Date.now();
    while (Date.now() - start < 400) {
        const v = await getValue(page, card);
        if (v !== before) break;
        await wait(20);
    }
}

main().catch(err => {
    console.error('Error running scraper:', err);
    process.exit(1);
});
