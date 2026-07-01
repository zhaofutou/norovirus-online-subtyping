/**
 * RIVM Norovirus Typing Tool — Playwright submission engine.
 *
 * Handles the full lifecycle:
 *   1. Launch headless Chromium
 *   2. Navigate to the typing tool
 *   3. Submit FASTA (paste text or upload file)
 *   4. Confirm the Warning dialog
 *   5. Poll until results appear
 *   6. Extract the result table → structured JSON
 *   7. Download CSV
 *   8. Tear down browser
 *
 * Exported function: submitToFasta(fastaContent, opts) → { jobId, results[], csvPath }
 */

import { chromium } from 'playwright';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const RIVM_URL = 'https://mpf.rivm.nl/mpf/typingtool/norovirus/';
const POLL_INTERVAL_MS = 6_000;
const MAX_POLL_ATTEMPTS = 60; // 6 minutes max

/**
 * Submit FASTA content to the RIVM Norovirus Typing Tool and return results.
 *
 * @param {string} fastaContent - Raw FASTA text (headers + sequences)
 * @param {object} opts
 * @param {string}  [opts.outputDir]   - Where to save CSV (default: ./output)
 * @param {boolean} [opts.headless]    - Headless mode (default: true)
 * @param {number}  [opts.timeout]     - Max wait ms for results (default: 360000)
 * @param {string}  [opts.proxy]       - SOCKS5/HTTP proxy for Chromium
 * @param {string}  [opts.fastaPath]   - If set, upload file instead of pasting
 * @returns {Promise<{jobId: string, results: Array, csvUrl: string, csvPath: string}>}
 */
