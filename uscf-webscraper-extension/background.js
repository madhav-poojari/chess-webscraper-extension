// background.js — Service worker: orchestrates the tournament and rating scraping flow

let isRunning = false;
let shouldStop = false;
let currentStatus = 'Idle';

// Build the uschess.org URL for a given zipcode and distance
function buildUSChessURL(zipcode, distance) {
    const params = new URLSearchParams({
        'combine': '',
        'field_event_address_administrative_area': 'All',
        'field_online_event_value': 'All',
        'field_geofield_proximity[value]': String(distance),
        'field_geofield_proximity[source_configuration][origin_address]': zipcode + ' ',
        'field_fide_rated_value': '0',
    });
    return `https://new.uschess.org/upcoming-tournaments?${params.toString()}`;
}

// Broadcast message to popup (if open)
function broadcast(msg) {
    chrome.runtime.sendMessage(msg).catch(() => { });
}

function log(text, level = 'info') {
    console.log(`[scraper] ${text}`);
    broadcast({ type: 'scraperLog', text, level });
}

function setStatus(text) {
    currentStatus = text;
    broadcast({ type: 'scraperStatus', text });
}

// Fetch zipcodes (with distances) from the backend
async function fetchZipcodes(backendUrl, apiKey) {
    const res = await fetch(`${backendUrl}/scraper/zipcodes`, {
        method: 'GET',
        headers: {
            'X-Scraper-Key': apiKey,
            'Content-Type': 'application/json',
        },
    });
    if (!res.ok) {
        throw new Error(`Failed to fetch zipcodes: ${res.status} ${res.statusText}`);
    }
    const body = await res.json();
    if (!body.success) {
        throw new Error(`Backend error: ${body.message}`);
    }
    // Returns [{zipcode, distance, last_scraped}, ...]
    return body.data || [];
}

// POST tournament data to backend (includes distance)
async function submitTournaments(backendUrl, apiKey, zipcode, distance, tournaments) {
    const res = await fetch(`${backendUrl}/scraper/tournaments`, {
        method: 'POST',
        headers: {
            'X-Scraper-Key': apiKey,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ zipcode, distance, tournaments }),
    });
    if (!res.ok) {
        throw new Error(`Failed to submit tournaments: ${res.status} ${res.statusText}`);
    }
    const body = await res.json();
    if (!body.success) {
        throw new Error(`Backend error: ${body.message}`);
    }
    return body.data;
}

// Sleep helper
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// Randomize delay: base × (0.5 to 1.5)
function jitterDelay(baseSec) {
    const factor = 0.5 + Math.random(); // 0.5 – 1.5
    return Math.round(baseSec * factor * 10) / 10; // 1 decimal place
}

// Scrape one (zipcode, distance): open tab, wait for content script, get data
function scrapeZipcode(zipcode, distance) {
    return new Promise((resolve, reject) => {
        const url = buildUSChessURL(zipcode, distance);
        let tabId = null;
        let timeoutHandle = null;

        // Listener for content script messages
        function onMessage(msg, sender) {
            if (msg.action !== 'tournamentData' || !sender.tab || sender.tab.id !== tabId) {
                return;
            }
            // Clean up
            chrome.runtime.onMessage.removeListener(onMessage);
            clearTimeout(timeoutHandle);

            // Close the tab
            chrome.tabs.remove(tabId).catch(() => { });

            if (msg.error) {
                reject(new Error(msg.error));
            } else {
                resolve(msg.tournaments || []);
            }
        }

        chrome.runtime.onMessage.addListener(onMessage);

        // Open the tab
        chrome.tabs.create({ url, active: false }, (tab) => {
            tabId = tab.id;

            // Timeout after 60 seconds — Cloudflare + page load
            timeoutHandle = setTimeout(() => {
                chrome.runtime.onMessage.removeListener(onMessage);
                chrome.tabs.remove(tabId).catch(() => { });
                reject(new Error(`Timeout scraping zipcode ${zipcode} at ${distance}mi`));
            }, 60000);
        });
    });
}

