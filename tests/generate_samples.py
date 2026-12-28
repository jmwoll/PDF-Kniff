#!/usr/bin/env python3
"""Generate realistic test PDFs covering classic xref, PDF 1.5 XRef+ObjStm+PNG predictor,
incremental updates (/Prev), inherited attributes, existing annotations, and compressible bloat."""
import pathlib
import struct
import zlib

FIXTURES = pathlib.Path(__file__).resolve().parent / "fixtures"
FIXTURES.mkdir(parents=True, exist_ok=True)


def make_page_content(title: str, subtitle: str, r: float, g: float, b: float, pad_repeats: int = 0) -> bytes:
    lines = [
        f"q {r:.2f} {g:.2f} {b:.2f} rg 40 700 532 60 re f Q",
        "BT /F1 24 Tf 1 1 1 rg 56 722 Td (" + title + ") Tj ET",
        "BT /F1 13 Tf 0.15 0.15 0.15 rg 56 660 Td (" + subtitle + ") Tj ET",
        "0.85 0.88 0.94 RG 2 w 40 40 532 640 re S",
    ]
    # Add harmless repeated PDF comments/whitespace to simulate bloated uncompressed streams
    for i in range(pad_repeats):
        lines.append(f"% padding line {i:04d} to test FlateDecode minification compression ratio")
    return ("\n".join(lines) + "\n").encode("latin1")


def write_classic_pdf(path: pathlib.Path) -> None:
    """PDF 1.4 classic xref, inherited /MediaBox & /Resources, existing /Text annot, /PieceInfo bloat."""
    objs = {}
    objs[1] = b"<< /Type /Catalog /Pages 2 0 R /Metadata 9 0 R >>"
    # Inherited MediaBox & Resources on /Pages node!
    objs[2] = (
        b"<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 "
        b"/MediaBox [0 0 612 792] "
        b"/Resources << /Font << /F1 5 0 R >> >> >>"
    )
    objs[3] = b"<< /Type /Page /Parent 2 0 R /Contents 6 0 R /Annots [8 0 R] /PieceInfo << /App (HugePrivateBlob) >> >>"
    objs[4] = b"<< /Type /Page /Parent 2 0 R /Contents 7 0 R >>"
    objs[5] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"

    c1 = make_page_content("Classic PDF - Page 1", "Inherited MediaBox + Resources + Existing Note", 0.18, 0.42, 0.82, pad_repeats=120)
    c2 = make_page_content("Classic PDF - Page 2", "Uncompressed bloated stream for minification test", 0.16, 0.58, 0.44, pad_repeats=120)
    objs[6] = f"<< /Length {len(c1)} >>\nstream\n".encode() + c1 + b"\nendstream"
    objs[7] = f"<< /Length {len(c2)} >>\nstream\n".encode() + c2 + b"\nendstream"
    objs[8] = (
        b"<< /Type /Annot /Subtype /Text /Rect [480 710 504 734] "
        b"/Contents (Existing note from Classic PDF) /T (Alice) /C [1 0.9 0.2] /Name /Note /P 3 0 R >>"
    )
    xmp = (b"<?xpacket begin=''?><x:xmpmeta>" + b" " * 1200 + b"</x:xmpmeta><?xpacket end='w'?>")
    objs[9] = f"<< /Type /Metadata /Subtype /XML /Length {len(xmp)} >>\nstream\n".encode() + xmp + b"\nendstream"

    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = {}
    for num in sorted(objs):
        offsets[num] = len(out)
        out += f"{num} 0 obj\n".encode() + objs[num] + b"\nendobj\n"

    xref_off = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    for num in range(1, len(objs) + 1):
        out += f"{offsets[num]:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_off}\n%%EOF\n".encode()
    path.write_bytes(bytes(out))