export async function submitToFasta(fastaContent, opts = {}) {
  const {
    outputDir = './output',
    headless = true,
    timeout = 360_000,
    proxy,
    fastaPath,
  } = opts;

  await mkdir(outputDir, { recursive: true });

  const launchOpts = { headless };
  if (proxy) launchOpts.proxy = { server: proxy };

  const browser = await chromium.launch(launchOpts);
  const context = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();

  try {
    // ── 1. Navigate ───────────────────────────────────────────────────────
    console.error('[noro] Navigating to RIVM tool...');
    await page.goto(RIVM_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    // Wait for the form to be interactive (Wt framework renders asynchronously)
    await page.waitForSelector('textarea', { timeout: 15_000 });

    // ── 2. Submit FASTA ──────────────────────────────────────────────────
    if (fastaPath) {
      console.error(`[noro] Uploading file: ${fastaPath}`);
      const fileInput = page.locator('input[type="file"]');
      await fileInput.setInputFiles(fastaPath);
    } else {
      console.error('[noro] Pasting FASTA into textarea...');
      const textarea = page.locator('textarea');
      await textarea.fill(fastaContent);
    }

    // ── 3. Click Start (Wt framework requires JS click) ──────────────────
    console.error('[noro] Clicking Start...');
    await page.evaluate(() => {
      const btn = document.querySelector('button[id^="button-run"]');
      if (btn) btn.click();
    });

    // ── 4. Handle Warning dialog ─────────────────────────────────────────
    //    The Wt framework shows a modal "Warning" dialog — click "Yes".
    console.error('[noro] Waiting for Warning dialog...');
    try {
      const yesBtn = page.locator('button:has-text("Yes")');
      await yesBtn.waitFor({ state: 'visible', timeout: 10_000 });
      await yesBtn.click();
      console.error('[noro] Confirmed warning dialog.');
    } catch {
      // Some submissions don't show the warning — that's fine.
      console.error('[noro] No warning dialog (proceeding).');
    }

    // ── 5. Extract Job ID ────────────────────────────────────────────────
    //    The nav link changes to "Monitor job [12345]"
    console.error('[noro] Extracting job ID...');
    let jobId = '';
    try {
      await page.waitForFunction(
        () => {
          const links = document.querySelectorAll('a');
          return Array.from(links).some(a => /Monitor job \[\d+\]/.test(a.textContent));
        },
        { timeout: 15_000 }
      );
      jobId = await page.evaluate(() => {
        const links = document.querySelectorAll('a');
        for (const a of links) {
          const m = a.textContent.match(/Monitor job \[(\d+)\]/);
          if (m) return m[1];
        }
        return '';
      });
      console.error(`[noro] Job ID: ${jobId}`);
    } catch {
      console.error('[noro] Could not detect job ID from nav link.');
    }

    // ── 6. Poll for results ──────────────────────────────────────────────
    //    The results table appears when processing is done.
    //    We poll by checking for a <table> with data rows.
    const maxAttempts = Math.ceil(timeout / POLL_INTERVAL_MS);
    console.error(`[noro] Polling for results (max ${maxAttempts} attempts, ${POLL_INTERVAL_MS}ms interval)...`);

    let results = [];
    let csvUrl = '';
    let attempts = 0;

    while (attempts < maxAttempts) {
      await page.waitForTimeout(POLL_INTERVAL_MS);
      attempts++;

      const tableData = await page.evaluate(() => {
        const table = document.querySelector('table');
        if (!table) return null;

        // Check if there are data rows
        const tbodyRows = table.querySelectorAll('tbody tr');
        if (tbodyRows.length === 0) return null;

        // Extract headers
        const headers = Array.from(table.querySelectorAll('thead th')).map(th => ({
          text: th.textContent.trim(),
          colspan: th.colSpan,
        }));

        // Expand headers by colspan
        const expandedHeaders = [];
        for (const h of headers) {
          for (let c = 0; c < h.colspan; c++) {
            expandedHeaders.push(h.text);
          }
        }

        // Fix: polymerase and capsid each span 2 cols (type + subtype)
        // The actual expanded headers should be:
        // Name, Length, Family Genus Genogroup, BLAST score,
        // polymerase type, polymerase subtype, capsid type, capsid subtype,
        // Report, genome
        const fixedHeaders = [];
        for (const h of headers) {
          if (h.colspan === 2) {
            fixedHeaders.push(h.text + ' type');
            fixedHeaders.push(h.text + ' subtype');
          } else {
            fixedHeaders.push(h.text);
          }
        }

        // Extract data rows
        const rows = [];
        for (const tr of tbodyRows) {
          const cells = Array.from(tr.children);
          const rowData = {};
          cells.forEach((cell, i) => {
            const key = fixedHeaders[i] || `col_${i}`;
            rowData[key] = cell.textContent.trim();
          });
          rows.push(rowData);
        }

        // Get download links
        const links = document.querySelectorAll('a');
        let csv = '';
        for (const a of links) {
          if (a.textContent.includes('CSV')) {
            csv = a.href;
            break;
          }
        }

        return { headers: fixedHeaders, rows, csvUrl: csv };
      });

      if (tableData && tableData.rows.length > 0) {
        results = tableData.rows;
        csvUrl = tableData.csvUrl;
        console.error(`[noro] Results ready! ${results.length} sequence(s) typed.`);
        break;
      }

      if (attempts % 5 === 0) {
        console.error(`[noro] Still waiting... (attempt ${attempts}/${maxAttempts})`);
      }
    }

    if (results.length === 0) {
      throw new Error(`No results after ${maxAttempts} polling attempts (${(maxAttempts * POLL_INTERVAL_MS) / 1000}s). Job may have failed.`);
    }

    // ── 7. Download CSV ──────────────────────────────────────────────────
    let csvPath = '';
    if (csvUrl) {
      csvPath = join(outputDir, `rivo_noro_${jobId || 'results'}.csv`);
      console.error(`[noro] Downloading CSV → ${csvPath}`);

      try {
        // Use page context to fetch (preserves cookies/session)
        const csvContent = await page.evaluate(async (url) => {
          const resp = await fetch(url);
          return await resp.text();
        }, csvUrl);
        await writeFile(csvPath, csvContent, 'utf-8');
        console.error('[noro] CSV saved.');
      } catch (err) {
        console.error(`[noro] CSV download failed: ${err.message}`);
        csvPath = '';
      }
    }

    // ── 8. Save JSON results ─────────────────────────────────────────────
    const jsonPath = join(outputDir, `rivo_noro_${jobId || 'results'}.json`);
    await writeFile(jsonPath, JSON.stringify({ jobId, results, csvUrl }, null, 2), 'utf-8');
    console.error(`[noro] JSON saved → ${jsonPath}`);

    return { jobId, results, csvUrl, csvPath, jsonPath };
  } finally {
    await browser.close();
  }
}

/**
 * Quick helper: type a single FASTA and print results to stdout.
 */
export async function typeSingle(fastaContent, opts = {}) {
  const { results, jobId, csvPath } = await submitToFasta(fastaContent, opts);

  // Pretty-print to stdout
  console.log(JSON.stringify({ jobId, count: results.length, results }, null, 2));
  if (csvPath) console.log(`\nCSV: ${csvPath}`);
  return { results, jobId, csvPath };
}
