# PDF-Kniff

A self-contained, zero-trust, single-file browser application for modifying PDFs 100% locally with zero outbound network access — deployable directly to GitHub Pages or opened offline from disk.

## Features

- **Concatenate PDFs sequentially**: Drag and drop PDF files one after another (or select multiple at once) to append their pages into a single workspace.
- **Rearrange pages flexibly**: Drag and drop page cards to reorder, multi-select (`Shift+Click` / `Ctrl`/`Cmd+Click`) for batch moves, rotate 90°, duplicate, reverse order, and Undo/Redo.
- **Delete pages**: Remove individual pages or multi-selected batches cleanly.
- **Add comments to pages**: Click any page to open the high-resolution Page Inspector, then click anywhere on the page to place either:
  - a **Sticky Note** (`/Subtype /Text`, full Unicode via UTF-16BE with BOM, author, color, timestamp), or
  - a **Visible Text Box** (`/Subtype /FreeText`, with a self-contained `/AP` appearance stream).
  Pre-existing PDF annotations are preserved.
- **Export & lossless minification**:
  - Reachability garbage collection (drops deleted pages, orphaned resources, and old incremental-update revisions)
  - Pure-JS SHA-256 stream deduplication (merges identical fonts/images/ICC profiles across concatenated PDFs)
  - Browser-native `FlateDecode` (`CompressionStream('deflate')`) stream compression & recompression
  - PDF 1.5 compressed Object Streams (`/ObjStm`) + compressed Cross-Reference Stream (`/XRef`)
  - Strips `/PieceInfo`, `/Thumb`, and `/Linearized` by default, with an optional toggle to strip XMP `/Metadata` and `/Info`

## Zero-Trust Security Model

PDF-Kniff is built so you can process sensitive documents without trusting any server or third-party CDN:

- **Single self-contained `docs/index.html`**: No external scripts, no CDNs, no web fonts, no analytics, and no runtime package dependencies.
- **Hardened `<meta http-equiv="Content-Security-Policy">`**:
  - `default-src 'none'`
  - `connect-src 'none'` (hard-blocks `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, and `sendBeacon`)
  - `script-src 'sha256-...'` and `style-src 'sha256-...'` (build-time SHA-256 hashes; no `'unsafe-inline'`, no `'unsafe-eval'`, no `'wasm-unsafe-eval'`)
  - `worker-src 'none'; frame-src 'none'; object-src 'none'; media-src 'none'; font-src 'none'; form-action 'none'; base-uri 'none'`
  - `<meta name="referrer" content="no-referrer">`
  - *(Note: HTTP-only headers such as `frame-ancestors` and `X-Content-Type-Options` cannot be set via `<meta>` on static GitHub Pages.)*
- **Zero-dependency PDF manipulation engine (`src/pdf-engine.js`)**: All parsing (classic `xref`, incremental `/Prev`, PDF 1.5 `/XRef` + `/ObjStm` + PNG predictors), merging, commenting, and minification are implemented locally.
- **Frozen & audited renderer (`vendor/pdfjs/`)**: Unminified Mozilla `pdfjs-dist@3.11.174` is frozen in-place strictly for `<canvas>` page rendering, with all network, worker, dynamic-script, and `eval`/`Function` paths removed and audited in [`vendor/pdfjs/AUDIT.md`](vendor/pdfjs/AUDIT.md). `scripts/build.py` verifies the exact SHA-256 checksums on every build.

## Project Layout

```text
PDF-Kniff/
├── src/
│   ├── pdf-engine.js         # Zero-dependency PDF parser, builder, annotator & minifier
│   ├── app.js                # Browser UI controller (strict CSP compliant)
│   ├── style.css             # System-font UI stylesheet
│   └── index.template.html   # Single-file HTML template with CSP placeholder
├── vendor/pdfjs/
│   ├── pdf.js                # Frozen, hardened Mozilla pdfjs-dist@3.11.174 (rendering only)
│   ├── pdf.worker.js         # Frozen, hardened in-process worker (rendering only)
│   ├── AUDIT.md              # Full source audit & SHA-256 checksums
│   └── LICENSE               # Mozilla PDF.js Apache-2.0 license
├── docs/
│   └── index.html            # Built single-file self-contained app for GitHub Pages
├── scripts/
│   └── build.py              # Verifies frozen vendor hashes & builds docs/index.html
├── tests/
│   ├── generate_samples.py   # Generates PDF 1.4, PDF 1.5 ObjStm/XRef, & incremental fixtures
│   └── run_browser_tests.py  # Builds a self-contained browser round-trip & CSP test suite
├── LICENSE                   # Apache License 2.0
└── NOTICE                    # Attribution & modification notice
```

## Building & Testing Locally

Requires only Python 3 (stdlib only — no Node, npm, or compiler required):

```bash
# 1. Verify frozen vendor checksums & build single-file docs/index.html
python3 scripts/build.py

# 2. Open docs/index.html directly in your browser, or serve locally:
python3 -m http.server 8080 --directory docs
```

To regenerate the test fixtures and build the standalone browser round-trip + CSP verification page:

```bash
python3 tests/generate_samples.py
python3 tests/run_browser_tests.py
# Open tests/out/test_suite.html in your browser to run all 28 checks
```

## Deploying to GitHub Pages

1. Push this repository to GitHub (branch `main`).
2. In your repository settings, go to **Settings → Pages → Build and deployment → Source** and select **Deploy from a branch**.
3. Choose branch **`main`** and folder **`/docs`**, then click **Save**.
4. Whenever you change files in `src/`, run `python3 scripts/build.py` to regenerate `docs/index.html` and commit it.

## License & Third-Party Attribution

- **PDF-Kniff** is licensed under the **Apache License, Version 2.0** (see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE)).
- **Mozilla PDF.js** (`pdfjs-dist@3.11.174`, Copyright 2023 Mozilla Foundation) is vendored in `vendor/pdfjs/` under the **Apache License, Version 2.0** (see [`vendor/pdfjs/LICENSE`](vendor/pdfjs/LICENSE)) with local network/worker/eval hardening modifications documented in [`vendor/pdfjs/AUDIT.md`](vendor/pdfjs/AUDIT.md).