def write_pdf15_objstm_pdf(path: pathlib.Path) -> None:
    """PDF 1.5 with Flate-compressed /ObjStm, Flate /XRef stream + PNG Up predictor (/Predictor 12),
    rotated page 2, and a duplicated stream to test SHA-256 deduplication."""
    # Identical large logo/pattern stream referenced on both pages (tests dedup!)
    shared_payload = (b"q 0.95 0.95 0.98 rg 60 120 492 480 re f Q\n" + b"% shared background payload\n" * 160)
    shared_comp = zlib.compress(shared_payload, level=1)  # weak compression level=1 to test recompression

    c1 = zlib.compress(make_page_content("PDF 1.5 ObjStm - Page 1", "Parsed from compressed /ObjStm + PNG-predicted /XRef", 0.56, 0.24, 0.72), level=1)
    c2 = zlib.compress(make_page_content("PDF 1.5 ObjStm - Page 2", "Includes duplicate stream + 90-degree rotation", 0.80, 0.36, 0.18), level=1)

    # Objects 1..5 live inside ObjStm (object 10)
    packed = {
        1: b"<</Type/Catalog/Pages 2 0 R>>",
        2: b"<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>",
        3: b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 5 0 R>>>>/Contents[8 0 R 6 0 R]>>",
        4: b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Rotate 90/Resources<</Font<</F1 5 0 R>>>>/Contents[9 0 R 7 0 R]>>",
        5: b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold>>",
    }
    # Objects 6..9 are direct streams (8 and 9 are identical duplicates!)
    direct = {
        6: f"<</Filter/FlateDecode/Length {len(c1)}>>\nstream\n".encode() + c1 + b"\nendstream",
        7: f"<</Filter/FlateDecode/Length {len(c2)}>>\nstream\n".encode() + c2 + b"\nendstream",
        8: f"<</Filter/FlateDecode/Length {len(shared_comp)}>>\nstream\n".encode() + shared_comp + b"\nendstream",
        9: f"<</Filter/FlateDecode/Length {len(shared_comp)}>>\nstream\n".encode() + shared_comp + b"\nendstream",
    }

    out = bytearray(b"%PDF-1.5\n%\xe2\xe3\xcf\xd3\n")
    xref_entries = {0: (0, 0, 65535)}

    for num, body in direct.items():
        xref_entries[num] = (1, len(out), 0)
        out += f"{num} 0 obj\n".encode() + body + b"\nendobj\n"

    # Build ObjStm (obj 10)
    hdr_parts = []
    body_parts = []
    rel = 0
    for idx, num in enumerate(sorted(packed)):
        b = packed[num]
        hdr_parts.append(f"{num} {rel}")
        body_parts.append(b + b"\n")
        xref_entries[num] = (2, 10, idx)
        rel += len(b) + 1
    hdr_bytes = (" ".join(hdr_parts) + "\n").encode("ascii")
    objstm_raw = hdr_bytes + b"".join(body_parts)
    objstm_comp = zlib.compress(objstm_raw)
    xref_entries[10] = (1, len(out), 0)
    out += (
        f"10 0 obj\n<</Type/ObjStm/N {len(packed)}/First {len(hdr_bytes)}/Filter/FlateDecode/Length {len(objstm_comp)}>>\nstream\n".encode()
        + objstm_comp
        + b"\nendstream\nendobj\n"
    )

    # Build XRef stream (obj 11) with PNG Up predictor (Predictor 12, Columns 6, W [1 3 2])
    xref_off = len(out)
    xref_entries[11] = (1, xref_off, 0)
    size = 12
    rows = []
    for i in range(size):
        t, f1, f2 = xref_entries[i]
        row = bytes([t, (f1 >> 16) & 0xff, (f1 >> 8) & 0xff, f1 & 0xff, (f2 >> 8) & 0xff, f2 & 0xff])
        rows.append(row)
    # Apply PNG Up filter (filter byte = 2)
    encoded_rows = bytearray()
    prev = bytes(6)
    for row in rows:
        encoded_rows.append(2)  # PNG Up
        for j in range(6):
            encoded_rows.append((row[j] - prev[j]) & 0xff)
        prev = row
    xref_comp = zlib.compress(bytes(encoded_rows))
    out += (
        f"11 0 obj\n<</Type/XRef/Size {size}/W[1 3 2]/Root 1 0 R"
        f"/Filter/FlateDecode/DecodeParms<</Predictor 12/Columns 6>>"
        f"/Length {len(xref_comp)}>>\nstream\n".encode()
        + xref_comp
        + f"\nendstream\nendobj\nstartxref\n{xref_off}\n%%EOF\n".encode()
    )
    path.write_bytes(bytes(out))


def write_incremental_pdf(path: pathlib.Path) -> None:
    """PDF with an incremental update (/Prev) leaving behind dead obsolete revision objects."""
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets1 = {}
    dead_c = make_page_content("OBSOLETE REVISION", "Should be replaced by incremental update", 0.9, 0.1, 0.1, pad_repeats=180)
    objs1 = {
        1: b"<< /Type /Catalog /Pages 2 0 R >>",
        2: b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        3: b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        4: b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
        5: f"<< /Length {len(dead_c)} >>\nstream\n".encode() + dead_c + b"\nendstream",
    }
    for num in sorted(objs1):
        offsets1[num] = len(out)
        out += f"{num} 0 obj\n".encode() + objs1[num] + b"\nendobj\n"
    xref1 = len(out)
    out += b"xref\n0 6\n0000000000 65535 f \n"
    for num in range(1, 6):
        out += f"{offsets1[num]:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref1}\n%%EOF\n".encode()

    # Incremental update: replace content of page 1 (obj 5) and add page 2 (obj 6, 7), update /Pages (obj 2)
    live_c1 = make_page_content("Incremental PDF - Page 1 (Updated)", "Dead revision should be garbage collected on export", 0.12, 0.50, 0.62)
    live_c2 = make_page_content("Incremental PDF - Page 2 (Appended)", "Added via /Prev incremental update", 0.24, 0.34, 0.52)
    offsets2 = {}
    objs2 = {
        2: b"<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>",
        5: f"<< /Length {len(live_c1)} >>\nstream\n".encode() + live_c1 + b"\nendstream",
        6: b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>",
        7: f"<< /Length {len(live_c2)} >>\nstream\n".encode() + live_c2 + b"\nendstream",
    }
    for num in sorted(objs2):
        offsets2[num] = len(out)
        out += f"{num} 0 obj\n".encode() + objs2[num] + b"\nendobj\n"
    xref2 = len(out)
    out += (
        f"xref\n"
        f"2 1\n{offsets2[2]:010d} 00000 n \n"
        f"5 3\n{offsets2[5]:010d} 00000 n \n{offsets2[6]:010d} 00000 n \n{offsets2[7]:010d} 00000 n \n"
        f"trailer\n<< /Size 8 /Root 1 0 R /Prev {xref1} >>\nstartxref\n{xref2}\n%%EOF\n"
    ).encode()
    path.write_bytes(bytes(out))


if __name__ == "__main__":
    write_classic_pdf(FIXTURES / "sample_classic_2p.pdf")
    write_pdf15_objstm_pdf(FIXTURES / "sample_pdf15_objstm_2p.pdf")
    write_incremental_pdf(FIXTURES / "sample_incremental_2p.pdf")
    for p in sorted(FIXTURES.glob("*.pdf")):
        print(f"[ok] {p.name}: {p.stat().st_size} bytes")
