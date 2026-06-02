// scraper.js — Pure HTML parsing for USCF tournament history pages.
// Loaded via importScripts() in background.js — provides parseUSCFPage() and hasDataRows().

/**
 * Parse a single USCF tournament history HTML page.
 * Extracts End Date and Reg Rtg "After" value from each row.
 *
 * @param {string} html - Raw HTML string of the page.
 * @returns {{ date: string, rating: number }[]} Parsed records.
 */
function parseUSCFPage(html) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const records = [];

  const rows = doc.querySelectorAll("tr");
  for (const row of rows) {
    const cells = row.querySelectorAll("td");
    if (cells.length < 3) continue;

    // Column 0: End Date — first text node before <br> or <small>
    // Format: "2025-07-26" followed by event ID on next line
    const dateCell = cells[0];
    const dateText = dateCell.childNodes[0]?.textContent?.trim();
    if (!dateText || !/^\d{4}-\d{2}-\d{2}$/.test(dateText)) continue;

    // Column 2: Reg Rtg — format: "{before} => {after}" or empty/nbsp
    const regRtgCell = cells[2];
    const regRtgText = regRtgCell.textContent.trim();
    if (!regRtgText || regRtgText === "\u00a0" || regRtgText === "") continue;

    // Skip online tournament ratings (prefixed with "ONL:")
    if (regRtgText.includes("ONL:")) continue;

    // Extract the "after" rating (the bold value after "=>")
    const arrowMatch = regRtgText.match(/=>\s*(\d+)/);
    if (!arrowMatch) continue;

    const afterRating = parseInt(arrowMatch[1], 10);
    if (isNaN(afterRating) || afterRating === 0) continue;

    records.push({ date: dateText, rating: afterRating });
  }

  return records;
}

/**
 * Check if a USCF page has any data rows (non-header tournament rows).
 * Used to detect end of pagination.
 *
 * @param {string} html - Raw HTML string of the page.
 * @returns {boolean} True if there are data rows.
 */
function hasDataRows(html) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const rows = doc.querySelectorAll("tr");
  for (const row of rows) {
    const cells = row.querySelectorAll("td");
    if (cells.length >= 3) {
      const dateText = cells[0]?.childNodes[0]?.textContent?.trim();
      if (dateText && /^\d{4}-\d{2}-\d{2}$/.test(dateText)) return true;
    }
  }
  return false;
}