// Main scraping loop — iterates over (zipcode, distance) pairs from backend
async function startScraping(backendUrl, apiKey, delaySec) {
    if (isRunning) return;

    isRunning = true;
    shouldStop = false;

    try {
        setStatus('Fetching zipcodes...');
        log('Fetching zipcode-distance pairs from backend...');

        const entries = await fetchZipcodes(backendUrl, apiKey);

        if (!entries || entries.length === 0) {
            log('No entries to scrape', 'success');
            setStatus('No zipcodes need scraping');
            return;
        }

        log(`Found ${entries.length} (zipcode, distance) pairs to scrape`, 'info');

        for (let i = 0; i < entries.length; i++) {
            if (shouldStop) {
                log('Stopped by user', 'info');
                setStatus('Stopped');
                break;
            }

            const { zipcode, distance } = entries[i];
            setStatus(`Scraping ${i + 1}/${entries.length}: ${zipcode} @ ${distance}mi`);
            log(`Scraping zipcode: ${zipcode} @ ${distance}mi (${i + 1}/${entries.length})`);

            try {
                const tournaments = await scrapeZipcode(zipcode, distance);
                log(`  Found ${tournaments.length} tournaments for ${zipcode} @ ${distance}mi`, 'success');

                // Submit to backend
                setStatus(`Saving ${zipcode} @ ${distance}mi...`);
                await submitTournaments(backendUrl, apiKey, zipcode, distance, tournaments);
                log(`  Saved to backend ✓`, 'success');
            } catch (err) {
                log(`  Error for ${zipcode} @ ${distance}mi: ${err.message}`, 'error');
                // Continue with next entry even on error
            }

            // Randomized delay between scrapes (unless last one or stopped)
            if (i < entries.length - 1 && !shouldStop) {
                const wait = jitterDelay(delaySec);
                log(`  Waiting ${wait}s before next...`, 'info');
                setStatus(`Waiting ${wait}s before next...`);
                await sleep(wait * 1000);
            }
        }

        if (!shouldStop) {
            const msg = `Done! Scraped ${entries.length} entries`;
            log(msg, 'success');
            setStatus(msg);
        }
    } catch (err) {
        log(`Fatal error: ${err.message}`, 'error');
        setStatus(`Error: ${err.message}`);
    } finally {
        isRunning = false;
        broadcast({ type: 'scraperDone', text: currentStatus });
    }
}

// ============================================================
// USCF RATING SCRAPER — Scrapes student rating history
// ============================================================

let ratingIsRunning = false;
let ratingShouldStop = false;
let ratingCurrentStatus = 'Idle';

function ratingLog(text, level = 'info') {
    console.log(`[rating-scraper] ${text}`);
    broadcast({ type: 'ratingLog', text, level });
}

function setRatingStatus(text) {
    ratingCurrentStatus = text;
    broadcast({ type: 'ratingStatus', text });
}

// Wait for a tab to finish loading (status === "complete").
function waitForTabLoad(tabId) {
    return new Promise((resolve) => {
        function listener(updatedTabId, changeInfo) {
            if (updatedTabId === tabId && changeInfo.status === 'complete') {
                chrome.tabs.onUpdated.removeListener(listener);
                resolve();
            }
        }
        chrome.tabs.onUpdated.addListener(listener);
    });
}

// Wait for Cloudflare challenge to clear on a tab.
// Polls the page title — Cloudflare shows "Just a moment..." during the challenge.
async function waitForCloudflare(tabId, maxWaitMs = 30000) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
        try {
            const [result] = await chrome.scripting.executeScript({
                target: { tabId },
                func: () => document.title,
            });
            const title = result?.result || '';
            if (!title.includes('Just a moment') && !title.includes('Checking') && title.length > 0) {
                return true;
            }
        } catch {
            // Tab might not be ready yet
        }
        await sleep(1500);
    }
    return false;
}

// Navigate a tab to a URL, inject scraper.js, and parse the page in-tab.
// Returns { records, hasData } from the tab context where DOMParser is available.
async function fetchAndParseViaTab(tabId, url) {
    await chrome.tabs.update(tabId, { url });
    await waitForTabLoad(tabId);
    // Small extra delay for page to fully render
    await sleep(500);

    // Inject scraper.js into the tab (provides parseUSCFPage and hasDataRows)
    await chrome.scripting.executeScript({
        target: { tabId },
        files: ['scraper.js'],
    });

    // Execute parsing inside the tab where DOMParser is available
    const [result] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
            const html = document.body.parentElement.outerHTML;
            return {
                records: parseUSCFPage(html),
                hasData: hasDataRows(html),
            };
        },
    });

    return result?.result || { records: [], hasData: false };
}

// Random delay between 3–8 seconds
function ratingRandomDelay() {
    const min = 3000;
    const max = 8000;
    const ms = Math.floor(Math.random() * (max - min + 1)) + min;
    return sleep(ms);
}

// Scrape all USCF tournament history pages for a given USCF ID using a real tab.
async function scrapeUSCFHistory(tabId, uscfId) {
    const allRecords = [];
    let page = 1;

    while (true) {
        if (ratingShouldStop) break;

        const url = `https://www.uschess.org/msa/MbrDtlTnmtHst.php?${uscfId}.${page}`;
        ratingLog(`  Fetching page ${page}...`);

        let parsed;
        try {
            parsed = await fetchAndParseViaTab(tabId, url);
        } catch (err) {
            ratingLog(`  Error loading page ${page}: ${err.message}`, 'error');
            break;
        }

        if (!parsed.hasData) {
            ratingLog(`  No more data on page ${page}, done`);
            break;
        }

        ratingLog(`  Page ${page}: found ${parsed.records.length} classical records`, 'success');
        allRecords.push(...parsed.records);

        page++;
        await ratingRandomDelay();
    }

    return allRecords;
}

