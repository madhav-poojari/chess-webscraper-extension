// background.js — Service worker: orchestrates the tournament scraping flow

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

// Listen for messages from popup
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'startScraping') {
        startScraping(msg.backendUrl, msg.apiKey, msg.delay || 3);
        sendResponse({ ok: true });
    } else if (msg.action === 'stopScraping') {
        shouldStop = true;
        sendResponse({ ok: true });
    } else if (msg.action === 'getStatus') {
        sendResponse({ running: isRunning, status: currentStatus });
    }
    // Return true for async response support
    return true;
});
