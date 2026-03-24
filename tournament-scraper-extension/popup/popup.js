// popup.js — Settings management and scraper control

const $ = (sel) => document.querySelector(sel);

const backendUrlEl  = $('#backendUrl');
const apiKeyEl      = $('#apiKey');
const delayEl       = $('#delay');
const saveBtnEl     = $('#saveBtn');
const startBtnEl    = $('#startBtn');
const stopBtnEl     = $('#stopBtn');
const statusEl     = $('#status');
const logEl        = $('#log');

// Load saved settings
chrome.storage.local.get(['backendUrl', 'apiKey', 'delay'], (data) => {
  if (data.backendUrl)  backendUrlEl.value  = data.backendUrl;
  if (data.apiKey)      apiKeyEl.value      = data.apiKey;
  if (data.delay)       delayEl.value       = data.delay;
});

// Save settings
saveBtnEl.addEventListener('click', () => {
  const settings = {
    backendUrl: backendUrlEl.value.trim().replace(/\/+$/, ''),
    apiKey:     apiKeyEl.value.trim(),
    delay:      parseInt(delayEl.value, 10) || 3,
  };
  chrome.storage.local.set(settings, () => {
    setStatus('Settings saved ✓');
  });
});

// Start scraping
startBtnEl.addEventListener('click', () => {
  const backendUrl = backendUrlEl.value.trim().replace(/\/+$/, '');
  const apiKey     = apiKeyEl.value.trim();
  const delay      = parseInt(delayEl.value, 10) || 3;

  if (!backendUrl || !apiKey) {
    setStatus('⚠ Please enter Backend URL and API Key');
    return;
  }

  // Save settings first
  chrome.storage.local.set({ backendUrl, apiKey, delay });

  // Send start message to background
  chrome.runtime.sendMessage({ action: 'startScraping', backendUrl, apiKey, delay });
  startBtnEl.disabled = true;
  stopBtnEl.disabled  = false;
  setStatus('Starting...');
  clearLog();
});

// Stop scraping
stopBtnEl.addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'stopScraping' });
  startBtnEl.disabled = false;
  stopBtnEl.disabled  = true;
  setStatus('Stopping...');
});

// Listen for status updates from background
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'scraperStatus') {
    setStatus(msg.text);
  }
  if (msg.type === 'scraperLog') {
    appendLog(msg.text, msg.level || 'info');
  }
  if (msg.type === 'scraperDone') {
    startBtnEl.disabled = false;
    stopBtnEl.disabled  = true;
    setStatus(msg.text || 'Done');
  }
});

// Check if scraping is already running
chrome.runtime.sendMessage({ action: 'getStatus' }, (response) => {
  if (response && response.running) {
    startBtnEl.disabled = true;
    stopBtnEl.disabled  = false;
    setStatus(response.status || 'Scraping in progress...');
  }
});

function setStatus(text) {
  statusEl.textContent = text;
}

function appendLog(text, level) {
  const entry = document.createElement('div');
  entry.className = 'entry ' + level;
  const now = new Date().toLocaleTimeString();
  entry.textContent = `[${now}] ${text}`;
  logEl.appendChild(entry);
  logEl.scrollTop = logEl.scrollHeight;
}

function clearLog() {
  logEl.innerHTML = '';
}
