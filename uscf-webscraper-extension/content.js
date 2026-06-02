// content.js — Runs on uschess.org/upcoming-tournaments pages
// Waits for Cloudflare challenge to pass, then parses tournament data from SSR HTML.

(function () {
    'use strict';

    const MAX_WAIT_MS = 45000;  // max time to wait for Cloudflare
    const POLL_INTERVAL_MS = 1000;

    // Check if Cloudflare challenge page is showing
    function isCloudflareChallenge() {
        // Common indicators of Cloudflare challenge/interstitial
        const title = document.title.toLowerCase();
        if (title.includes('just a moment') || title.includes('attention required')) {
            return true;
        }
        // Check for the Cloudflare turnstile/challenge container
        if (document.getElementById('challenge-running') ||
            document.getElementById('challenge-form') ||
            document.querySelector('.cf-browser-verification')) {
            return true;
        }
        return false;
    }

    // Check if the real tournament page has loaded
    function isTournamentPageReady() {
        // The real page should have .view-upcoming-events or .views-row elements
        return document.querySelector('.view-upcoming-events') !== null ||
            document.querySelector('.views-row') !== null ||
            // If page loaded but has no results, it may show a different message
            document.querySelector('.view-empty') !== null;
    }

    // Parse tournament data from the DOM
    function parseTournaments() {
        const rows = document.querySelectorAll('.views-row');
        const tournaments = [];

        rows.forEach((row) => {
            const titleEl = row.querySelector('h3.title3 a, h3 a');
            const addressEl = row.querySelector('.address');
            const dateEl = row.querySelector('.dates time[datetime]');
            const datesTextEl = row.querySelector('.dates');
            const organizerEl = row.querySelector('.organizer-name');
            const infoEl = row.querySelector('.information');

            const title = titleEl ? titleEl.textContent.trim() : '';
            const urlPath = titleEl ? titleEl.getAttribute('href') || '' : '';

            // Parse city and state from address (format: "City, State")
            let city = '';
            let state = '';
            if (addressEl) {
                const addressText = addressEl.textContent.trim();
                const parts = addressText.split(',').map(s => s.trim());
                city = parts[0] || '';
                state = parts[1] || '';
            }

            // Get date info
            let startDate = '';
            const dateTimeAttr = dateEl ? dateEl.getAttribute('datetime') : '';
            if (dateTimeAttr) {
                // ISO datetime like "2026-03-11T07:00:00Z" → extract date part
                startDate = dateTimeAttr.split('T')[0];
            }
            const datesText = datesTextEl ? datesTextEl.textContent.trim() : '';

            const organizer = organizerEl ? organizerEl.textContent.trim() : '';
            const description = infoEl ? infoEl.textContent.trim() : '';

            if (title) {
                tournaments.push({
                    title,
                    url_path: urlPath,
                    city,
                    state,
                    dates: datesText,
                    start_date: startDate,
                    organizer,
                    description,
                });
            }
        });

        return tournaments;
    }

    // Main: wait for CF to pass, then parse and send data
    function waitAndParse() {
        const startTime = Date.now();
        const FALLBACK_WAIT_MS = 10000; // if CF is gone but selectors not found, wait 10s then try anyway

        const interval = setInterval(() => {
            const elapsed = Date.now() - startTime;

            // Timeout — send whatever we have (or empty)
            if (elapsed > MAX_WAIT_MS) {
                clearInterval(interval);
                const tournaments = parseTournaments();
                chrome.runtime.sendMessage({
                    action: 'tournamentData',
                    error: tournaments.length === 0
                        ? 'Timed out waiting for Cloudflare / page load'
                        : null,
                    tournaments,
                });
                return;
            }

            // Still on Cloudflare challenge page — keep waiting
            if (isCloudflareChallenge()) {
                return;
            }

            // Check if tournament page content is ready
            if (isTournamentPageReady()) {
                clearInterval(interval);
                const tournaments = parseTournaments();
                chrome.runtime.sendMessage({
                    action: 'tournamentData',
                    tournaments,
                    error: null,
                });
                return;
            }

            // Fallback: CF is gone but page doesn't match expected selectors.
            // After FALLBACK_WAIT_MS, try parsing anyway (might be 0 results).
            if (elapsed > FALLBACK_WAIT_MS && document.readyState === 'complete') {
                clearInterval(interval);
                const tournaments = parseTournaments();
                chrome.runtime.sendMessage({
                    action: 'tournamentData',
                    tournaments,
                    error: null,
                });
            }
        }, POLL_INTERVAL_MS);
    }

    // Start the process
    waitAndParse();
})();
