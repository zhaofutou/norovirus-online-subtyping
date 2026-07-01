# Norovirus Online Subtyping Tool

Automated norovirus genotyping via the [RIVM MPF Norovirus Typing Tool](https://mpf.rivm.nl/mpf/typingtool/norovirus/). Handles the full lifecycle — FASTA submission, result polling, CSV/JSON extraction — with zero manual browser interaction.

## Quick Start

```bash
npm install
node cli.js sample.fasta
```

## Usage

```bash
# Single file
node cli.js sample.fasta

# Batch (multiple files concatenated automatically)
node cli.js file1.fasta file2.fasta

# Inline FASTA
node cli.js -p ">seq1\nACGTACGT..."

# Stdin pipe
cat *.fasta | node cli.js -

# Custom output dir
node cli.js *.fasta -o results/

# JSON-only (for scripting/piping)
node cli.js sample.fasta --json 2>/dev/null

# Debug mode (visible browser)
node cli.js sample.fasta --headed
```

## Options

| Flag | Description | Default |
|------|-------------|---------|
| `-o, --output DIR` | Output directory | `./output` |
| `-p, --paste TEXT` | Inline FASTA string | — |
| `-t, --timeout SEC` | Max wait for results | `360` |
| `--proxy URL` | SOCKS5/HTTP proxy for Chromium | — |
| `--headed` | Show browser window | `false` |
| `--json` | JSON to stdout, suppress logs | `false` |
| `-h, --help` | Show help | — |

## Output

Each run produces two files in the output directory:

**`rivo_noro_<jobId>.json`** — structured results:
```json
{
  "jobId": "1100525903",
  "results": [
    {
      "Name": "GX02",
      "Length": "7715",
      "Family Genus Genogroup": "Caliciviridae Norovirus GI",
      "BLAST score": "71.28378",
      "polymerase type": "GI.P13 (GI.Pd)",
      "capsid type": "GI.3d",
      "Report": "Report"
    }
  ]
}
```

**`rivo_noro_<jobId>.csv`** — official RIVM CSV with extra columns (reference positions, accession, confidence scores).

## How It Works

1. Launches headless Chromium via Playwright
2. Navigates to the RIVM typing tool
3. Pastes or uploads FASTA sequences
4. Clicks Start (Wt framework requires JS-level click)
5. Auto-confirms the Warning dialog
6. Polls for results (6s intervals, up to 6 min)
7. Extracts the results table (handles colspan on polymerase/capsid headers)
8. Downloads the CSV via session-authenticated fetch
9. Saves JSON + CSV, tears down browser

## Technical Notes

- Uses `domcontentloaded` instead of `networkidle` — the Wt (WebToolkit) C++ framework never goes idle due to persistent polling
- The Start button requires `document.querySelector('button[id^="button-run"]').click()` — normal Playwright clicks don't trigger Wt's event handler
- Table structure: `<th>` for sequence names in data rows, `<td>` for values; polymerase and capsid headers each span 2 columns (type + subtype)
- CSV download uses `page.evaluate(fetch(...))` to preserve session cookies

## Network

- **Direct connection** works from most locations (mpf.rivm.nl is a Dutch server)
- **China/GFW**: if blocked, use `--proxy socks5://192.168.2.174:10808`
- Supports up to 20,000 sequences per batch (RIVM limit)

## Prerequisites

- Node.js 18+
- Playwright (bundled in `node_modules/`, Chromium auto-installed on first run)

## Citation

If you use this tool, please also cite the RIVM tool:

> Chhabra P, de Graaf M, Parra GI, Chan MC, Green K, Martella V, Wang Q, White PA, Katayama K, Vennema H, Koopmans MPG, Vinje J. Updated classification of norovirus genogroups and genotypes. *J Gen Virol.* 2019 Sep 4.

## License

MIT
