// popup.js — Unified popup for Tournament + USCF Rating scrapers
// Both scrapers run in background.js — popup only handles UI and messaging.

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
const ratingStartBtnEl = $('#ratingStartBtn');
const ratingStopBtnEl = $('#ratingStopBtn');
const ratingStatusEl = $('#ratingStatus');
const ratingLogEl = $('#ratingLog');

// ============================================================
// Tab Switching
// ============================================================
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));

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

  chrome.storage.local.set({ backendUrl, apiKey, delay });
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
// USCF Rating Scraper — Controls (talks to background.js)
// ============================================================

ratingStartBtnEl.addEventListener('click', () => {
  const backendUrl = backendUrlEl.value.trim().replace(/\/+$/, '');
  const apiKey = apiKeyEl.value.trim();

  if (!backendUrl || !apiKey) {
    setRatingStatus('⚠ Please enter Backend URL and API Key');
    return;
  }

  chrome.storage.local.set({ backendUrl, apiKey });
  chrome.runtime.sendMessage({ action: 'startRatingScraping', backendUrl, apiKey });
  ratingStartBtnEl.disabled = true;
  ratingStopBtnEl.disabled = false;
  setRatingStatus('Starting...');
  clearRatingLog();
});

ratingStopBtnEl.addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'stopRatingScraping' });
  ratingStartBtnEl.disabled = false;
  ratingStopBtnEl.disabled = true;
  setRatingStatus('Stopping...');
});

// Check if rating scraping is already running
chrome.runtime.sendMessage({ action: 'getRatingStatus' }, (response) => {
  if (response && response.running) {
    ratingStartBtnEl.disabled = true;
    ratingStopBtnEl.disabled = false;
    setRatingStatus(response.status || 'Scraping in progress...');
  }
});

function setRatingStatus(text) {
  ratingStatusEl.textContent = text;
  ratingStatusEl.classList.remove('hidden');
}

function appendRatingLog(text, level) {
  const entry = document.createElement('div');
  entry.className = 'log-entry ' + level;
  entry.textContent = `[${new Date().toLocaleTimeString()}] ${text}`;
  ratingLogEl.appendChild(entry);
  ratingLogEl.scrollTop = ratingLogEl.scrollHeight;
}

function clearRatingLog() {
  ratingLogEl.innerHTML = '';
}

// ============================================================
// Listen for status updates from background (both scrapers)
// ============================================================

chrome.runtime.onMessage.addListener((msg) => {
  // Tournament scraper messages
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

  // USCF rating scraper messages
  if (msg.type === 'ratingStatus') {
    setRatingStatus(msg.text);
  }
  if (msg.type === 'ratingLog') {
    appendRatingLog(msg.text, msg.level || 'info');
  }
  if (msg.type === 'ratingDone') {
    ratingStartBtnEl.disabled = false;
    ratingStopBtnEl.disabled = true;
    setRatingStatus(msg.text || 'Done');
  }
});
