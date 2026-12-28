# Vendored `pdf.js` Security Audit (`pdfjs-dist@3.11.174`)

**Role in PDF-Kniff:** Rendering PDF pages onto local `<canvas>` elements **only**. All PDF parsing, concatenation, reordering, deletion, commenting, minification, and export are implemented in our own zero-dependency `src/pdf-engine.js`.

## Frozen Upstream Source

- Package: `pdfjs-dist@3.11.174` (Mozilla PDF.js, Apache-2.0 License, see `LICENSE`)
- Tarball SHA-256: `11402926f38e7d5c71e63f4c3fdcfcb9172afd5bd202900994cecfa8ee7a98c4`
- Unminified files vendored:
  - `legacy/build/pdf.js` — Upstream SHA-256: `8c6a4a46bd1d58c32417f3bbd526ed1a221283214018cdef60ad483c35cceb00`
  - `legacy/build/pdf.worker.js` — Upstream SHA-256: `343e858b9e2e5353e0476ece39272e9c1e79f44f34bf845ca104f4189e7dc24c`

## Post-Hardening Frozen Checksums

- `vendor/pdfjs/pdf.js` — Hardened SHA-256: `2fdc479a2f9ae7d75f4e5d7ba49f95e4a41db1eb97bc0a2e60c30ccbf2cf7076`
- `vendor/pdfjs/pdf.worker.js` — Hardened SHA-256: `e619549a05503f30cb9a3a3ef9c343d426a830b8efa0e1913489668db6cee9a0`

Both files also carry a top-of-file Apache-2.0 Section 4(b) modification notice immediately below Mozilla Foundation's license header.

## Complete Source Audit & In-Place Hardening Summary

Every occurrence of network APIs (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`), worker / dynamic script loading (`new Worker`, `importScripts`, `import()`, `loadScript`, `<script>` creation), dynamic code evaluation (`eval`, `new Function`, `Function()`), navigation (`window.open`), and storage (`document.cookie`, `localStorage`, `sessionStorage`, `indexedDB`) across all ~85,600 lines was audited:

### `vendor/pdfjs/pdf.js`
1. **Network PDF loading (`createPDFNetworkStream`)**: Replaced with an immediate `Error` throw; only in-memory `Uint8Array` data is accepted.
2. **`PDFFetchStream`, `PDFFetchStreamReader`, `PDFFetchStreamRangeReader`**: Removed both `fetch()` calls and replaced constructors with immediate `Error` throws.
3. **`NetworkManager.request` (`XMLHttpRequest`)**: Removed `XMLHttpRequest` transport and replaced with immediate `Error` throw.
4. **Helper `fetchData` (used by `DOMCMapReaderFactory` / `DOMStandardFontDataFactory`)**: Removed both `fetch()` and `XMLHttpRequest` paths; replaced with immediate `Error` throw.
5. **`ImageManager` string-URL `fetch()`**: Replaced URL `fetch()` path with immediate `Error` throw.
6. **`PDFWorkerUtil.createCDNWrapper` (`importScripts`) & `PDFWorker._initialize` (`new Worker`)**: Removed worker spawning and CDN wrapper creation; forced in-process execution via preloaded `globalThis.pdfjsWorker.WorkerMessageHandler`.
7. **`PDFWorker._setupFakeWorkerGlobal` (`eval("require")` / `loadScript`)**: Removed both dynamic loaders; throws unless `globalThis.pdfjsWorker.WorkerMessageHandler` is already loaded in-process.
8. **`loadScript` (`document.createElement("script")`)**: Replaced with rejected promise.
9. **`isEvalSupported` & `getPathGenerator` (`new Function`) & `core-js` `Function('return this')()`**: Forced `isEvalSupported()` to return `false`, removed `new Function(...)` glyph compilation (always uses the safe interpreter), and removed `Function('return this')()`.

### `vendor/pdfjs/pdf.worker.js`
1. **`fetchBuiltInCMap` (`fetch(url)`)**: Removed remote CMap `fetch()` call; throws immediately.
2. **`fetchStandardFontData` (`fetch(url)`)**: Removed remote font `fetch()` call; returns `null` so rendering falls back to embedded/system fonts.
3. **`isEvalSupported`, `PostScriptCompiler` (`new Function`), and `core-js` `Function('return this')()`**: Forced `isEvalSupported()` to return `false`, removed `new Function(...)` PS compilation (always uses `PostScriptEvaluator`), and removed `Function('return this')()`.

## Post-Audit Verification

Static scan of both hardened files confirms:
- **0** `fetch(...)` calls (only class method definitions `BaseCMapReaderFactory.fetch`, `BaseStandardFontDataFactory.fetch`, and internal in-memory `XRef.fetch(ref)` remain)
- **0** `XMLHttpRequest`, `WebSocket`, `EventSource`, or `sendBeacon` usages
- **0** `new Worker`, `SharedWorker`, `ServiceWorker`, `importScripts`, dynamic `import()`, or `<script>` element injections
- **0** `eval()` or `Function()` calls
- **0** `window.open`, `document.cookie`, `localStorage`, `sessionStorage`, or `indexedDB` accesses

In addition, the bundled `dist/index.html` enforces browser-level defense-in-depth via `<meta http-equiv="Content-Security-Policy">` with `default-src 'none'; connect-src 'none'; worker-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none';` and build-time SHA-256 hashes for `<script>` and `<style>`.
