// popup.js — Unified popup for Tournament + USCF Rating scrapers
// Tournament scraper: communicates with background.js via messages
// USCF rating scraper: runs directly in popup (uses chrome.scripting API)

const $ = (sel) => document.querySelector(sel);

// ============================================================
// Shared Settings Elements
// ============================================================
const backendUrlEl = $('#backendUrl');
const apiKeyEl = $('#apiKey');
const saveBtnEl = $('#saveBtn');

// ============================================================
// Tournament Scraper Elements
// ============================================================
const delayEl = $('#delay');
const startBtnEl = $('#startBtn');
const stopBtnEl = $('#stopBtn');
const tournamentStatusEl = $('#tournamentStatus');
const tournamentLogEl = $('#tournamentLog');

// ============================================================
// USCF Rating Scraper Elements
// ============================================================
const scrapeBtnEl = $('#scrapeBtn');
const ratingStatusEl = $('#ratingStatus');
const ratingLogContainerEl = $('#ratingLogContainer');
const ratingLogEl = $('#ratingLog');

// ============================================================
// Tab Switching
// ============================================================
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    // Deactivate all tabs and panels
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));

    // Activate clicked tab and its panel
    btn.classList.add('active');
    const panel = $(`#tab-${btn.dataset.tab}`);
    if (panel) panel.classList.add('active');
  });
});

// ============================================================
// Settings — Load & Save
// ============================================================
chrome.storage.local.get(['backendUrl', 'apiKey', 'delay'], (data) => {
  if (data.backendUrl) backendUrlEl.value = data.backendUrl;
  if (data.apiKey) apiKeyEl.value = data.apiKey;
  if (data.delay) delayEl.value = data.delay;
});

saveBtnEl.addEventListener('click', () => {
  const settings = {
    backendUrl: backendUrlEl.value.trim().replace(/\/+$/, ''),
    apiKey: apiKeyEl.value.trim(),
    delay: parseInt(delayEl.value, 10) || 3,
  };
  chrome.storage.local.set(settings, () => {
    setTournamentStatus('Settings saved ✓');
  });
});

// ============================================================
// Tournament Scraper — Controls (talks to background.js)
// ============================================================

startBtnEl.addEventListener('click', () => {
  const backendUrl = backendUrlEl.value.trim().replace(/\/+$/, '');
  const apiKey = apiKeyEl.value.trim();
  const delay = parseInt(delayEl.value, 10) || 3;

  if (!backendUrl || !apiKey) {
    setTournamentStatus('⚠ Please enter Backend URL and API Key');
    return;
  }

  // Save settings first
  chrome.storage.local.set({ backendUrl, apiKey, delay });

  // Send start message to background
  chrome.runtime.sendMessage({ action: 'startScraping', backendUrl, apiKey, delay });
  startBtnEl.disabled = true;
  stopBtnEl.disabled = false;
  setTournamentStatus('Starting...');
  clearTournamentLog();
});

stopBtnEl.addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'stopScraping' });
  startBtnEl.disabled = false;
  stopBtnEl.disabled = true;
  setTournamentStatus('Stopping...');
});

// Listen for status updates from background (tournament scraper)
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'scraperStatus') {
    setTournamentStatus(msg.text);
  }
  if (msg.type === 'scraperLog') {
    appendTournamentLog(msg.text, msg.level || 'info');
  }
  if (msg.type === 'scraperDone') {
    startBtnEl.disabled = false;
    stopBtnEl.disabled = true;
    setTournamentStatus(msg.text || 'Done');
  }
});

// Check if tournament scraping is already running
chrome.runtime.sendMessage({ action: 'getStatus' }, (response) => {
  if (response && response.running) {
    startBtnEl.disabled = true;
    stopBtnEl.disabled = false;
    setTournamentStatus(response.status || 'Scraping in progress...');
  }
});

function setTournamentStatus(text) {
  tournamentStatusEl.textContent = text;
}

function appendTournamentLog(text, level) {
  const entry = document.createElement('div');
  entry.className = 'entry ' + level;
  const now = new Date().toLocaleTimeString();
  entry.textContent = `[${now}] ${text}`;
  tournamentLogEl.appendChild(entry);
  tournamentLogEl.scrollTop = tournamentLogEl.scrollHeight;
}

function clearTournamentLog() {
  tournamentLogEl.innerHTML = '';
}

// ============================================================
// USCF Rating Scraper — Runs directly in popup
// (Logic preserved from uscf-scraper-extension/popup/popup.js)
// ============================================================

function showRatingStatus(msg, type = 'info') {
  ratingStatusEl.textContent = msg;
  ratingStatusEl.className = `status ${type}`;
  ratingStatusEl.classList.remove('hidden');
}

function addRatingLog(msg, type = '') {
  ratingLogContainerEl.classList.remove('hidden');
  const entry = document.createElement('div');
  entry.className = `log-entry ${type}`;
  entry.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
  ratingLogEl.appendChild(entry);
  ratingLogEl.scrollTop = ratingLogEl.scrollHeight;
}

function randomDelay() {
  const min = 3000;
  const max = 8000;
  const ms = Math.floor(Math.random() * (max - min + 1)) + min;
  return new Promise((resolve) => setTimeout(resolve, ms));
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
// Returns when the title changes to something else, or after maxWait.
async function waitForCloudflare(tabId, maxWaitMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    try {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => document.title,
      });
      const title = result?.result || '';
      // Cloudflare challenge page titles
      if (!title.includes('Just a moment') && !title.includes('Checking') && title.length > 0) {
        return true; // Challenge cleared
      }
    } catch {
      // Tab might not be ready yet
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false; // Timed out
}