// Main USCF rating scraping flow
async function startRatingScraping(backendUrl, apiKey) {
    if (ratingIsRunning) return;

    ratingIsRunning = true;
    ratingShouldStop = false;

    let scrapeTab = null;

    try {
        setRatingStatus('Fetching student list...');
        ratingLog('Starting USCF scrape...');
        ratingLog('Fetching students from backend...');

        const studentsRes = await fetch(`${backendUrl}/scraper/uscf/students`, {
            headers: { 'X-Scraper-Key': apiKey },
        });

        if (!studentsRes.ok) {
            const errText = await studentsRes.text();
            throw new Error(`Failed to fetch students: HTTP ${studentsRes.status} — ${errText}`);
        }

        const studentsData = await studentsRes.json();
        const students = studentsData.data || [];

        if (students.length === 0) {
            ratingLog('No students found. Done.', 'success');
            setRatingStatus('No students with USCF IDs found');
            return;
        }

        ratingLog(`Found ${students.length} student(s) with USCF IDs`);

        // Open a tab to USCF site and clear Cloudflare challenge
        setRatingStatus('Opening USCF page for Cloudflare clearance...');
        ratingLog('Opening USCF tab for Cloudflare challenge...');

        scrapeTab = await chrome.tabs.create({
            url: 'https://www.uschess.org/msa/MbrDtlMain.php',
            active: false,
        });

        await waitForTabLoad(scrapeTab.id);
        const cleared = await waitForCloudflare(scrapeTab.id);

        if (!cleared) {
            ratingLog('Cloudflare challenge may not have cleared. Continuing anyway...', 'info');
        } else {
            ratingLog('Cloudflare challenge cleared ✓', 'success');
        }

        setRatingStatus(`Scraping 0/${students.length} students...`);

        let totalInserted = 0;
        let totalSkipped = 0;

        // Scrape each student using the tab
        for (let i = 0; i < students.length; i++) {
            if (ratingShouldStop) {
                ratingLog('Stopped by user', 'info');
                setRatingStatus('Stopped');
                break;
            }

            const student = students[i];
            const progress = `${i + 1}/${students.length}`;
            setRatingStatus(`Scraping ${progress}: USCF ID ${student.uscf_id}...`);
            ratingLog(`[${progress}] Scraping USCF ID: ${student.uscf_id} (user: ${student.user_id})`);

            const records = await scrapeUSCFHistory(scrapeTab.id, student.uscf_id);
            ratingLog(`  Total scraped: ${records.length} records`);

            if (records.length === 0) {
                ratingLog(`  No classical rating records found, skipping upload`, 'info');
                continue;
            }

            // Upload to backend
            ratingLog(`  Uploading ${records.length} records to backend...`);
            try {
                const uploadRes = await fetch(`${backendUrl}/scraper/uscf/upload`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-Scraper-Key': apiKey,
                    },
                    body: JSON.stringify({
                        user_id: student.user_id,
                        records: records,
                    }),
                });

                if (!uploadRes.ok) {
                    const errText = await uploadRes.text();
                    ratingLog(`  ✗ Upload failed: HTTP ${uploadRes.status} — ${errText}`, 'error');
                    continue;
                }

                const uploadData = await uploadRes.json();
                const result = uploadData.data || {};
                totalInserted += result.inserted || 0;
                totalSkipped += result.skipped || 0;
                ratingLog(`  ✓ Inserted: ${result.inserted}, Skipped: ${result.skipped}`, 'success');
            } catch (uploadErr) {
                ratingLog(`  ✗ Upload error: ${uploadErr.message}`, 'error');
            }
        }

        if (!ratingShouldStop) {
            const msg = `Done! Inserted: ${totalInserted}, Skipped: ${totalSkipped}`;
            ratingLog(msg, 'success');
            setRatingStatus(msg);
        }
    } catch (err) {
        ratingLog(`Fatal error: ${err.message}`, 'error');
        setRatingStatus(`Error: ${err.message}`);
    } finally {
        // Close the scrape tab
        if (scrapeTab) {
            try { await chrome.tabs.remove(scrapeTab.id); } catch {}
        }
        ratingIsRunning = false;
        broadcast({ type: 'ratingDone', text: ratingCurrentStatus });
    }
}

// ============================================================
// MESSAGE LISTENER — handles both scrapers
// ============================================================

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    // Tournament scraper actions
    if (msg.action === 'startScraping') {
        startScraping(msg.backendUrl, msg.apiKey, msg.delay || 3);
        sendResponse({ ok: true });
    } else if (msg.action === 'stopScraping') {
        shouldStop = true;
        sendResponse({ ok: true });
    } else if (msg.action === 'getStatus') {
        sendResponse({ running: isRunning, status: currentStatus });
    }
    // USCF rating scraper actions
    else if (msg.action === 'startRatingScraping') {
        startRatingScraping(msg.backendUrl, msg.apiKey);
        sendResponse({ ok: true });
    } else if (msg.action === 'stopRatingScraping') {
        ratingShouldStop = true;
        sendResponse({ ok: true });
    } else if (msg.action === 'getRatingStatus') {
        sendResponse({ running: ratingIsRunning, status: ratingCurrentStatus });
    }
    // Return true for async response support
    return true;
});
