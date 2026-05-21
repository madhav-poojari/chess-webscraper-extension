// popup.js — USCF scraper extension popup.
// Uses real browser tabs to bypass Cloudflare (shares cookies including cf_clearance).
// Flow: open tab → navigate to USCF pages → read HTML via scripting API → parse → upload.
// scraper.js is loaded via <script> tag — provides parseUSCFPage() and hasDataRows().

const backendUrlInput = document.getElementById("backendUrl");
const scraperKeyInput = document.getElementById("scraperKey");
const scrapeBtn = document.getElementById("scrapeBtn");
const statusEl = document.getElementById("status");
const logContainer = document.getElementById("logContainer");
const logEl = document.getElementById("log");

// ---- Persistence ----

chrome.storage.local.get(["uscfBackendUrl", "uscfScraperKey"], (data) => {
  if (data.uscfBackendUrl) backendUrlInput.value = data.uscfBackendUrl;
  if (data.uscfScraperKey) scraperKeyInput.value = data.uscfScraperKey;
});

backendUrlInput.addEventListener("change", () => {
  chrome.storage.local.set({ uscfBackendUrl: backendUrlInput.value.trim() });
});
scraperKeyInput.addEventListener("change", () => {
  chrome.storage.local.set({ uscfScraperKey: scraperKeyInput.value.trim() });
});

// ---- Helpers ----

function showStatus(msg, type = "info") {
  statusEl.textContent = msg;
  statusEl.className = `status ${type}`;
  statusEl.classList.remove("hidden");
}

function addLog(msg, type = "") {
  logContainer.classList.remove("hidden");
  const entry = document.createElement("div");
  entry.className = `log-entry ${type}`;
  entry.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
  logEl.appendChild(entry);
  logEl.scrollTop = logEl.scrollHeight;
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
      if (updatedTabId === tabId && changeInfo.status === "complete") {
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
      const title = result?.result || "";
      // Cloudflare challenge page titles
      if (!title.includes("Just a moment") && !title.includes("Checking") && title.length > 0) {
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

  return result?.result || "";
}

/**
 * Scrape all USCF tournament history pages for a given USCF ID using a real tab.
 */
async function scrapeUSCFHistory(tabId, uscfId) {
  const allRecords = [];
  let page = 1;

  while (true) {
    const url = `https://www.uschess.org/msa/MbrDtlTnmtHst.php?${uscfId}.${page}`;
    addLog(`  Fetching page ${page}...`);

    let html;
    try {
      html = await fetchPageViaTab(tabId, url);
    } catch (err) {
      addLog(`  Error loading page ${page}: ${err.message}`, "err");
      break;
    }

    if (!html || !hasDataRows(html)) {
      addLog(`  No more data on page ${page}, done`);
      break;
    }

    const pageRecords = parseUSCFPage(html);
    addLog(`  Page ${page}: found ${pageRecords.length} classical records`);
    allRecords.push(...pageRecords);

    page++;
    await randomDelay();
  }

  return allRecords;
}

// ---- Main scrape flow ----

scrapeBtn.addEventListener("click", async () => {
  const backendUrl = backendUrlInput.value.trim();
  const scraperKey = scraperKeyInput.value.trim();

  if (!backendUrl) {
    showStatus("Backend URL is required", "error");
    return;
  }
  if (!scraperKey) {
    showStatus("Scraper Secret Key is required", "error");
    return;
  }

  chrome.storage.local.set({
    uscfBackendUrl: backendUrl,
    uscfScraperKey: scraperKey,
  });

  scrapeBtn.disabled = true;
  logEl.innerHTML = "";
  logContainer.classList.remove("hidden");

  let scrapeTab = null;

  try {
    // Step 1: Get students with USCF IDs
    showStatus("Fetching student list...", "info");
    addLog("Starting USCF scrape...");
    addLog("Fetching students from backend...");

    const studentsRes = await fetch(`${backendUrl}/scraper/uscf/students`, {
      headers: { "X-Scraper-Key": scraperKey },
    });

    if (!studentsRes.ok) {
      const errText = await studentsRes.text();
      throw new Error(`Failed to fetch students: HTTP ${studentsRes.status} — ${errText}`);
    }

    const studentsData = await studentsRes.json();
    const students = studentsData.data || [];

    if (students.length === 0) {
      showStatus("No students with USCF IDs found", "info");
      addLog("No students found. Done.", "skip");
      scrapeBtn.disabled = false;
      return;
    }

    addLog(`Found ${students.length} student(s) with USCF IDs`);

    // Step 2: Open a tab to USCF site and clear Cloudflare challenge
    showStatus("Opening USCF page for Cloudflare clearance...", "info");
    addLog("Opening USCF tab for Cloudflare challenge...");

    scrapeTab = await chrome.tabs.create({
      url: "https://www.uschess.org/msa/MbrDtlMain.php",
      active: false,
    });

    await waitForTabLoad(scrapeTab.id);
    const cleared = await waitForCloudflare(scrapeTab.id);

    if (!cleared) {
      addLog("Cloudflare challenge may not have cleared. Continuing anyway...", "skip");
    } else {
      addLog("Cloudflare challenge cleared ✓", "done");
    }

    showStatus(`Scraping 0/${students.length} students...`, "info");

    let totalInserted = 0;
    let totalSkipped = 0;

    // Step 3: Scrape each student using the tab
    for (let i = 0; i < students.length; i++) {
      const student = students[i];
      const progress = `${i + 1}/${students.length}`;
      showStatus(`Scraping ${progress}: USCF ID ${student.uscf_id}...`, "info");
      addLog(`[${progress}] Scraping USCF ID: ${student.uscf_id} (user: ${student.user_id})`);

      const records = await scrapeUSCFHistory(scrapeTab.id, student.uscf_id);
      addLog(`  Total scraped: ${records.length} records`);

      if (records.length === 0) {
        addLog(`  No classical rating records found, skipping upload`, "skip");
        continue;
      }

      // Step 4: Upload to backend
      addLog(`  Uploading ${records.length} records to backend...`);
      try {
        const uploadRes = await fetch(`${backendUrl}/scraper/uscf/upload`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Scraper-Key": scraperKey,
          },
          body: JSON.stringify({
            user_id: student.user_id,
            records: records,
          }),
        });

        if (!uploadRes.ok) {
          const errText = await uploadRes.text();
          addLog(`  ✗ Upload failed: HTTP ${uploadRes.status} — ${errText}`, "err");
          continue;
        }

        const uploadData = await uploadRes.json();
        const result = uploadData.data || {};
        totalInserted += result.inserted || 0;
        totalSkipped += result.skipped || 0;
        addLog(`  ✓ Inserted: ${result.inserted}, Skipped: ${result.skipped}`, "done");
      } catch (uploadErr) {
        addLog(`  ✗ Upload error: ${uploadErr.message}`, "err");
      }
    }

    showStatus(`Done! Inserted: ${totalInserted}, Skipped: ${totalSkipped}`, "success");
    addLog(`Finished. Total inserted: ${totalInserted}, skipped: ${totalSkipped}`, "done");
  } catch (err) {
    showStatus(`Error: ${err.message}`, "error");
    addLog(`Fatal error: ${err.message}`, "err");
  } finally {
    // Close the scrape tab
    if (scrapeTab) {
      try { await chrome.tabs.remove(scrapeTab.id); } catch {}
    }
    scrapeBtn.disabled = false;
  }
});
