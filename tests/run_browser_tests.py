#!/usr/bin/env python3
"""Build a self-contained browser test runner HTML to verify round-trip PDF export,
minification, Unicode comments, pdf.js rendering of exported output, and active CSP connect-src 'none'."""
import base64
import hashlib
import pathlib
import re

import sys
ROOT = pathlib.Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "tests/fixtures"
OUT = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else (ROOT / "tests/out/test_suite.html")
OUT.parent.mkdir(parents=True, exist_ok=True)


def b64(path: pathlib.Path) -> str:
    return base64.b64encode(path.read_bytes()).decode("ascii")


def csp_sha256(text: str) -> str:
    return "sha256-" + base64.b64encode(hashlib.sha256(text.encode("utf-8")).digest()).decode("ascii")


test_js = f"""
(async function () {{
  const out = document.getElementById("results");
  const log = [];
  function assert(cond, msg) {{
    if (!cond) throw new Error("ASSERTION FAILED: " + msg);
    log.push("PASS: " + msg);
  }}
  function decodeB64(s) {{
    const bin = atob(s);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }}

  const FIXTURES = {{
    classic: "{b64(FIXTURES / 'sample_classic_2p.pdf')}",
    pdf15: "{b64(FIXTURES / 'sample_pdf15_objstm_2p.pdf')}",
    incremental: "{b64(FIXTURES / 'sample_incremental_2p.pdf')}",
  }};

  try {{
    // 1. Active CSP enforcement test: outbound fetch MUST fail under connect-src 'none'
    let cspBlocked = false;
    try {{
      await fetch("https://example.com/");
    }} catch (e) {{
      cspBlocked = true;
    }}
    assert(cspBlocked, "Active CSP connect-src 'none' blocked outbound fetch('https://example.com/')");

    // 2. Verify hardened pdf.js network loader throws immediately
    let pdfjsNetBlocked = false;
    try {{
      await window.pdfjsLib.getDocument({{ url: "https://example.com/a.pdf" }}).promise;
    }} catch (e) {{
      pdfjsNetBlocked = true;
    }}
    assert(pdfjsNetBlocked, "Hardened pdf.js rejected URL-based network loading");

    // 3. Parse all 3 PDFs (classic xref, PDF 1.5 ObjStm + PNG Up XRef, incremental /Prev)
    const {{ PdfDocument, buildPdf }} = window.PdfKniffEngine;
    const bClassic = decodeB64(FIXTURES.classic);
    const bPdf15 = decodeB64(FIXTURES.pdf15);
    const bIncr = decodeB64(FIXTURES.incremental);
    const combinedInput = bClassic.length + bPdf15.length + bIncr.length;

    const d1 = await new PdfDocument(bClassic, "sample_classic_2p.pdf").parse();
    const d2 = await new PdfDocument(bPdf15, "sample_pdf15_objstm_2p.pdf").parse();
    const d3 = await new PdfDocument(bIncr, "sample_incremental_2p.pdf").parse();

    assert(d1.pages.length === 2, "Parsed classic PDF (2 pages)");
    assert(d1.pages[0].existingComments.length === 1 && d1.pages[0].existingComments[0].text === "Existing note from Classic PDF",
      "Extracted existing /Text comment from classic PDF");
    assert(d2.pages.length === 2, "Parsed PDF 1.5 /ObjStm + PNG-predicted /XRef (2 pages)");
    assert(d2.pages[1].rotate === 90, "Preserved /Rotate 90 on PDF 1.5 page 2");
    assert(d3.pages.length === 2, "Parsed incremental /Prev PDF (2 pages)");

    // 4. Concatenate + Reorder + Delete page 6 + Add Unicode Sticky Note & FreeText comment
    const docsById = new Map([[1, d1], [2, d2], [3, d3]]);
    const pageSpecs = [
      {{ docId: 1, pageIndex: 1, rotationDelta: 0, comments: [] }},
      {{
        docId: 1, pageIndex: 0, rotationDelta: 0,
        comments: [
          {{ subtype: "Text", x: 180, y: 600, text: "Prüfung äöüß — Sticky Note!", author: "Tester", color: [1, 0.88, 0.4] }},
          {{ subtype: "FreeText", x: 200, y: 460, text: "Visible Callout Box", author: "Tester", color: [0.55, 0.91, 0.6] }},
        ]
      }},
      {{ docId: 2, pageIndex: 0, rotationDelta: 0, comments: [] }},
      {{ docId: 2, pageIndex: 1, rotationDelta: 0, comments: [] }},
      {{ docId: 3, pageIndex: 0, rotationDelta: 0, comments: [] }},
    ];

    const unmin = await buildPdf(docsById, pageSpecs, {{ minify: false }});
    const min = await buildPdf(docsById, pageSpecs, {{
      minify: true, useObjectStreams: true, dedupStreams: true, recompressStreams: true, stripMetadata: true
    }});

    assert(min.bytes.length < unmin.bytes.length,
      `Minified (${{min.bytes.length}} B) < Unminified (${{unmin.bytes.length}} B)`);
    assert(min.bytes.length < combinedInput * 0.2,
      `Minified (${{min.bytes.length}} B) dramatically smaller than combined input (${{combinedInput}} B)`);
    assert(min.stats.streamsDeduplicated >= 1,
      `Deduplicated identical streams (count=${{min.stats.streamsDeduplicated}})`);
    assert(min.stats.streamsRecompressed >= 3,
      `Compressed uncompressed/weak streams (count=${{min.stats.streamsRecompressed}})`);

    // 5. Verify obsolete incremental revision and /PieceInfo /Metadata were stripped
    const minLatin = Array.from(min.bytes).map(c => String.fromCharCode(c)).join("");
    assert(!minLatin.includes("OBSOLETE REVISION"), "Obsolete incremental revision dropped by GC");
    assert(!minLatin.includes("HugePrivateBlob"), "/PieceInfo bloat stripped");
    assert(!minLatin.includes("x:xmpmeta"), "/Metadata XMP stripped when stripMetadata=true");

    // 6. Round-trip re-parse minified PDF 1.5 (/ObjStm + /XRef) with our own PdfDocument
    const reDoc = await new PdfDocument(min.bytes, "exported.pdf").parse();
    assert(reDoc.pages.length === 5, "Round-trip re-parsed exported PDF has 5 pages");
    assert(reDoc.pages[3].rotate === 90, "Round-trip preserved /Rotate 90 on page 4");
    const cTexts = reDoc.pages[1].existingComments.map(c => c.text);
    assert(cTexts.includes("Existing note from Classic PDF"), "Round-trip preserved existing comment");
    assert(cTexts.includes("Prüfung äöüß — Sticky Note!"), "Round-trip preserved Unicode UTF-16BE Sticky Note");
    assert(cTexts.includes("Visible Callout Box"), "Round-trip preserved FreeText callout comment");

    // 7. Round-trip render ALL 5 pages of exported minified PDF via hardened pdf.js
    const pdfjsOut = await window.pdfjsLib.getDocument({{
      data: min.bytes.slice(),
      isEvalSupported: false,
      useSystemFonts: true,
    }}).promise;
    assert(pdfjsOut.numPages === 5, "pdf.js opened exported minified PDF (5 pages)");

    for (let p = 1; p <= 5; p++) {{
      const page = await pdfjsOut.getPage(p);
      const vp = page.getViewport({{ scale: 0.5 }});
      const cv = document.createElement("canvas");
      cv.width = Math.ceil(vp.width);
      cv.height = Math.ceil(vp.height);
      const ctx = cv.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, cv.width, cv.height);
      await page.render({{ canvasContext: ctx, viewport: vp }}).promise;
      const img = ctx.getImageData(0, 0, cv.width, cv.height).data;
      let nonWhite = 0;
      for (let i = 0; i < img.length; i += 4) {{
        if (img[i] < 250 || img[i+1] < 250 || img[i+2] < 250) nonWhite++;
      }}
      assert(nonWhite > 50, `pdf.js rendered exported page ${{p}} (${{cv.width}}x${{cv.height}}, ${{nonWhite}} non-white px)`);
    }}

    // Verify pdf.js also reads the annotations back on page 2
    const p2 = await pdfjsOut.getPage(2);
    const annots = await p2.getAnnotations();
    const aContents = annots.map(a => a.contentsObj?.str || a.contents || "");
    assert(aContents.includes("Prüfung äöüß — Sticky Note!"), "pdf.js getAnnotations() decoded Unicode Sticky Note");
    assert(aContents.includes("Visible Callout Box"), "pdf.js getAnnotations() decoded FreeText comment");
    assert(aContents.includes("Existing note from Classic PDF"), "pdf.js getAnnotations() decoded preserved existing note");

    out.textContent = "ALL TESTS PASSED (" + log.length + " checks)\\n\\n" + log.join("\\n");
  }} catch (err) {{
    out.textContent = "TEST FAILED: " + (err && err.stack ? err.stack : err) + "\\n\\n" + log.join("\\n");
  }}
}})();
"""

parts = [
    (ROOT / "vendor/pdfjs/pdf.worker.js").read_text(encoding="utf-8"),
    (ROOT / "vendor/pdfjs/pdf.js").read_text(encoding="utf-8"),
    (ROOT / "src/pdf-engine.js").read_text(encoding="utf-8"),
    test_js,
]
combined_js = re.sub(r"</(script)", r"<\/\1", "\n;\n".join(parts), flags=re.IGNORECASE)
script_hash = csp_sha256(combined_js)

csp = (
    f"default-src 'none'; script-src '{script_hash}'; img-src blob: data:; "
    f"connect-src 'none'; font-src 'none'; object-src 'none'; frame-src 'none'; "
    f"worker-src 'none'; form-action 'none'; base-uri 'none';"
)

html = f"""<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="{csp}">
<title>PDF-Kniff Automated Test Suite</title>
</head>
<body>
<pre id="results">RUNNING...</pre>
<script>{combined_js}</script>
</body>
</html>
"""
OUT.write_text(html, encoding="utf-8")
print(f"[ok] Built test runner at {OUT}")