/**
 * Navigate a tab to a URL and read the page HTML via scripting API.
 */
async function fetchPageViaTab(tabId, url) {
  await chrome.tabs.update(tabId, { url });
  await waitForTabLoad(tabId);
  // Small extra delay for page to fully render
  await new Promise((r) => setTimeout(r, 500));

  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => document.body.parentElement.outerHTML,
  });

  return result?.result || '';
}

/**
 * Scrape all USCF tournament history pages for a given USCF ID using a real tab.
 */
async function scrapeUSCFHistory(tabId, uscfId) {
  const allRecords = [];
  let page = 1;

  while (true) {
    const url = `https://www.uschess.org/msa/MbrDtlTnmtHst.php?${uscfId}.${page}`;
    addRatingLog(`  Fetching page ${page}...`);

    let html;
    try {
      html = await fetchPageViaTab(tabId, url);
    } catch (err) {
      addRatingLog(`  Error loading page ${page}: ${err.message}`, 'err');
      break;
    }

    if (!html || !hasDataRows(html)) {
      addRatingLog(`  No more data on page ${page}, done`);
      break;
    }

    const pageRecords = parseUSCFPage(html);
    addRatingLog(`  Page ${page}: found ${pageRecords.length} classical records`);
    allRecords.push(...pageRecords);

    page++;
    await randomDelay();
  }

  return allRecords;
}

// ---- USCF Main scrape flow ----

scrapeBtnEl.addEventListener('click', async () => {
  const backendUrl = backendUrlEl.value.trim().replace(/\/+$/, '');
  const apiKey = apiKeyEl.value.trim();

  if (!backendUrl) {
    showRatingStatus('Backend URL is required', 'error');
    return;
  }
  if (!apiKey) {
    showRatingStatus('Scraper API Key is required', 'error');
    return;
  }

  chrome.storage.local.set({ backendUrl, apiKey });

  scrapeBtnEl.disabled = true;
  ratingLogEl.innerHTML = '';
  ratingLogContainerEl.classList.remove('hidden');

  let scrapeTab = null;

  try {
    // Step 1: Get students with USCF IDs
    showRatingStatus('Fetching student list...', 'info');
    addRatingLog('Starting USCF scrape...');
    addRatingLog('Fetching students from backend...');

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
      showRatingStatus('No students with USCF IDs found', 'info');
      addRatingLog('No students found. Done.', 'skip');
      scrapeBtnEl.disabled = false;
      return;
    }

    addRatingLog(`Found ${students.length} student(s) with USCF IDs`);

    // Step 2: Open a tab to USCF site and clear Cloudflare challenge
    showRatingStatus('Opening USCF page for Cloudflare clearance...', 'info');
    addRatingLog('Opening USCF tab for Cloudflare challenge...');

    scrapeTab = await chrome.tabs.create({
      url: 'https://www.uschess.org/msa/MbrDtlMain.php',
      active: false,
    });

    await waitForTabLoad(scrapeTab.id);
    const cleared = await waitForCloudflare(scrapeTab.id);

    if (!cleared) {
      addRatingLog('Cloudflare challenge may not have cleared. Continuing anyway...', 'skip');
    } else {
      addRatingLog('Cloudflare challenge cleared ✓', 'done');
    }

    showRatingStatus(`Scraping 0/${students.length} students...`, 'info');

    let totalInserted = 0;
    let totalSkipped = 0;

    // Step 3: Scrape each student using the tab
    for (let i = 0; i < students.length; i++) {
      const student = students[i];
      const progress = `${i + 1}/${students.length}`;
      showRatingStatus(`Scraping ${progress}: USCF ID ${student.uscf_id}...`, 'info');
      addRatingLog(`[${progress}] Scraping USCF ID: ${student.uscf_id} (user: ${student.user_id})`);

      const records = await scrapeUSCFHistory(scrapeTab.id, student.uscf_id);
      addRatingLog(`  Total scraped: ${records.length} records`);

      if (records.length === 0) {
        addRatingLog(`  No classical rating records found, skipping upload`, 'skip');
        continue;
      }

      // Step 4: Upload to backend
      addRatingLog(`  Uploading ${records.length} records to backend...`);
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
          addRatingLog(`  ✗ Upload failed: HTTP ${uploadRes.status} — ${errText}`, 'err');
          continue;
        }

        const uploadData = await uploadRes.json();
        const result = uploadData.data || {};
        totalInserted += result.inserted || 0;
        totalSkipped += result.skipped || 0;
        addRatingLog(`  ✓ Inserted: ${result.inserted}, Skipped: ${result.skipped}`, 'done');
      } catch (uploadErr) {
        addRatingLog(`  ✗ Upload error: ${uploadErr.message}`, 'err');
      }
    }

    showRatingStatus(`Done! Inserted: ${totalInserted}, Skipped: ${totalSkipped}`, 'success');
    addRatingLog(`Finished. Total inserted: ${totalInserted}, skipped: ${totalSkipped}`, 'done');
  } catch (err) {
    showRatingStatus(`Error: ${err.message}`, 'error');
    addRatingLog(`Fatal error: ${err.message}`, 'err');
  } finally {
    // Close the scrape tab
    if (scrapeTab) {
      try { await chrome.tabs.remove(scrapeTab.id); } catch {}
    }
    scrapeBtnEl.disabled = false;
  }
});
