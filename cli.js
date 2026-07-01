#!/usr/bin/env node

/**
 * CLI for RIVM Norovirus Typing Tool automation.
 *
 * Usage:
 *   node cli.js <fasta-file>                 # single file
 *   node cli.js file1.fasta file2.fasta ...  # batch (concatenated)
 *   node cli.js --paste "FASTA text"         # inline FASTA
 *   echo ">seq\nACGT..." | node cli.js -     # stdin
 *
 * Options:
 *   --output, -o     Output directory (default: ./output)
 *   --proxy          SOCKS5/HTTP proxy URL
 *   --paste, -p      Inline FASTA string instead of file
 *   --timeout, -t    Max wait for results in seconds (default: 360)
 *   --headed         Show browser (debug)
 *   --json           Output only JSON to stdout (suppress logs)
 *   --csv-only       Download CSV only, skip table extraction
 */

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { submitToFasta, typeSingle } from './submit.js';

// ── Arg parsing (no deps) ──────────────────────────────────────────────
const args = process.argv.slice(2);
const flags = {};
const positional = [];

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--output' || a === '-o') {
    flags.output = args[++i];
  } else if (a === '--proxy') {
    flags.proxy = args[++i];
  } else if (a === '--paste' || a === '-p') {
    flags.paste = args[++i];
  } else if (a === '--timeout' || a === '-t') {
    flags.timeout = parseInt(args[++i], 10) * 1000;
  } else if (a === '--headed') {
    flags.headed = true;
  } else if (a === '--json') {
    flags.json = true;
  } else if (a === '--csv-only') {
    flags.csvOnly = true;
  } else if (a === '--help' || a === '-h') {
    console.log(`Usage: noro-type [options] <fasta-file> [<fasta-file> ...]

Options:
  -o, --output DIR    Output directory (default: ./output)
  --proxy URL         SOCKS5/HTTP proxy for Chromium
  -p, --paste TEXT    Inline FASTA string
  -t, --timeout SEC   Max wait for results (default: 360)
  --headed            Show browser window (debug)
  --json              Suppress logs, output JSON only
  --csv-only          Download CSV only
  -h, --help          Show this help

Input:
  <fasta-file>        One or more FASTA files (sequences concatenated)
  - (stdin)           Read FASTA from stdin
  -p "FASTA text"    Inline FASTA string

Examples:
  noro-type sample.fasta
  noro-type *.fasta -o results/
  cat *.fasta | noro-type -
  noro-type -p ">seq1\\nACGTACGT" --headed`);
    process.exit(0);
  } else {
    positional.push(a);
  }
}

// ── Read FASTA input ───────────────────────────────────────────────────
let fastaContent = '';

if (flags.paste) {
  fastaContent = flags.paste;
} else if (positional.length > 0 && positional[0] === '-') {
  // stdin
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  fastaContent = Buffer.concat(chunks).toString('utf-8');
} else if (positional.length > 0) {
  // One or more FASTA files — concatenate
  const parts = [];
  for (const f of positional) {
    const content = await readFile(resolve(f), 'utf-8');
    parts.push(content);
  }
  fastaContent = parts.join('\n');
} else {
  console.error('Error: No FASTA input. Use --help for usage.');
  process.exit(1);
}

if (!fastaContent.trim()) {
  console.error('Error: Empty FASTA input.');
  process.exit(1);
}

// Count sequences
const seqCount = (fastaContent.match(/^>/gm) || []).length;
console.error(`[noro] Input: ${seqCount} sequence(s), ${fastaContent.length} chars`);

// ── Run submission ─────────────────────────────────────────────────────
try {
  const result = await submitToFasta(fastaContent, {
    outputDir: flags.output || './output',
    headless: !flags.headed,
    timeout: flags.timeout || 360_000,
    proxy: flags.proxy,
  });

  if (flags.json) {
    // Clean JSON output (no logs)
    console.log(JSON.stringify({
      jobId: result.jobId,
      count: result.results.length,
      results: result.results,
      csvPath: result.csvPath,
    }));
  } else {
    // Human-friendly output
    console.log('\n══════════════════════════════════════════════════════');
    console.log(`  Norovirus Subtyping Results (Job: ${result.jobId})`);
    console.log('══════════════════════════════════════════════════════\n');

    for (const r of result.results) {
      const name = r['Name'] || r['col_0'] || 'unknown';
      const genogroup = r['Family Genus Genogroup'] || '';
      const polyType = r['polymerase type'] || '';
      const polySub = r['polymerase subtype'] || '';
      const capType = r['capsid type'] || '';
      const capSub = r['capsid subtype'] || '';
      const blast = r['BLAST score'] || '';
      const length = r['Length'] || '';

      console.log(`  Sequence:  ${name}`);
      console.log(`  Length:    ${length} bp`);
      console.log(`  Taxonomy:  ${genogroup}`);
      console.log(`  BLAST:     ${blast}`);
      console.log(`  Polymerase: ${polyType}${polySub ? ' / ' + polySub : ''}`);
      console.log(`  Capsid:    ${capType}${capSub ? ' / ' + capSub : ''}`);

      // Full subtype designation
      const fullType = capType && polyType
        ? `${capType}[${polyType}${polySub ? '.' + polySub : ''}]`
        : capType || polyType || 'No type assigned';
      console.log(`  ➤ Type:    ${fullType}`);
      console.log('');
    }

    if (result.csvPath) {
      console.log(`  CSV:  ${result.csvPath}`);
    }
    console.log(`  JSON: ${result.jsonPath}`);
    console.log('');
  }
} catch (err) {
  console.error(`\n[ERROR] ${err.message}`);
  process.exit(1);
}
