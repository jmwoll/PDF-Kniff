#!/usr/bin/env python3
"""
PDF-Kniff Zero-Dependency Single-File Bundler & CSP Hash Generator.

Verifies frozen vendored pdf.js SHA-256 checksums, inlines CSS + audited pdf.js +
pure-JS PDF engine + app UI into a single self-contained docs/index.html, and
stamps exact SHA-256 Content-Security-Policy hashes with connect-src 'none'.
"""
import base64
import hashlib
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent

FROZEN_VENDOR_HASHES = {
    "vendor/pdfjs/pdf.js": "2fdc479a2f9ae7d75f4e5d7ba49f95e4a41db1eb97bc0a2e60c30ccbf2cf7076",
    "vendor/pdfjs/pdf.worker.js": "e619549a05503f30cb9a3a3ef9c343d426a830b8efa0e1913489668db6cee9a0",
}

FORBIDDEN_VENDOR_PATTERNS = [
    ("global fetch()", re.compile(r"(?<!\.)\bfetch\s*\(")),
    ("XMLHttpRequest", re.compile(r"\bXMLHttpRequest\b")),
    ("WebSocket/EventSource/sendBeacon", re.compile(r"\bWebSocket\b|\bEventSource\b|\bsendBeacon\b")),
    ("Worker/importScripts/import()", re.compile(r"\bimportScripts\b|\bnew\s+Worker\b|\bSharedWorker\b|\bServiceWorker\b|\bimport\s*\(")),
    ("eval()/Function()", re.compile(r"\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(")),
    ("<script> creation", re.compile(r"createElement\s*\(\s*['\"]script['\"]")),
]


def verify_frozen_vendor() -> None:
    for rel_path, expected_sha in FROZEN_VENDOR_HASHES.items():
        path = ROOT / rel_path
        if not path.exists():
            sys.exit(f"ERROR: Missing frozen vendor file: {rel_path}")
        raw = path.read_bytes()
        actual_sha = hashlib.sha256(raw).hexdigest()
        if actual_sha != expected_sha:
            sys.exit(
                f"ERROR: Integrity check failed for {rel_path}!\n"
                f"  expected: {expected_sha}\n"
                f"  actual:   {actual_sha}\n"
                f"Update vendor/pdfjs/AUDIT.md and FROZEN_VENDOR_HASHES only after a full security audit."
            )
    print("[ok] Verified frozen vendor/pdfjs SHA-256 checksums.")


def csp_sha256(text: str) -> str:
    digest = hashlib.sha256(text.encode("utf-8")).digest()
    return "sha256-" + base64.b64encode(digest).decode("ascii")


def escape_inline_script(js: str) -> str:
    # Prevent premature </script> closing inside inline HTML script tags
    return re.sub(r"</(script)", r"<\/\1", js, flags=re.IGNORECASE)


def escape_inline_style(css: str) -> str:
    return re.sub(r"</(style)", r"<\/\1", css, flags=re.IGNORECASE)


def build() -> pathlib.Path:
    verify_frozen_vendor()

    template = (ROOT / "src/index.template.html").read_text(encoding="utf-8")
    css = escape_inline_style((ROOT / "src/style.css").read_text(encoding="utf-8"))

    js_files = [
        "vendor/pdfjs/pdf.worker.js",
        "vendor/pdfjs/pdf.js",
        "src/pdf-engine.js",
        "src/app.js",
    ]
    js_parts = []
    for rel in js_files:
        content = (ROOT / rel).read_text(encoding="utf-8")
        js_parts.append(f"\n;/* === {rel} === */\n{content}\n")
    js = escape_inline_script("".join(js_parts))

    style_hash = csp_sha256(css)
    script_hash = csp_sha256(js)

    csp = (
        f"default-src 'none'; "
        f"script-src '{script_hash}'; "
        f"style-src '{style_hash}'; "
        f"img-src blob: data:; "
        f"connect-src 'none'; "
        f"font-src 'none'; "
        f"media-src 'none'; "
        f"object-src 'none'; "
        f"frame-src 'none'; "
        f"worker-src 'none'; "
        f"form-action 'none'; "
        f"base-uri 'none';"
    )

    html = (
        template
        .replace("__CSP_CONTENT__", csp)
        .replace("__INLINE_CSS__", css)
        .replace("__INLINE_JS__", js)
    )

    out_dir = ROOT / "docs"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / "index.html"
    out_file.write_text(html, encoding="utf-8")

    # Sanity check: ensure no unreplaced placeholders
    for marker in ("__CSP_CONTENT__", "__INLINE_CSS__", "__INLINE_JS__"):
        if marker in html:
            sys.exit(f"ERROR: Unreplaced placeholder {marker} in output!")

    size_kb = out_file.stat().st_size / 1024
    print(f"[ok] Built {out_file.relative_to(ROOT)} ({size_kb:.1f} KB)")
    print(f"     script-src: '{script_hash}'")
    print(f"     style-src:  '{style_hash}'")
    return out_file


if __name__ == "__main__":
    build()
