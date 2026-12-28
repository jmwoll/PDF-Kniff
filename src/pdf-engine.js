/*
 * PDF-Kniff Pure-JS PDF Engine
 * Zero external dependencies. Operates strictly on local Uint8Array buffers.
 *
 * Capabilities:
 *  - Full PDF 1.0 - 2.0 parsing (classic xref, incremental /Prev, hybrid /XRefStm,
 *    PDF 1.5+ /XRef streams, /ObjStm compressed object streams, Flate + PNG/TIFF predictors)
 *  - Page tree flattening with inherited /MediaBox, /CropBox, /Resources, /Rotate
 *  - Multi-PDF concatenation, arbitrary reordering, deletion, rotation
 *  - Cycle-safe deep object cloning & ID remapping (prevents deleted pages from leaking)
 *  - Unicode comment annotations (/Subtype /Text sticky notes & /Subtype /FreeText boxes)
 *  - Lossless minification: reachability GC, SHA-256 stream deduplication,
 *    Flate recompression, PDF 1.5 /ObjStm + /XRef stream compaction, bloat stripping
 */
(function (root) {
  "use strict";

  // =========================================================================
  // 1. Pure-JS SHA-256 (FIPS 180-4, works on HTTPS and file:// origins)
  // =========================================================================
  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  function sha256Hex(chunks) {
    let totalLen = 0;
    for (let i = 0; i < chunks.length; i++) totalLen += chunks[i].length;
    const paddedLen = ((totalLen + 9 + 63) >> 6) << 6;
    const buf = new Uint8Array(paddedLen);
    let pos = 0;
    for (let i = 0; i < chunks.length; i++) {
      buf.set(chunks[i], pos);
      pos += chunks[i].length;
    }
    buf[totalLen] = 0x80;
    const bitLenHi = Math.floor(totalLen / 0x20000000);
    const bitLenLo = (totalLen << 3) >>> 0;
    const view = new DataView(buf.buffer);
    view.setUint32(paddedLen - 8, bitLenHi, false);
    view.setUint32(paddedLen - 4, bitLenLo, false);

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    for (let off = 0; off < paddedLen; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
        const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    const hs = [h0, h1, h2, h3, h4, h5, h6, h7];
    let hex = "";
    for (let i = 0; i < 8; i++) hex += hs[i].toString(16).padStart(8, "0");
    return hex;
  }

  // =========================================================================
  // 2. Byte / Stream Helpers & Compression (Browser CompressionStream)
  // =========================================================================
  const asciiEncoder = new TextEncoder();

  function asciiBytes(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }

  function bytesToLatin1(bytes) {
    let s = "";
    const CHUNK = 8192;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const sub = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
      s += String.fromCharCode.apply(null, sub);
    }
    return s;
  }

  function concatBytes(parts) {
    let total = 0;
    for (let i = 0; i < parts.length; i++) total += parts[i].length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < parts.length; i++) {
      out.set(parts[i], offset);
      offset += parts[i].length;
    }
    return out;
  }

  async function runStreamTransform(data, StreamCtor, format) {
    const stream = new StreamCtor(format);
    const writer = stream.writable.getWriter();
    const writePromise = writer.write(data).then(() => writer.close());
    const reader = stream.readable.getReader();
    const chunks = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
    await writePromise;
    return concatBytes(chunks);
  }

  async function zlibCompress(bytes) {
    if (typeof CompressionStream === "undefined") {
      throw new Error("Browser does not support CompressionStream('deflate').");
    }
    return runStreamTransform(bytes, CompressionStream, "deflate");
  }

  async function zlibDecompress(bytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("Browser does not support DecompressionStream('deflate').");
    }
    try {
      return await runStreamTransform(bytes, DecompressionStream, "deflate");
    } catch (err) {
      // Fallback for streams with trailing garbage or missing Adler-32 trailer
      if (bytes.length >= 2) {
        const cmf = bytes[0];
        const flg = bytes[1];
        if ((cmf & 0x0f) === 8 && (((cmf << 8) | flg) % 31 === 0)) {
          const headerLen = (flg & 0x20) ? 6 : 2;
          if (bytes.length > headerLen) {
            return await runStreamTransform(bytes.subarray(headerLen), DecompressionStream, "deflate-raw");
          }
        }
      }
      // Last resort: try deflate-raw directly
      try {
        return await runStreamTransform(bytes, DecompressionStream, "deflate-raw");
      } catch {
        throw err;
      }
    }
  }

  function decodeASCIIHex(bytes) {
    const out = [];
    let hi = -1;
    for (let i = 0; i < bytes.length; i++) {
      const c = bytes[i];
      if (c === 0x3e) break; // '>'
      let v = -1;
      if (c >= 0x30 && c <= 0x39) v = c - 0x30;
      else if (c >= 0x41 && c <= 0x46) v = c - 0x37;
      else if (c >= 0x61 && c <= 0x66) v = c - 0x57;
      else continue;
      if (hi < 0) hi = v;
      else {
        out.push((hi << 4) | v);
        hi = -1;
      }
    }
    if (hi >= 0) out.push(hi << 4);
    return new Uint8Array(out);
  }

  function decodeASCII85(bytes) {
    const out = [];
    const group = [];
    for (let i = 0; i < bytes.length; i++) {
      const c = bytes[i];
      if (c === 0x7e) break; // '~>'
      if (c <= 0x20) continue;
      if (c === 0x7a && group.length === 0) {
        out.push(0, 0, 0, 0);
        continue;
      }
      if (c < 0x21 || c > 0x75) continue;
      group.push(c - 33);
      if (group.length === 5) {
        let val = 0;
        for (let j = 0; j < 5; j++) val = val * 85 + group[j];
        out.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
        group.length = 0;
      }
    }
    if (group.length > 1) {
      const pad = 5 - group.length;
      for (let j = 0; j < pad; j++) group.push(84);
      let val = 0;
      for (let j = 0; j < 5; j++) val = val * 85 + group[j];
      const rem = [
        (val >>> 24) & 0xff,
        (val >>> 16) & 0xff,
        (val >>> 8) & 0xff,
        val & 0xff,
      ];
      for (let j = 0; j < 4 - pad; j++) out.push(rem[j]);
    }
    return new Uint8Array(out);
  }

  function unapplyPredictor(data, params) {
    if (!params) return data;
    const predictor = params.getNum("Predictor", 1);
    if (predictor <= 1) return data;
    const colors = params.getNum("Colors", 1);
    const bpc = params.getNum("BitsPerComponent", 8);
    const columns = params.getNum("Columns", 1);
    const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
    const rowBytes = Math.ceil((columns * colors * bpc) / 8);

    if (predictor === 2) {
      // TIFF Predictor 2 (8-bit common case)
      if (bpc !== 8) return data;
      const out = new Uint8Array(data.length);
      const rows = Math.floor(data.length / rowBytes);
      for (let r = 0; r < rows; r++) {
        const base = r * rowBytes;
        for (let i = 0; i < rowBytes; i++) {
          const left = i >= bpp ? out[base + i - bpp] : 0;
          out[base + i] = (data[base + i] + left) & 0xff;
        }
      }
      return out;
    }

    if (predictor >= 10 && predictor <= 15) {
      // PNG Predictors
      const stride = rowBytes + 1;
      const rows = Math.floor(data.length / stride);
      const out = new Uint8Array(rows * rowBytes);
      for (let r = 0; r < rows; r++) {
        const srcBase = r * stride;
        const dstBase = r * rowBytes;
        const filter = data[srcBase];
        for (let i = 0; i < rowBytes; i++) {
          const raw = data[srcBase + 1 + i];
          const left = i >= bpp ? out[dstBase + i - bpp] : 0;
          const up = r > 0 ? out[dstBase - rowBytes + i] : 0;
          const upLeft = (r > 0 && i >= bpp) ? out[dstBase - rowBytes + i - bpp] : 0;
          let val;
          if (filter === 0) {
            val = raw;
          } else if (filter === 1) {
            val = (raw + left) & 0xff;
          } else if (filter === 2) {
            val = (raw + up) & 0xff;
          } else if (filter === 3) {
            val = (raw + ((left + up) >> 1)) & 0xff;
          } else if (filter === 4) {
            const p = left + up - upLeft;
            const pa = Math.abs(p - left);
            const pb = Math.abs(p - up);
            const pc = Math.abs(p - upLeft);
            const pr = (pa <= pb && pa <= pc) ? left : (pb <= pc ? up : upLeft);
            val = (raw + pr) & 0xff;
          } else {
            val = raw;
          }
          out[dstBase + i] = val;
        }
      }
      return out;
    }

    return data;
  }

  // =========================================================================
  // 3. PDF Object Model
  // =========================================================================
  class PdfNull {
    constructor() { this.type = "null"; }
  }
  const PDF_NULL = new PdfNull();

  class PdfBool {
    constructor(val) { this.type = "bool"; this.value = !!val; }
  }

  class PdfNum {
    constructor(val) { this.type = "num"; this.value = val; }
  }

  class PdfName {
    constructor(name) { this.type = "name"; this.name = name; }
  }

  class PdfString {
    constructor(bytes, isHex = false) {
      this.type = "str";
      this.bytes = bytes instanceof Uint8Array ? bytes : asciiBytes(String(bytes));
      this.isHex = isHex;
    }
    decodeText() {
      const b = this.bytes;
      if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
        // UTF-16BE
        let s = "";
        for (let i = 2; i + 1 < b.length; i += 2) {
          s += String.fromCharCode((b[i] << 8) | b[i + 1]);
        }
        return s;
      }
      if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) {
        return new TextDecoder("utf-8").decode(b.subarray(3));
      }
      // PDFDocEncoding / Latin-1
      return bytesToLatin1(b);
    }
    static fromText(str) {
      // Check if pure printable ASCII
      let isAscii = true;
      for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        if (code < 0x20 || code > 0x7e) {
          isAscii = false;
          break;
        }
      }
      if (isAscii) {
        return new PdfString(asciiBytes(str), false);
      }
      // UTF-16BE with BOM (handles full Unicode including umlauts & emojis)
      const out = new Uint8Array(2 + str.length * 2);
      out[0] = 0xfe;
      out[1] = 0xff;
      for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        out[2 + i * 2] = (code >> 8) & 0xff;
        out[3 + i * 2] = code & 0xff;
      }
      return new PdfString(out, true);
    }
  }

  class PdfRef {
    constructor(num, gen = 0) {
      this.type = "ref";
      this.num = num;
      this.gen = gen;
    }
  }

  class PdfArray {
    constructor(items = []) {
      this.type = "array";
      this.items = items;
    }
  }

  class PdfDict {
    constructor(entries = null) {
      this.type = "dict";
      this.map = new Map();
      if (entries) {
        for (const [k, v] of entries) this.map.set(k, v);
      }
    }
    get(key) { return this.map.get(key); }
    set(key, val) { this.map.set(key, val); return this; }
    has(key) { return this.map.has(key); }
    delete(key) { return this.map.delete(key); }
    getNum(key, def = 0) {
      const v = this.map.get(key);
      return (v && v.type === "num") ? v.value : def;
    }
    getName(key) {
      const v = this.map.get(key);
      return (v && v.type === "name") ? v.name : null;
    }
  }

  class PdfStream {
    constructor(dict, bytes) {
      this.type = "stream";
      this.dict = dict;
      this.bytes = bytes;
    }
  }

  // =========================================================================
  // 4. PDF Byte Lexer & Object Parser
  // =========================================================================
  function isWhitespace(b) {
    return b === 0x00 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x20;
  }

  function isDelimiter(b) {
    return (
      b === 0x28 || b === 0x29 || // ( )
      b === 0x3c || b === 0x3e || // < >
      b === 0x5b || b === 0x5d || // [ ]
      b === 0x7b || b === 0x7d || // { }
      b === 0x2f || b === 0x25    // / %
    );
  }

  function hexVal(b) {
    if (b >= 0x30 && b <= 0x39) return b - 0x30;
    if (b >= 0x41 && b <= 0x46) return b - 0x37;
    if (b >= 0x61 && b <= 0x66) return b - 0x57;
    return -1;
  }

  class PdfScanner {
    constructor(bytes, pos = 0) {
      this.bytes = bytes;
      this.pos = pos;
      this.len = bytes.length;
    }

    skipWS() {
      const b = this.bytes;
      const len = this.len;
      while (this.pos < len) {
        const c = b[this.pos];
        if (isWhitespace(c)) {
          this.pos++;
        } else if (c === 0x25) { // '%' comment until EOL
          this.pos++;
          while (this.pos < len && b[this.pos] !== 0x0a && b[this.pos] !== 0x0d) {
            this.pos++;
          }
        } else {
          break;
        }
      }
    }

    readKeyword() {
      this.skipWS();
      const start = this.pos;
      const b = this.bytes;
      while (this.pos < this.len && !isWhitespace(b[this.pos]) && !isDelimiter(b[this.pos])) {
        this.pos++;
      }
      return bytesToLatin1(b.subarray(start, this.pos));
    }

    readName() {
      // Assumes current byte is '/'
      this.pos++;
      const b = this.bytes;
      const out = [];
      while (this.pos < this.len && !isWhitespace(b[this.pos]) && !isDelimiter(b[this.pos])) {
        const c = b[this.pos++];
        if (c === 0x23 && this.pos + 1 < this.len) { // '#XX'
          const h1 = hexVal(b[this.pos]);
          const h2 = hexVal(b[this.pos + 1]);
          if (h1 >= 0 && h2 >= 0) {
            out.push((h1 << 4) | h2);
            this.pos += 2;
            continue;
          }
        }
        out.push(c);
      }
      return new PdfName(bytesToLatin1(new Uint8Array(out)));
    }

    readLiteralString() {
      // Assumes current byte is '('
      this.pos++;
      const b = this.bytes;
      const out = [];
      let depth = 1;
      while (this.pos < this.len && depth > 0) {
        const c = b[this.pos++];
        if (c === 0x5c) { // '\'
          if (this.pos >= this.len) break;
          const n = b[this.pos++];
          if (n === 0x6e) out.push(0x0a);       // \n
          else if (n === 0x72) out.push(0x0d);  // \r
          else if (n === 0x74) out.push(0x09);  // \t
          else if (n === 0x62) out.push(0x08);  // \b
          else if (n === 0x66) out.push(0x0c);  // \f
          else if (n === 0x28 || n === 0x29 || n === 0x5c) out.push(n);
          else if (n === 0x0d) {
            if (this.pos < this.len && b[this.pos] === 0x0a) this.pos++;
          } else if (n === 0x0a) {
            // line continuation
          } else if (n >= 0x30 && n <= 0x37) {
            let oct = n - 0x30;
            for (let k = 0; k < 2 && this.pos < this.len; k++) {
              const d = b[this.pos];
              if (d >= 0x30 && d <= 0x37) {
                oct = (oct << 3) | (d - 0x30);
                this.pos++;
              } else break;
            }
            out.push(oct & 0xff);
          } else {
            out.push(n);
          }
        } else if (c === 0x28) {
          depth++;
          out.push(c);
        } else if (c === 0x29) {
          depth--;
          if (depth > 0) out.push(c);
        } else if (c === 0x0d) {
          // PDF spec normalizes unescaped CR / CRLF to LF in literal strings
          if (this.pos < this.len && b[this.pos] === 0x0a) this.pos++;
          out.push(0x0a);
        } else {
          out.push(c);
        }
      }
      return new PdfString(new Uint8Array(out), false);
    }

    readHexString() {
      // Assumes current byte is '<'
      this.pos++;
      const b = this.bytes;
      const out = [];
      let hi = -1;
      while (this.pos < this.len) {
        const c = b[this.pos++];
        if (c === 0x3e) break; // '>'
        const v = hexVal(c);
        if (v < 0) continue;
        if (hi < 0) hi = v;
        else {
          out.push((hi << 4) | v);
          hi = -1;
        }
      }
      if (hi >= 0) out.push(hi << 4);
      return new PdfString(new Uint8Array(out), true);
    }

    readArray() {
      this.pos++; // '['
      const items = [];
      while (this.pos < this.len) {
        this.skipWS();
        if (this.pos >= this.len) break;
        if (this.bytes[this.pos] === 0x5d) { // ']'
          this.pos++;
          break;
        }
        const obj = this.readObject();
        if (obj === undefined) break;
        items.push(obj);
      }
      return new PdfArray(items);
    }

    readDict() {
      this.pos += 2; // '<<'
      const dict = new PdfDict();
      while (this.pos < this.len) {
        this.skipWS();
        if (this.pos + 1 < this.len && this.bytes[this.pos] === 0x3e && this.bytes[this.pos + 1] === 0x3e) {
          this.pos += 2;
          break;
        }
        if (this.pos >= this.len) break;
        const keyObj = this.readObject();
        if (!keyObj) break;
        if (keyObj.type !== "name") {
          // Recover from unexpected token
          continue;
        }
        const valObj = this.readObject();
        if (valObj === undefined) break;
        dict.set(keyObj.name, valObj);
      }
      return dict;
    }

    readObject() {
      this.skipWS();
      if (this.pos >= this.len) return undefined;
      const b = this.bytes;
      const c = b[this.pos];

      if (c === 0x2f) return this.readName();
      if (c === 0x28) return this.readLiteralString();
      if (c === 0x5b) return this.readArray();
      if (c === 0x3c) {
        if (this.pos + 1 < this.len && b[this.pos + 1] === 0x3c) return this.readDict();
        return this.readHexString();
      }
      if (c === 0x3e || c === 0x5d) return undefined;

      // Read regular token (number, bool, null, ref, or keyword)
      const start = this.pos;
      while (this.pos < this.len && !isWhitespace(b[this.pos]) && !isDelimiter(b[this.pos])) {
        this.pos++;
      }
      const tok = bytesToLatin1(b.subarray(start, this.pos));
      if (!tok) return undefined;
      if (tok === "null") return PDF_NULL;
      if (tok === "true") return new PdfBool(true);
      if (tok === "false") return new PdfBool(false);

      // Check number (and possible indirect reference: int int R)
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) {
        const num = Number(tok);
        if (Number.isInteger(num) && num >= 0 && !tok.includes(".") && !tok.includes("+") && !tok.includes("-")) {
          const saved = this.pos;
          this.skipWS();
          const p1 = this.pos;
          while (this.pos < this.len && b[this.pos] >= 0x30 && b[this.pos] <= 0x39) this.pos++;
          if (this.pos > p1 && this.pos < this.len && isWhitespace(b[this.pos])) {
            const genStr = bytesToLatin1(b.subarray(p1, this.pos));
            this.skipWS();
            if (this.pos < this.len && b[this.pos] === 0x52) { // 'R'
              const nextPos = this.pos + 1;
              if (nextPos >= this.len || isWhitespace(b[nextPos]) || isDelimiter(b[nextPos])) {
                this.pos = nextPos;
                return new PdfRef(num, parseInt(genStr, 10));
              }
            }
          }
          this.pos = saved;
        }
        return new PdfNum(num);
      }

      return { type: "keyword", value: tok };
    }
  }

  function indexOfBytes(haystack, needle, from = 0) {
    const hLen = haystack.length;
    const nLen = needle.length;
    if (nLen === 0) return from;
    outer: for (let i = from; i <= hLen - nLen; i++) {
      for (let j = 0; j < nLen; j++) {
        if (haystack[i + j] !== needle[j]) continue outer;
      }
      return i;
    }
    return -1;
  }

  function lastIndexOfBytes(haystack, needle, from = haystack.length - needle.length) {
    const nLen = needle.length;
    const start = Math.min(from, haystack.length - nLen);
    outer: for (let i = start; i >= 0; i--) {
      for (let j = 0; j < nLen; j++) {
        if (haystack[i + j] !== needle[j]) continue outer;
      }
      return i;
    }
    return -1;
  }

  const BYTES_PDF_HDR = asciiBytes("%PDF-");
  const BYTES_STARTXREF = asciiBytes("startxref");
  const BYTES_ENDSTREAM = asciiBytes("endstream");
  const BYTES_STREAM = asciiBytes("stream");

  // =========================================================================
  // 5. PDF Document Parser
  // =========================================================================
  class PdfDocument {
    constructor(bytes, filename = "document.pdf") {
      this.rawBytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      this.filename = filename;
      this.headerOffset = 0;
      this.xref = new Map();       // objNum -> { type: 1, offset, gen } | { type: 2, stmObj, index } | { type: 0 }
      this.trailer = null;         // merged PdfDict
      this.objCache = new Map();   // objNum -> parsed PdfObj
      this.objStmCache = new Map();// stmObjNum -> Map(objNum -> PdfObj)
      this.pages = [];             // [{ ref, dict, mediaBox, cropBox, rotate, resources, annotations }]
    }

    async parse() {
      const hdrIdx = indexOfBytes(this.rawBytes, BYTES_PDF_HDR, 0);
      if (hdrIdx < 0 || hdrIdx > 1024) {
        throw new Error(`"${this.filename}" does not start with a valid %PDF- header.`);
      }
      this.headerOffset = hdrIdx;

      const startXrefPos = lastIndexOfBytes(this.rawBytes, BYTES_STARTXREF, this.rawBytes.length);
      let loadedXref = false;

      if (startXrefPos >= 0) {
        const sc = new PdfScanner(this.rawBytes, startXrefPos + BYTES_STARTXREF.length);
        const offsetObj = sc.readObject();
        if (offsetObj && offsetObj.type === "num" && offsetObj.value >= 0) {
          try {
            await this._loadXrefChain(offsetObj.value);
            loadedXref = true;
          } catch (e) {
            // Fall through to full-file recovery scan
            loadedXref = false;
          }
        }
      }

      if (!loadedXref || !this.trailer || !this.trailer.has("Root")) {
        this._recoverXrefByScan();
      }

      if (!this.trailer || !this.trailer.has("Root")) {
        throw new Error(`Could not locate PDF catalog (/Root) in "${this.filename}".`);
      }
      if (this.trailer.has("Encrypt") && this.trailer.get("Encrypt").type !== "null") {
        throw new Error(`"${this.filename}" is encrypted/password-protected. Encrypted PDFs are not supported.`);
      }

      await this._loadPages();
      return this;
    }

    async _loadXrefChain(startOffset) {
      const visited = new Set();
      const queue = [startOffset];
      while (queue.length > 0) {
        const relOff = queue.shift();
        if (visited.has(relOff)) continue;
        visited.add(relOff);
        const absOff = this.headerOffset + relOff;
        if (absOff < 0 || absOff >= this.rawBytes.length) {
          throw new Error(`Invalid xref offset ${relOff}`);
        }
        const sc = new PdfScanner(this.rawBytes, absOff);
        sc.skipWS();
        const peek = bytesToLatin1(this.rawBytes.subarray(sc.pos, Math.min(sc.pos + 4, this.rawBytes.length)));
        if (peek === "xref") {
          const trailer = this._parseClassicXref(sc);
          if (!this.trailer) {
            this.trailer = trailer;
          } else {
            for (const [k, v] of trailer.map) {
              if (!this.trailer.has(k)) this.trailer.set(k, v);
            }
          }
          if (trailer.has("XRefStm")) {
            const stmOff = trailer.getNum("XRefStm", -1);
            if (stmOff >= 0) queue.push(stmOff);
          }
          if (trailer.has("Prev")) {
            const prevOff = trailer.getNum("Prev", -1);
            if (prevOff >= 0) queue.push(prevOff);
          }
        } else {
          // PDF 1.5 Cross-Reference Stream
          const xrefStm = await this._parseIndirectObjectAt(absOff, true);
          if (!xrefStm || xrefStm.type !== "stream" || xrefStm.dict.getName("Type") !== "XRef") {
            throw new Error(`Expected XRef stream at offset ${relOff}`);
          }
          await this._parseXrefStream(xrefStm);
          if (!this.trailer) {
            this.trailer = xrefStm.dict;
          } else {
            for (const [k, v] of xrefStm.dict.map) {
              if (!this.trailer.has(k)) this.trailer.set(k, v);
            }
          }
          if (xrefStm.dict.has("Prev")) {
            const prevOff = xrefStm.dict.getNum("Prev", -1);
            if (prevOff >= 0) queue.push(prevOff);
          }
        }
      }
    }

    _parseClassicXref(sc) {
      const kw = sc.readKeyword();
      if (kw !== "xref") throw new Error("Expected 'xref'");
      while (sc.pos < sc.len) {
        sc.skipWS();
        const saved = sc.pos;
        const firstTok = sc.readKeyword();
        if (firstTok === "trailer") {
          const dict = sc.readObject();
          if (!dict || dict.type !== "dict") throw new Error("Invalid trailer dictionary");
          return dict;
        }
        const firstObj = parseInt(firstTok, 10);
        const countTok = sc.readKeyword();
        const count = parseInt(countTok, 10);
        if (Number.isNaN(firstObj) || Number.isNaN(count)) {
          sc.pos = saved;
          break;
        }
        for (let i = 0; i < count; i++) {
          const offStr = sc.readKeyword();
          const genStr = sc.readKeyword();
          const flag = sc.readKeyword();
          const objNum = firstObj + i;
          if (!this.xref.has(objNum)) {
            if (flag === "n") {
              this.xref.set(objNum, {
                type: 1,
                offset: parseInt(offStr, 10),
                gen: parseInt(genStr, 10),
              });
            } else {
              this.xref.set(objNum, { type: 0 });
            }
          }
        }
      }
      throw new Error("Missing trailer after xref table");
    }

    async _parseXrefStream(streamObj) {
      const dict = streamObj.dict;
      const decoded = await this.decodeStream(streamObj);
      const wArr = dict.get("W");
      if (!wArr || wArr.type !== "array" || wArr.items.length < 3) {
        throw new Error("Invalid /W array in XRef stream");
      }
      const w0 = wArr.items[0].value | 0;
      const w1 = wArr.items[1].value | 0;
      const w2 = wArr.items[2].value | 0;
      const entrySize = w0 + w1 + w2;
      const size = dict.getNum("Size", 0);

      let indexPairs = [];
      const idxObj = dict.get("Index");
      if (idxObj && idxObj.type === "array" && idxObj.items.length >= 2) {
        for (let i = 0; i + 1 < idxObj.items.length; i += 2) {
          indexPairs.push([idxObj.items[i].value | 0, idxObj.items[i + 1].value | 0]);
        }
      } else {
        indexPairs.push([0, size]);
      }

      const readUint = (buf, off, len) => {
        let v = 0;
        for (let i = 0; i < len; i++) v = v * 256 + buf[off + i];
        return v;
      };

      let pos = 0;
      for (const [startObj, count] of indexPairs) {
        for (let i = 0; i < count; i++) {
          if (pos + entrySize > decoded.length) break;
          const type = w0 === 0 ? 1 : readUint(decoded, pos, w0);
          const f1 = readUint(decoded, pos + w0, w1);
          const f2 = readUint(decoded, pos + w0 + w1, w2);
          pos += entrySize;

          const objNum = startObj + i;
          if (!this.xref.has(objNum)) {
            if (type === 0) {
              this.xref.set(objNum, { type: 0 });
            } else if (type === 1) {
              this.xref.set(objNum, { type: 1, offset: f1, gen: f2 });
            } else if (type === 2) {
              this.xref.set(objNum, { type: 2, stmObj: f1, index: f2 });
            }
          }
        }
      }
    }

    _recoverXrefByScan() {
      // Fallback scanner for files with broken xref offsets
      const b = this.rawBytes;
      const str = bytesToLatin1(b);
      const objRe = /(?:^|[\r\n])\s*(\d+)\s+(\d+)\s+obj\b/g;
      let m;
      while ((m = objRe.exec(str)) !== null) {
        const objNum = parseInt(m[1], 10);
        const gen = parseInt(m[2], 10);
        const off = m.index + (m[0].length - m[0].trimStart().length) - this.headerOffset;
        this.xref.set(objNum, { type: 1, offset: Math.max(0, off), gen });
      }
      const trIdx = lastIndexOfBytes(b, asciiBytes("trailer"), b.length);
      if (trIdx >= 0) {
        const sc = new PdfScanner(b, trIdx + 7);
        const d = sc.readObject();
        if (d && d.type === "dict") this.trailer = d;
      }
    }

    async _parseIndirectObjectAt(absOff, isXrefSelf = false) {
      const sc = new PdfScanner(this.rawBytes, absOff);
      const numObj = sc.readObject();
      const genObj = sc.readObject();
      const kw = sc.readKeyword();
      if (!numObj || !genObj || kw !== "obj") {
        return PDF_NULL;
      }
      const val = sc.readObject();
      if (!val) return PDF_NULL;

      if (val.type === "dict") {
        const saved = sc.pos;
        sc.skipWS();
        const nextKw = bytesToLatin1(this.rawBytes.subarray(sc.pos, Math.min(sc.pos + 6, this.rawBytes.length)));
        if (nextKw === "stream") {
          sc.pos += 6;
          // Tolerate trailing spaces before EOL in non-conforming producers
          while (sc.pos < sc.len && this.rawBytes[sc.pos] === 0x20) sc.pos++;
          // Spec: exactly CRLF or LF after 'stream'
          if (sc.pos < sc.len && this.rawBytes[sc.pos] === 0x0d) {
            sc.pos++;
            if (sc.pos < sc.len && this.rawBytes[sc.pos] === 0x0a) sc.pos++;
          } else if (sc.pos < sc.len && this.rawBytes[sc.pos] === 0x0a) {
            sc.pos++;
          }
          const streamStart = sc.pos;
          let streamLen = -1;
          const lenObj = val.get("Length");
          if (lenObj) {
            if (lenObj.type === "num") {
              streamLen = lenObj.value;
            } else if (lenObj.type === "ref" && !isXrefSelf) {
              const resolved = await this.getObject(lenObj.num);
              if (resolved && resolved.type === "num") streamLen = resolved.value;
            }
          }

          let streamEnd = -1;
          if (streamLen >= 0 && streamStart + streamLen <= this.rawBytes.length) {
            // Verify 'endstream' follows within a small whitespace window
            let check = streamStart + streamLen;
            while (check < this.rawBytes.length && check < streamStart + streamLen + 16 && isWhitespace(this.rawBytes[check])) {
              check++;
            }
            const tag = bytesToLatin1(this.rawBytes.subarray(check, Math.min(check + 9, this.rawBytes.length)));
            if (tag === "endstream") {
              streamEnd = streamStart + streamLen;
            }
          }

          if (streamEnd < 0) {
            const endIdx = indexOfBytes(this.rawBytes, BYTES_ENDSTREAM, streamStart);
            if (endIdx < 0) {
              streamEnd = this.rawBytes.length;
            } else {
              streamEnd = endIdx;
              if (streamEnd > streamStart && this.rawBytes[streamEnd - 1] === 0x0a) streamEnd--;
              if (streamEnd > streamStart && this.rawBytes[streamEnd - 1] === 0x0d) streamEnd--;
            }
          }

          const streamBytes = this.rawBytes.subarray(streamStart, streamEnd);
          return new PdfStream(val, streamBytes);
        }
        sc.pos = saved;
      }
      return val;
    }

    async _loadObjectStream(stmObjNum) {
      if (this.objStmCache.has(stmObjNum)) return this.objStmCache.get(stmObjNum);
      const stm = await this.getObject(stmObjNum);
      const map = new Map();
      this.objStmCache.set(stmObjNum, map);
      if (!stm || stm.type !== "stream") return map;

      const n = stm.dict.getNum("N", 0);
      const first = stm.dict.getNum("First", 0);
      const decoded = await this.decodeStream(stm);
      const hdrScanner = new PdfScanner(decoded, 0);
      const pairs = [];
      for (let i = 0; i < n; i++) {
        const oNum = hdrScanner.readObject();
        const oRel = hdrScanner.readObject();
        if (!oNum || !oRel || oNum.type !== "num" || oRel.type !== "num") break;
        pairs.push([oNum.value | 0, oRel.value | 0]);
      }
      for (let i = 0; i < pairs.length; i++) {
        const [objNum, relOff] = pairs[i];
        const objScanner = new PdfScanner(decoded, first + relOff);
        const parsed = objScanner.readObject();
        map.set(objNum, parsed !== undefined ? parsed : PDF_NULL);
      }
      return map;
    }

    async getObject(objNum) {
      if (this.objCache.has(objNum)) return this.objCache.get(objNum);
      const entry = this.xref.get(objNum);
      if (!entry || entry.type === 0) return PDF_NULL;

      // Guard against circular indirect references during resolution
      this.objCache.set(objNum, PDF_NULL);

      let obj = PDF_NULL;
      if (entry.type === 1) {
        obj = await this._parseIndirectObjectAt(this.headerOffset + entry.offset);
      } else if (entry.type === 2) {
        const stmMap = await this._loadObjectStream(entry.stmObj);
        obj = stmMap.get(objNum) || PDF_NULL;
      }
      this.objCache.set(objNum, obj);
      return obj;
    }

    async resolve(obj) {
      let cur = obj;
      const seen = new Set();
      while (cur && cur.type === "ref") {
        if (seen.has(cur.num)) return PDF_NULL;
        seen.add(cur.num);
        cur = await this.getObject(cur.num);
      }
      return cur;
    }

    async decodeStream(streamObj) {
      let data = streamObj.bytes;
      const filterObj = await this.resolve(streamObj.dict.get("Filter"));
      if (!filterObj || filterObj.type === "null") return data;

      const filters = [];
      if (filterObj.type === "name") filters.push(filterObj.name);
      else if (filterObj.type === "array") {
        for (const item of filterObj.items) {
          const r = await this.resolve(item);
          if (r && r.type === "name") filters.push(r.name);
        }
      }

      const parmsObj = await this.resolve(streamObj.dict.get("DecodeParms"));
      const parmsList = [];
      if (parmsObj && parmsObj.type === "dict") {
        parmsList.push(parmsObj);
      } else if (parmsObj && parmsObj.type === "array") {
        for (const item of parmsObj.items) {
          const r = await this.resolve(item);
          parmsList.push(r && r.type === "dict" ? r : null);
        }
      }

      for (let i = 0; i < filters.length; i++) {
        const f = filters[i];
        const p = parmsList[i] || null;
        if (f === "FlateDecode" || f === "Fl") {
          data = await zlibDecompress(data);
          data = unapplyPredictor(data, p);
        } else if (f === "ASCIIHexDecode" || f === "AHx") {
          data = decodeASCIIHex(data);
        } else if (f === "ASCII85Decode" || f === "A85") {
          data = decodeASCII85(data);
        } else {
          throw new Error(`Unsupported stream filter for decoding: /${f}`);
        }
      }
      return data;
    }

    async _extractRect(obj) {
      const r = await this.resolve(obj);
      if (!r || r.type !== "array" || r.items.length < 4) return null;
      const nums = [];
      for (let i = 0; i < 4; i++) {
        const v = await this.resolve(r.items[i]);
        nums.push(v && v.type === "num" ? v.value : 0);
      }
      return nums;
    }

    async _loadPages() {
      const rootRef = this.trailer.get("Root");
      const catalog = await this.resolve(rootRef);
      if (!catalog || catalog.type !== "dict") {
        throw new Error(`Invalid /Root catalog in "${this.filename}".`);
      }
      const pagesRef = catalog.get("Pages");
      const visited = new Set();

      const walk = async (nodeRefOrDict, inherited) => {
        const objNum = nodeRefOrDict && nodeRefOrDict.type === "ref" ? nodeRefOrDict.num : null;
        if (objNum !== null) {
          if (visited.has(objNum)) return;
          visited.add(objNum);
        }
        const dict = await this.resolve(nodeRefOrDict);
        if (!dict || dict.type !== "dict") return;

        const nextInherited = {
          MediaBox: dict.has("MediaBox") ? dict.get("MediaBox") : inherited.MediaBox,
          CropBox: dict.has("CropBox") ? dict.get("CropBox") : inherited.CropBox,
          Resources: dict.has("Resources") ? dict.get("Resources") : inherited.Resources,
          Rotate: dict.has("Rotate") ? dict.get("Rotate") : inherited.Rotate,
        };

        const typeName = dict.getName("Type");
        if (typeName === "Pages" || (dict.has("Kids") && typeName !== "Page")) {
          const kids = await this.resolve(dict.get("Kids"));
          if (kids && kids.type === "array") {
            for (const kid of kids.items) {
              await walk(kid, nextInherited);
            }
          }
        } else if (typeName === "Page") {
          const mediaBox = (await this._extractRect(nextInherited.MediaBox)) || [0, 0, 612, 792];
          const cropBox = (await this._extractRect(nextInherited.CropBox)) || mediaBox.slice();
          const rotObj = await this.resolve(nextInherited.Rotate);
          const rotate = rotObj && rotObj.type === "num" ? (((rotObj.value % 360) + 360) % 360) : 0;

          // Extract existing Text / FreeText comments for UI inspection
          const existingComments = [];
          const annotsObj = await this.resolve(dict.get("Annots"));
          if (annotsObj && annotsObj.type === "array") {
            for (const aItem of annotsObj.items) {
              const aDict = await this.resolve(aItem);
              if (!aDict || aDict.type !== "dict") continue;
              const sub = aDict.getName("Subtype");
              if (sub === "Text" || sub === "FreeText") {
                const rect = (await this._extractRect(aDict.get("Rect"))) || [72, 720, 96, 744];
                const contentsObj = await this.resolve(aDict.get("Contents"));
                const authorObj = await this.resolve(aDict.get("T"));
                const colorObj = await this.resolve(aDict.get("C"));
                let color = [1, 0.88, 0.25];
                if (colorObj && colorObj.type === "array" && colorObj.items.length >= 3) {
                  color = [
                    colorObj.items[0].value ?? 1,
                    colorObj.items[1].value ?? 0.88,
                    colorObj.items[2].value ?? 0.25,
                  ];
                }
                existingComments.push({
                  subtype: sub,
                  rect,
                  text: contentsObj && contentsObj.type === "str" ? contentsObj.decodeText() : "",
                  author: authorObj && authorObj.type === "str" ? authorObj.decodeText() : "",
                  color,
                });
              }
            }
          }

          this.pages.push({
            ref: nodeRefOrDict.type === "ref" ? nodeRefOrDict : null,
            dict,
            inherited: nextInherited,
            mediaBox,
            cropBox,
            rotate,
            existingComments,
          });
        }
      };

      await walk(pagesRef, {});
    }
  }

  // =========================================================================
  // 6. PDF Serializer (Compact Tokens + ObjStm + XRef Stream)
  // =========================================================================
  function formatNumber(n) {
    if (!Number.isFinite(n)) return "0";
    if (Number.isInteger(n)) return String(n);
    // Avoid scientific notation and trailing zeros
    let s = n.toFixed(5);
    if (s.includes(".")) {
      s = s.replace(/0+$/, "").replace(/\.$/, "");
    }
    if (s === "-0") return "0";
    return s;
  }

  function serializeName(name) {
    let out = "/";
    for (let i = 0; i < name.length; i++) {
      const c = name.charCodeAt(i) & 0xff;
      if (c <= 0x20 || c >= 0x7f || c === 0x23 || isDelimiter(c)) {
        out += "#" + c.toString(16).toUpperCase().padStart(2, "0");
      } else {
        out += String.fromCharCode(c);
      }
    }
    return out;
  }

  function serializeStringBytes(strObj) {
    const b = strObj.bytes;
    if (strObj.isHex) {
      let hex = "<";
      for (let i = 0; i < b.length; i++) hex += b[i].toString(16).toUpperCase().padStart(2, "0");
      hex += ">";
      return asciiBytes(hex);
    }
    // Literal string with escaping
    const out = [0x28]; // '('
    for (let i = 0; i < b.length; i++) {
      const c = b[i];
      if (c === 0x28 || c === 0x29 || c === 0x5c) {
        out.push(0x5c, c);
      } else if (c === 0x0a) {
        out.push(0x5c, 0x6e);
      } else if (c === 0x0d) {
        out.push(0x5c, 0x72);
      } else if (c === 0x09) {
        out.push(0x5c, 0x74);
      } else if (c < 0x20 || c >= 0x7f) {
        const oct = c.toString(8).padStart(3, "0");
        out.push(0x5c, oct.charCodeAt(0), oct.charCodeAt(1), oct.charCodeAt(2));
      } else {
        out.push(c);
      }
    }
    out.push(0x29); // ')'
    return new Uint8Array(out);
  }

  function needsSpaceBetween(prevType, nextType) {
    // Only regular tokens (num, bool, null, ref) need space between them;
    // delimiters (/, (, <, [, <<) self-delimit in PDF!
    const regular = (t) => t === "num" || t === "bool" || t === "null" || t === "ref";
    return regular(prevType) && regular(nextType);
  }

  function serializeObject(obj, chunks) {
    if (!obj || obj.type === "null") {
      chunks.push(asciiBytes("null"));
      return;
    }
    switch (obj.type) {
      case "bool":
        chunks.push(asciiBytes(obj.value ? "true" : "false"));
        return;
      case "num":
        chunks.push(asciiBytes(formatNumber(obj.value)));
        return;
      case "name":
        chunks.push(asciiBytes(serializeName(obj.name)));
        return;
      case "str":
        chunks.push(serializeStringBytes(obj));
        return;
      case "ref":
        chunks.push(asciiBytes(`${obj.num} ${obj.gen} R`));
        return;
      case "array": {
        chunks.push(asciiBytes("["));
        let prev = null;
        for (let i = 0; i < obj.items.length; i++) {
          const item = obj.items[i] || PDF_NULL;
          if (prev && (needsSpaceBetween(prev.type, item.type) || (prev.type === "name" && (item.type === "num" || item.type === "bool" || item.type === "null" || item.type === "ref")))) {
            chunks.push(asciiBytes(" "));
          }
          serializeObject(item, chunks);
          prev = item;
        }
        chunks.push(asciiBytes("]"));
        return;
      }
      case "dict": {
        chunks.push(asciiBytes("<<"));
        for (const [k, v] of obj.map) {
          if (v === undefined) continue;
          chunks.push(asciiBytes(serializeName(k)));
          const vt = v.type;
          if (vt === "num" || vt === "bool" || vt === "null" || vt === "ref") {
            chunks.push(asciiBytes(" "));
          }
          serializeObject(v, chunks);
        }
        chunks.push(asciiBytes(">>"));
        return;
      }
      case "stream": {
        const dictCopy = new PdfDict(obj.dict.map);
        dictCopy.set("Length", new PdfNum(obj.bytes.length));
        serializeObject(dictCopy, chunks);
        chunks.push(asciiBytes("\nstream\n"));
        chunks.push(obj.bytes);
        chunks.push(asciiBytes("\nendstream"));
        return;
      }
      default:
        chunks.push(asciiBytes("null"));
    }
  }

  function serializeObjectToBytes(obj) {
    const chunks = [];
    serializeObject(obj, chunks);
    return concatBytes(chunks);
  }

  function formatPdfDate(date = new Date()) {
    const pad = (n) => String(n).padStart(2, "0");
    return (
      "D:" +
      date.getUTCFullYear() +
      pad(date.getUTCMonth() + 1) +
      pad(date.getUTCDate()) +
      pad(date.getUTCHours()) +
      pad(date.getUTCMinutes()) +
      pad(date.getUTCSeconds()) +
      "Z"
    );
  }

  // =========================================================================
  // 7. Comment Annotation Builder (/Subtype /Text & /Subtype /FreeText)
  // =========================================================================
  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function createCommentAnnotationObjects(comment, pageRef, cropBox, allocObj) {
    const [cx1, cy1, cx2, cy2] = cropBox;
    const minX = Math.min(cx1, cx2), maxX = Math.max(cx1, cx2);
    const minY = Math.min(cy1, cy2), maxY = Math.max(cy1, cy2);
    const col = Array.isArray(comment.color) && comment.color.length >= 3
      ? comment.color
      : [1, 0.88, 0.25];

    const subtype = comment.subtype === "FreeText" ? "FreeText" : "Text";
    const dateStr = formatPdfDate(comment.createdAt ? new Date(comment.createdAt) : new Date());
    const text = String(comment.text || "");
    const author = String(comment.author || "PDF-Kniff");

    const annot = new PdfDict();
    annot.set("Type", new PdfName("Annot"));
    annot.set("Subtype", new PdfName(subtype));
    annot.set("Contents", PdfString.fromText(text));
    annot.set("T", PdfString.fromText(author));
    annot.set("M", new PdfString(asciiBytes(dateStr), false));
    annot.set("C", new PdfArray(col.map((v) => new PdfNum(clamp(Number(v) || 0, 0, 1)))));
    annot.set("F", new PdfNum(4)); // Print flag
    annot.set("P", pageRef);

    if (subtype === "Text") {
      const sz = 22;
      const x1 = clamp(comment.x, minX, Math.max(minX, maxX - sz));
      const y2 = clamp(comment.y, Math.min(maxY, minY + sz), maxY);
      const y1 = y2 - sz;
      const x2 = x1 + sz;
      annot.set("Rect", new PdfArray([new PdfNum(x1), new PdfNum(y1), new PdfNum(x2), new PdfNum(y2)]));
      annot.set("Name", new PdfName("Comment"));
      annot.set("Open", new PdfBool(false));
      return allocObj(annot);
    }

    // FreeText: visible callout box with a self-contained /AP Form XObject
    const fontSize = 10;
    const padding = 6;
    const lineHeight = 13;
    const boxW = clamp(comment.width || 180, 90, Math.max(90, maxX - minX - 16));
    const maxCharsPerLine = Math.max(12, Math.floor((boxW - padding * 2) / (fontSize * 0.54)));

    // Simple word wrap (ASCII-safe rendering in AP stream; full Unicode stays in /Contents)
    const lines = [];
    const paragraphs = text.split(/\r?\n/);
    for (const para of paragraphs) {
      if (!para) { lines.push(""); continue; }
      const words = para.split(/\s+/);
      let cur = "";
      for (const w of words) {
        if (!cur) cur = w;
        else if (cur.length + 1 + w.length <= maxCharsPerLine) cur += " " + w;
        else { lines.push(cur); cur = w; }
      }
      if (cur) lines.push(cur);
    }
    if (lines.length === 0) lines.push("");

    const boxH = Math.max(28, padding * 2 + lines.length * lineHeight);
    const x1 = clamp(comment.x, minX, Math.max(minX, maxX - boxW));
    const y2 = clamp(comment.y, Math.min(maxY, minY + boxH), maxY);
    const y1 = y2 - boxH;
    const x2 = x1 + boxW;

    annot.set("Rect", new PdfArray([new PdfNum(x1), new PdfNum(y1), new PdfNum(x2), new PdfNum(y2)]));
    annot.set("DA", new PdfString(asciiBytes(`/Helv ${fontSize} Tf 0.1 0.1 0.1 rg`), false));
    annot.set("BS", new PdfDict([["W", new PdfNum(1)]]));

    // Build Helvetica Type1 font dict for appearance stream
    const fontDict = new PdfDict([
      ["Type", new PdfName("Font")],
      ["Subtype", new PdfName("Type1")],
      ["BaseFont", new PdfName("Helvetica")],
      ["Encoding", new PdfName("WinAnsiEncoding")],
    ]);
    const fontRef = allocObj(fontDict);

    // Escape WinAnsi/Latin-1 bytes for appearance text rendering
    const escapePdfWinAnsi = (s) => {
      let res = "";
      for (let i = 0; i < s.length; i++) {
        const code = s.charCodeAt(i);
        const ch = code <= 0xff ? code : 0x3f;
        if (ch === 0x28 || ch === 0x29 || ch === 0x5c) res += "\\" + String.fromCharCode(ch);
        else if (ch >= 0x20 && ch <= 0x7e) res += String.fromCharCode(ch);
        else res += "\\" + ch.toString(8).padStart(3, "0");
      }
      return res;
    };

    const r = clamp(col[0], 0, 1);
    const g = clamp(col[1], 0, 1);
    const b = clamp(col[2], 0, 1);
    const br = clamp(r * 0.65, 0, 1);
    const bg = clamp(g * 0.65, 0, 1);
    const bb = clamp(b * 0.65, 0, 1);

    let apOps = `q\n${formatNumber(r)} ${formatNumber(g)} ${formatNumber(b)} rg\n`;
    apOps += `${formatNumber(br)} ${formatNumber(bg)} ${formatNumber(bb)} RG 1 w\n`;
    apOps += `0.5 0.5 ${formatNumber(boxW - 1)} ${formatNumber(boxH - 1)} re B\n`;
    apOps += `BT /Helv ${fontSize} Tf 0.1 0.1 0.1 rg\n`;
    for (let i = 0; i < lines.length; i++) {
      const ty = boxH - padding - fontSize - i * lineHeight;
      apOps += `1 0 0 1 ${formatNumber(padding)} ${formatNumber(ty)} Tm (${escapePdfWinAnsi(lines[i])}) Tj\n`;
    }
    apOps += "ET\nQ\n";

    const apDict = new PdfDict([
      ["Type", new PdfName("XObject")],
      ["Subtype", new PdfName("Form")],
      ["BBox", new PdfArray([new PdfNum(0), new PdfNum(0), new PdfNum(boxW), new PdfNum(boxH)])],
      ["Resources", new PdfDict([["Font", new PdfDict([["Helv", fontRef]])]])],
    ]);
    const apRef = allocObj(new PdfStream(apDict, asciiBytes(apOps)));
    annot.set("AP", new PdfDict([["N", apRef]]));

    return allocObj(annot);
  }

  // =========================================================================
  // 8. Builder, Deep Cloner & Lossless Minifier
  // =========================================================================
  async function buildPdf(docsById, pageSpecs, options = {}) {
    if (!pageSpecs || pageSpecs.length === 0) {
      throw new Error("Cannot export an empty PDF (add at least one page).");
    }

    const opts = {
      minify: options.minify !== false,
      useObjectStreams: options.useObjectStreams !== false,
      dedupStreams: options.dedupStreams !== false,
      recompressStreams: options.recompressStreams !== false,
      stripMetadata: !!options.stripMetadata,
      stripStructTree: options.stripStructTree !== false, // Dropped on merge/reorder to avoid broken struct trees
    };

    // Output object store: 1-based array (objects[objNum] = PdfObj)
    const objects = [null];
    const allocObj = (obj = PDF_NULL) => {
      const num = objects.length;
      objects.push(obj);
      return new PdfRef(num, 0);
    };

    // Reserve Catalog (1) and Pages root (2)
    const catalogRef = allocObj(PDF_NULL);
    const pagesRootRef = allocObj(PDF_NULL);

    // Pre-allocate new page refs so intra-document links to surviving pages can remap cleanly
    // Map: docId -> Map(oldPageObjNum -> newPageRef)
    const survivingPageRefMap = new Map();
    const allSourcePageNums = new Map(); // docId -> Set(allPageObjNumsInDoc)
    const pageEntries = [];

    for (const spec of pageSpecs) {
      const doc = docsById.get(spec.docId);
      if (!doc) throw new Error(`Missing source document ${spec.docId}`);
      const srcPage = doc.pages[spec.pageIndex];
      if (!srcPage) throw new Error(`Invalid page index ${spec.pageIndex} in "${doc.filename}"`);

      if (!allSourcePageNums.has(spec.docId)) {
        const s = new Set();
        for (const p of doc.pages) if (p.ref) s.add(p.ref.num);
        allSourcePageNums.set(spec.docId, s);
      }

      const newPageRef = allocObj(PDF_NULL);
      if (srcPage.ref) {
        if (!survivingPageRefMap.has(spec.docId)) survivingPageRefMap.set(spec.docId, new Map());
        const m = survivingPageRefMap.get(spec.docId);
        // If same page is duplicated, first copy wins for internal link targets
        if (!m.has(srcPage.ref.num)) m.set(srcPage.ref.num, newPageRef);
      }
      pageEntries.push({ spec, doc, srcPage, newPageRef });
    }

    // Per-document indirect object clone cache: docId -> Map(oldObjNum -> newRef)
    const docCloneMaps = new Map();

    const cloneObj = async (docId, doc, obj, currentNewPageRef) => {
      if (!obj || obj.type === "null") return PDF_NULL;
      switch (obj.type) {
        case "bool":
        case "num":
        case "name":
        case "str":
          return obj;
        case "ref": {
          // Guard against pulling in deleted pages or old /Pages trees
          const pageSet = allSourcePageNums.get(docId);
          if (pageSet && pageSet.has(obj.num)) {
            const survMap = survivingPageRefMap.get(docId);
            return (survMap && survMap.get(obj.num)) || PDF_NULL;
          }
          let cloneMap = docCloneMaps.get(docId);
          if (!cloneMap) {
            cloneMap = new Map();
            docCloneMaps.set(docId, cloneMap);
          }
          if (cloneMap.has(obj.num)) return cloneMap.get(obj.num);

          const resolved = await doc.getObject(obj.num);
          // Never pull in /Pages nodes or /Catalog nodes from source docs
          if (resolved && resolved.type === "dict") {
            const t = resolved.getName("Type");
            if (t === "Pages" || t === "Catalog" || t === "StructTreeRoot") {
              cloneMap.set(obj.num, PDF_NULL);
              return PDF_NULL;
            }
          }

          // Reserve slot immediately to break cycles!
          const newRef = allocObj(PDF_NULL);
          cloneMap.set(obj.num, newRef);
          const cloned = await cloneObj(docId, doc, resolved, currentNewPageRef);
          objects[newRef.num] = cloned;
          return newRef;
        }
        case "array": {
          const items = [];
          for (let i = 0; i < obj.items.length; i++) {
            items.push(await cloneObj(docId, doc, obj.items[i], currentNewPageRef));
          }
          return new PdfArray(items);
        }
        case "dict": {
          const out = new PdfDict();
          for (const [k, v] of obj.map) {
            if (opts.minify && (k === "PieceInfo" || k === "Thumb")) continue;
            if (opts.stripMetadata && k === "Metadata") continue;
            if (opts.stripStructTree && (k === "StructParents" || k === "StructParent")) continue;
            // Remap annotation back-pointer /P to the new page if it pointed to an old page
            if (k === "P" && v && v.type === "ref") {
              const pageSet = allSourcePageNums.get(docId);
              if (pageSet && pageSet.has(v.num)) {
                out.set("P", currentNewPageRef);
                continue;
              }
            }
            out.set(k, await cloneObj(docId, doc, v, currentNewPageRef));
          }
          return out;
        }
        case "stream": {
          const clonedDict = await cloneObj(docId, doc, obj.dict, currentNewPageRef);
          clonedDict.delete("Length");
          return new PdfStream(clonedDict, obj.bytes);
        }
        default:
          return PDF_NULL;
      }
    };

    // Clone every surviving page and inject user comments
    const kidRefs = [];
    for (const { spec, doc, srcPage, newPageRef } of pageEntries) {
      kidRefs.push(newPageRef);
      const newPageDict = new PdfDict();
      newPageDict.set("Type", new PdfName("Page"));
      newPageDict.set("Parent", pagesRootRef);

      const skipKeys = new Set(["Type", "Parent", "B", "Annots"]);
      if (opts.minify) {
        skipKeys.add("PieceInfo");
        skipKeys.add("Thumb");
      }
      if (opts.stripMetadata) skipKeys.add("Metadata");
      if (opts.stripStructTree) skipKeys.add("StructParents");

      for (const [k, v] of srcPage.dict.map) {
        if (skipKeys.has(k)) continue;
        newPageDict.set(k, await cloneObj(spec.docId, doc, v, newPageRef));
      }

      // Materialize inherited attributes so page is self-sufficient after reordering/merging
      if (!newPageDict.has("MediaBox")) {
        newPageDict.set("MediaBox", new PdfArray(srcPage.mediaBox.map((n) => new PdfNum(n))));
      }
      if (!newPageDict.has("CropBox") && srcPage.inherited.CropBox) {
        newPageDict.set("CropBox", new PdfArray(srcPage.cropBox.map((n) => new PdfNum(n))));
      }
      if (!newPageDict.has("Resources")) {
        if (srcPage.inherited.Resources) {
          newPageDict.set("Resources", await cloneObj(spec.docId, doc, srcPage.inherited.Resources, newPageRef));
        } else {
          newPageDict.set("Resources", new PdfDict());
        }
      }

      const finalRotate = (((srcPage.rotate + (spec.rotationDelta || 0)) % 360) + 360) % 360;
      if (finalRotate !== 0) {
        newPageDict.set("Rotate", new PdfNum(finalRotate));
      } else {
        newPageDict.delete("Rotate");
      }

      // Clone existing annotations + append new user comments
      const annotRefs = [];
      if (srcPage.dict.has("Annots")) {
        const existingAnnots = await doc.resolve(srcPage.dict.get("Annots"));
        if (existingAnnots && existingAnnots.type === "array") {
          for (const aItem of existingAnnots.items) {
            const clonedAnnot = await cloneObj(spec.docId, doc, aItem, newPageRef);
            if (clonedAnnot && clonedAnnot.type !== "null") annotRefs.push(clonedAnnot);
          }
        }
      }

      if (Array.isArray(spec.comments) && spec.comments.length > 0) {
        for (const comment of spec.comments) {
          if (!comment || !String(comment.text || "").trim()) continue;
          const cRef = createCommentAnnotationObjects(comment, newPageRef, srcPage.cropBox, allocObj);
          annotRefs.push(cRef);
        }
      }

      if (annotRefs.length > 0) {
        newPageDict.set("Annots", new PdfArray(annotRefs));
      }

      objects[newPageRef.num] = newPageDict;
    }

    // Populate /Pages root & /Catalog
    objects[pagesRootRef.num] = new PdfDict([
      ["Type", new PdfName("Pages")],
      ["Kids", new PdfArray(kidRefs)],
      ["Count", new PdfNum(kidRefs.length)],
    ]);
    objects[catalogRef.num] = new PdfDict([
      ["Type", new PdfName("Catalog")],
      ["Pages", pagesRootRef],
    ]);

    // Optional /Info dictionary
    let infoRef = null;
    if (!opts.stripMetadata) {
      const infoDict = new PdfDict([
        ["Producer", PdfString.fromText("PDF-Kniff")],
        ["ModDate", new PdfString(asciiBytes(formatPdfDate()), false)],
      ]);
      // Carry over Title / Author from first source doc if present
      const firstDoc = pageEntries[0].doc;
      if (firstDoc.trailer && firstDoc.trailer.has("Info")) {
        const srcInfo = await firstDoc.resolve(firstDoc.trailer.get("Info"));
        if (srcInfo && srcInfo.type === "dict") {
          for (const k of ["Title", "Author", "Subject", "Keywords"]) {
            const v = await firstDoc.resolve(srcInfo.get(k));
            if (v && v.type === "str") infoDict.set(k, v);
          }
        }
      }
      infoRef = allocObj(infoDict);
    }

    // -----------------------------------------------------------------------
    // Minification Passes
    // -----------------------------------------------------------------------
    const stats = {
      streamsRecompressed: 0,
      streamsBytesSaved: 0,
      streamsDeduplicated: 0,
      dedupBytesSaved: 0,
      totalObjectsBefore: objects.length - 1,
      totalObjectsAfter: objects.length - 1,
    };

    if (opts.minify && opts.recompressStreams) {
      for (let i = 1; i < objects.length; i++) {
        const obj = objects[i];
        if (!obj || obj.type !== "stream") continue;
        const filterObj = obj.dict.get("Filter");
        const hasParms = obj.dict.has("DecodeParms");

        if (!filterObj) {
          // Uncompressed stream -> compress with Flate if strictly smaller
          if (obj.bytes.length > 32) {
            try {
              const comp = await zlibCompress(obj.bytes);
              if (comp.length + 22 < obj.bytes.length) {
                stats.streamsBytesSaved += (obj.bytes.length - comp.length);
                stats.streamsRecompressed++;
                obj.bytes = comp;
                obj.dict.set("Filter", new PdfName("FlateDecode"));
              }
            } catch {
              // Keep original on failure
            }
          }
        } else if (filterObj.type === "name" && filterObj.name === "FlateDecode" && !hasParms) {
          // Re-deflate Flate stream and keep only if strictly smaller
          try {
            const raw = await zlibDecompress(obj.bytes);
            const recomp = await zlibCompress(raw);
            if (recomp.length < obj.bytes.length) {
              stats.streamsBytesSaved += (obj.bytes.length - recomp.length);
              stats.streamsRecompressed++;
              obj.bytes = recomp;
            }
          } catch {
            // Keep original bytes intact
          }
        }
      }
    }

    if (opts.minify && opts.dedupStreams) {
      const hashToObjNum = new Map();
      const remap = new Map(); // duplicateObjNum -> canonicalObjNum

      for (let i = 1; i < objects.length; i++) {
        const obj = objects[i];
        if (!obj || obj.type !== "stream") continue;
        // Hash serialized dict (without Length) + raw stream bytes
        const dictClean = new PdfDict(obj.dict.map);
        dictClean.delete("Length");
        const dictBytes = serializeObjectToBytes(dictClean);
        const key = sha256Hex([dictBytes, new Uint8Array([0]), obj.bytes]);
        if (hashToObjNum.has(key)) {
          const canon = hashToObjNum.get(key);
          remap.set(i, canon);
          stats.streamsDeduplicated++;
          stats.dedupBytesSaved += obj.bytes.length + dictBytes.length;
        } else {
          hashToObjNum.set(key, i);
        }
      }

      if (remap.size > 0) {
        const rewriteRefs = (node) => {
          if (!node) return;
          if (node.type === "ref") {
            if (remap.has(node.num)) node.num = remap.get(node.num);
            return;
          }
          if (node.type === "array") {
            for (const it of node.items) rewriteRefs(it);
          } else if (node.type === "dict") {
            for (const v of node.map.values()) rewriteRefs(v);
          } else if (node.type === "stream") {
            rewriteRefs(node.dict);
          }
        };
        for (let i = 1; i < objects.length; i++) {
          if (remap.has(i)) {
            objects[i] = null;
          } else {
            rewriteRefs(objects[i]);
          }
        }
      }
    }

    // Compact object numbering densely 1..M
    const denseMap = new Map();
    const denseObjects = [null];
    for (let i = 1; i < objects.length; i++) {
      if (objects[i] !== null) {
        const newNum = denseObjects.length;
        denseMap.set(i, newNum);
        denseObjects.push(objects[i]);
      }
    }
    const applyDense = (node) => {
      if (!node) return;
      if (node.type === "ref") {
        if (denseMap.has(node.num)) node.num = denseMap.get(node.num);
        return;
      }
      if (node.type === "array") {
        for (const it of node.items) applyDense(it);
      } else if (node.type === "dict") {
        for (const v of node.map.values()) applyDense(v);
      } else if (node.type === "stream") {
        applyDense(node.dict);
      }
    };
    for (let i = 1; i < denseObjects.length; i++) applyDense(denseObjects[i]);
    const finalCatalogNum = denseMap.get(catalogRef.num);
    const finalInfoNum = infoRef ? denseMap.get(infoRef.num) : null;
    stats.totalObjectsAfter = denseObjects.length - 1;

    // -----------------------------------------------------------------------
    // Final Serialization (PDF 1.5 ObjStm + XRef stream OR Classic XRef)
    // -----------------------------------------------------------------------
    let pdfBytes;
    if (opts.minify && opts.useObjectStreams) {
      pdfBytes = await writePdf15Compressed(denseObjects, finalCatalogNum, finalInfoNum);
    } else {
      pdfBytes = writePdfClassic(denseObjects, finalCatalogNum, finalInfoNum);
    }

    return { bytes: pdfBytes, stats };
  }

  function writePdfClassic(objects, catalogNum, infoNum) {
    const parts = [];
    let offset = 0;
    const push = (u8) => { parts.push(u8); offset += u8.length; };

    push(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    const offsets = new Array(objects.length).fill(0);
    for (let i = 1; i < objects.length; i++) {
      offsets[i] = offset;
      push(asciiBytes(`${i} 0 obj\n`));
      const body = serializeObjectToBytes(objects[i]);
      push(body);
      push(asciiBytes("\nendobj\n"));
    }

    const xrefOffset = offset;
    push(asciiBytes(`xref\n0 ${objects.length}\n0000000000 65535 f \n`));
    for (let i = 1; i < objects.length; i++) {
      push(asciiBytes(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`));
    }

    const trailer = new PdfDict([
      ["Size", new PdfNum(objects.length)],
      ["Root", new PdfRef(catalogNum, 0)],
    ]);
    if (infoNum) trailer.set("Info", new PdfRef(infoNum, 0));

    push(asciiBytes("trailer\n"));
    push(serializeObjectToBytes(trailer));
    push(asciiBytes(`\nstartxref\n${xrefOffset}\n%%EOF\n`));

    return concatBytes(parts);
  }

  async function writePdf15Compressed(objects, catalogNum, infoNum) {
    const parts = [];
    let offset = 0;
    const push = (u8) => { parts.push(u8); offset += u8.length; };

    // %PDF-1.5 + binary comment marker
    push(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x35, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    // Separate stream objects (written directly) vs non-stream objects (packed into /ObjStm)
    const packableNums = [];
    const directNums = [];
    for (let i = 1; i < objects.length; i++) {
      const obj = objects[i];
      if (obj.type === "stream") directNums.push(i);
      else packableNums.push(i);
    }

    // xref entries: objNum -> [type, field1, field2]
    const xrefEntries = new Map();
    xrefEntries.set(0, [0, 0, 65535]);

    // Write direct stream objects first
    for (const num of directNums) {
      xrefEntries.set(num, [1, offset, 0]);
      push(asciiBytes(`${num} 0 obj\n`));
      push(serializeObjectToBytes(objects[num]));
      push(asciiBytes("\nendobj\n"));
    }

    // Pack non-stream objects into Flate-compressed /ObjStm buckets (up to 100 per stream)
    let nextExtraNum = objects.length;
    const BUCKET = 100;
    for (let start = 0; start < packableNums.length; start += BUCKET) {
      const slice = packableNums.slice(start, start + BUCKET);
      const stmNum = nextExtraNum++;
      const headerParts = [];
      const bodyParts = [];
      let relOffset = 0;

      for (let idx = 0; idx < slice.length; idx++) {
        const objNum = slice[idx];
        const serialized = serializeObjectToBytes(objects[objNum]);
        headerParts.push(`${objNum} ${relOffset}`);
        bodyParts.push(serialized);
        bodyParts.push(asciiBytes("\n"));
        relOffset += serialized.length + 1;
        xrefEntries.set(objNum, [2, stmNum, idx]);
      }

      const headerBytes = asciiBytes(headerParts.join(" ") + "\n");
      const rawStm = concatBytes([headerBytes, ...bodyParts]);
      const compStm = await zlibCompress(rawStm);

      const objStmDict = new PdfDict([
        ["Type", new PdfName("ObjStm")],
        ["N", new PdfNum(slice.length)],
        ["First", new PdfNum(headerBytes.length)],
        ["Filter", new PdfName("FlateDecode")],
      ]);
      const objStm = new PdfStream(objStmDict, compStm);

      xrefEntries.set(stmNum, [1, offset, 0]);
      push(asciiBytes(`${stmNum} 0 obj\n`));
      push(serializeObjectToBytes(objStm));
      push(asciiBytes("\nendobj\n"));
    }

    // Write compressed /XRef stream
    const xrefObjNum = nextExtraNum++;
    const totalSize = nextExtraNum;
    const xrefOffset = offset;
    xrefEntries.set(xrefObjNum, [1, xrefOffset, 0]);

    // Compute minimal byte widths for /W [1, w1, w2]
    let maxF1 = xrefOffset;
    let maxF2 = 0;
    for (let i = 0; i < totalSize; i++) {
      const e = xrefEntries.get(i) || [0, 0, 0];
      if (e[1] > maxF1) maxF1 = e[1];
      if (e[0] !== 0 && e[2] > maxF2) maxF2 = e[2];
    }
    const byteWidth = (n) => {
      if (n <= 0xff) return 1;
      if (n <= 0xffff) return 2;
      if (n <= 0xffffff) return 3;
      return 4;
    };
    const w0 = 1;
    const w1 = byteWidth(maxF1);
    const w2 = Math.max(1, byteWidth(Math.max(maxF2, 0xffff)));
    const entryLen = w0 + w1 + w2;

    const rawXref = new Uint8Array(totalSize * entryLen);
    const writeUint = (buf, pos, val, len) => {
      for (let i = len - 1; i >= 0; i--) {
        buf[pos + i] = val & 0xff;
        val = Math.floor(val / 256);
      }
    };
    for (let i = 0; i < totalSize; i++) {
      const e = xrefEntries.get(i) || [0, 0, 0];
      const base = i * entryLen;
      rawXref[base] = e[0];
      writeUint(rawXref, base + w0, e[1], w1);
      writeUint(rawXref, base + w0 + w1, e[2], w2);
    }

    const compXref = await zlibCompress(rawXref);
    const xrefDict = new PdfDict([
      ["Type", new PdfName("XRef")],
      ["Size", new PdfNum(totalSize)],
      ["W", new PdfArray([new PdfNum(w0), new PdfNum(w1), new PdfNum(w2)])],
      ["Root", new PdfRef(catalogNum, 0)],
      ["Filter", new PdfName("FlateDecode")],
    ]);
    if (infoNum) xrefDict.set("Info", new PdfRef(infoNum, 0));

    push(asciiBytes(`${xrefObjNum} 0 obj\n`));
    push(serializeObjectToBytes(new PdfStream(xrefDict, compXref)));
    push(asciiBytes(`\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`));

    return concatBytes(parts);
  }

  // Export clean API onto window/globalThis
  root.PdfKniffEngine = {
    PdfDocument,
    buildPdf,
    sha256Hex,
    zlibCompress,
    zlibDecompress,
    PdfString,
    PdfName,
    PdfNum,
    PdfBool,
    PdfArray,
    PdfDict,
    PdfRef,
    PdfStream,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
