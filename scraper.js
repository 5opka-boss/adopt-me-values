// scraper.js
const fs = require('fs');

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

const OUTPUT_FILE = 'matrix.js';

// 1 Ride Pot = 0.007 Baseless. 
// Значит, чтобы получить Ride Pots, делим на 0.007.
const BASELESS_PER_RIDE_POT = 0.007; 

async function main() {
    console.log('=== START FAST PARSER ===');
    const matrix = {};

    for (const page of PAGES) {
        console.log(`\nFetching ${page.url}...`);
        try {
            const res = await fetch(page.url);
            const html = await res.text();
            
            // Выковыриваем данные Next.js
            const parts = html.match(/self\.__next_f\.push\(\[1,"(.*?)"\]\)/g) || [];
            let fullData = '';
            for (const part of parts) {
                const match = part.match(/self\.__next_f\.push\(\[1,"(.*?)"\]\)/);
                if (match) {
                    try { fullData += JSON.parse(`"${match[1]}"`); } catch(e) {}
                }
            }

            let searchIndex = 0;
            let foundItems = 0;

            while (true) {
                const startIndex = fullData.indexOf('[{"', searchIndex);
                if (startIndex === -1) break;

                let bracketCount = 0;
                let endIndex = -1;
                let inString = false;
                let escape = false;

                for (let i = startIndex; i < fullData.length; i++) {
                    const char = fullData[i];
                    if (escape) { escape = false; continue; }
                    if (char === '\\') { escape = true; continue; }
                    if (char === '"') { inString = !inString; continue; }
                    if (!inString) {
                        if (char === '[') bracketCount++;
                        if (char === ']') {
                            bracketCount--;
                            if (bracketCount === 0) {
                                endIndex = i;
                                break;
                            }
                        }
                    }
                }

                if (endIndex === -1) break;

                const jsonString = fullData.slice(startIndex, endIndex + 1);
                try {
                    const items = JSON.parse(jsonString);
                    if (Array.isArray(items) && items.length > 0 && items[0].name) {
                        for (const item of items) {
                            const name = item.name;
                            if (!name) continue;

                            // Конвертим базелесс в райдпоты
                                                       // Конвертим базелесс в райдпоты
                            const getVal = (key) => {
                                const raw = parseFloat(item[key] || 0);
                                if (raw === 0) return 0;
                                // Умножаем на 143, как это делает сам сайт
                                return (raw * 143).toFixed(2);
                            };

                            if (item.neonValue !== undefined) {
                                // Это пет
                                const values = [
                                    getVal('regularValue'),    // FR
                                    getVal('fValue'),          // F
                                    getVal('rValue'),          // R
                                    getVal('npRegularValue'),  // No Pot
                                    getVal('neonValue'),       // NFR
                                    getVal('nfValue'),         // NF
                                    getVal('nrValue'),         // NR
                                    getVal('npNeonValue'),     // N
                                    getVal('megaValue'),       // MFR
                                    getVal('mfValue'),         // MF
                                    getVal('mrValue'),         // MR
                                    getVal('npMegaValue')      // M
                                ];
                                matrix[name] = values;
                            } else {
                                // Это шмотка
                                const v = getVal('regularValue') || getVal('value') || 0;
                                const values = [0, 0, 0, v, 0, 0, 0, 0, 0, 0, 0, 0];
                                matrix[name] = values;
                            }
                            foundItems++;
                        }
                    }
                } catch (e) {}
                searchIndex = endIndex + 1;
            }
            console.log(`Saved ${foundItems} items from ${page.name}`);
            
        } catch (e) {
            console.error(`Error fetching ${page.name}:`, e.message);
        }
    }

    const lines = Object.entries(matrix).map(([name, vals]) => {
        return `  "${name}": [${vals.join(', ')}]`;
    });
    const content = 'window.amvggMatrix = {\n' + lines.join(',\n') + '\n};\n';
    fs.writeFileSync(OUTPUT_FILE, content);
    
    console.log(`\n=== ALL DONE ===`);
    console.log(`Total items saved: ${Object.keys(matrix).length}`);
}

main();
