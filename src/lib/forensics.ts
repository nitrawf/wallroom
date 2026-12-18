import type { ForensicsReport } from "./types";

const MAX_TEXT_DECODE_BYTES = 262_144; // 256 KiB per text/XMP/zTXt segment
const MAX_C2PA_DECODE_BYTES = 524_288; // 512 KiB max concatenated C2PA/JUMBF payload
const MAX_JPEG_HEADER_SCAN_BYTES = 262_144; // 256 KiB of non-APP2/non-APP11 JPEG metadata
const MAX_CHUNKS = 4096;
const MAX_IFD_ENTRIES = 256;
const MAX_STEALTH_WIDTH = 32_768;
const MAX_STEALTH_INFLATE_BYTES = 32 * 1024 * 1024; // 32 MiB cap for 152 scanlines

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

let cachedUtf8Decoder: TextDecoder | null | undefined;

function getUtf8Decoder(): TextDecoder | null {
  if (cachedUtf8Decoder !== undefined) {
    return cachedUtf8Decoder;
  }
  try {
    cachedUtf8Decoder =
      typeof TextDecoder !== "undefined" ? new TextDecoder("utf-8", { fatal: false }) : null;
  } catch {
    cachedUtf8Decoder = null;
  }
  return cachedUtf8Decoder;
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0;
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8)) >>> 0;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function readUint16(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
  return littleEndian ? readUint16LE(bytes, offset) : readUint16BE(bytes, offset);
}

function readUint32(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
  return littleEndian ? readUint32LE(bytes, offset) : readUint32BE(bytes, offset);
}

function bytesMatchAscii(
  bytes: Uint8Array,
  offset: number,
  end: number,
  expected: string,
): boolean {
  if (offset < 0 || offset + expected.length > end) {
    return false;
  }
  for (let i = 0; i < expected.length; i++) {
    if (bytes[offset + i] !== expected.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

function indexOfByte(
  bytes: Uint8Array,
  target: number,
  start: number,
  end: number,
): number {
  const limit = Math.min(end, bytes.length);
  for (let i = Math.max(0, start); i < limit; i++) {
    if (bytes[i] === target) {
      return i;
    }
  }
  return -1;
}

function decodeLatin1(
  bytes: Uint8Array,
  start: number,
  end: number,
  maxBytes = MAX_TEXT_DECODE_BYTES,
): string {
  const s = Math.max(0, start);
  const e = Math.min(bytes.length, Math.max(s, end), s + maxBytes);
  if (e <= s) return "";
  const parts: string[] = [];
  const chunkSize = 4096;
  for (let pos = s; pos < e; pos += chunkSize) {
    const hi = Math.min(e, pos + chunkSize);
    let str = "";
    for (let i = pos; i < hi; i++) {
      str += String.fromCharCode(bytes[i]);
    }
    parts.push(str);
  }
  return parts.join("");
}

function decodeUtf8(
  bytes: Uint8Array,
  start: number,
  end: number,
  maxBytes = MAX_TEXT_DECODE_BYTES,
): string {
  const s = Math.max(0, start);
  const e = Math.min(bytes.length, Math.max(s, end), s + maxBytes);
  if (e <= s) return "";
  const decoder = getUtf8Decoder();
  if (decoder) {
    try {
      return decoder.decode(bytes.subarray(s, e));
    } catch {
      // fall through to latin1
    }
  }
  return decodeLatin1(bytes, s, e, maxBytes);
}

function cleanMetadataString(raw: string): string {
  return raw
    .replace(/\u0000+/g, " ")
    .replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanExifField(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = cleanMetadataString(raw);
  return cleaned.length > 0 ? cleaned : undefined;
}

function concatUint8Arrays(parts: Uint8Array[], maxBytes: number): Uint8Array {
  let total = 0;
  for (const p of parts) {
    total += p.byteLength;
    if (total >= maxBytes) {
      total = maxBytes;
      break;
    }
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    const remaining = total - off;
    if (remaining <= 0) break;
    if (p.byteLength <= remaining) {
      out.set(p, off);
      off += p.byteLength;
    } else {
      out.set(p.subarray(0, remaining), off);
      off += remaining;
    }
  }
  return out;
}

interface ParsedExifFields {
  make?: string;
  model?: string;
  software?: string;
  dateTime?: string;
  dateTimeOriginal?: string;
  imageDescription?: string;
  userComment?: string;
}

interface PngTextChunk {
  keyword: string;
  text: string;
  compressed: boolean;
  isUtf8: boolean;
  compressedPayload?: Uint8Array;
}

interface PngHeaderInfo {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  compressionMethod: number;
  filterMethod: number;
  interlaceMethod: number;
}

interface ExtractedMetadata {
  exif: ParsedExifFields;
  pngTexts: PngTextChunk[];
  textSnippets: string[];
  c2paSnippets: string[];
  c2paDetected: boolean;
  pngHeader?: PngHeaderInfo;
  pngIdatChunks: Uint8Array[];
}

function readTiffAsciiValue(
  bytes: Uint8Array,
  tiffStart: number,
  tiffEnd: number,
  entryOffset: number,
  type: number,
  count: number,
  littleEndian: boolean,
): string | undefined {
  // Support ASCII (2), UTF-8 (129), BYTE (1), UNDEFINED (7)
  if (type !== 2 && type !== 129 && type !== 1 && type !== 7) {
    return undefined;
  }
  if (count === 0) return undefined;
  const clampedCount = Math.min(count, 65_536);

  let valStart: number;
  if (clampedCount <= 4) {
    valStart = entryOffset + 8;
  } else {
    const relOffset = readUint32(bytes, entryOffset + 8, littleEndian);
    valStart = tiffStart + relOffset;
  }

  if (valStart < tiffStart || valStart >= tiffEnd) {
    return undefined;
  }

  const valEnd = Math.min(tiffEnd, valStart + clampedCount);
  // Trim at first NUL byte for ASCII/UTF-8 tags
  const firstNul = indexOfByte(bytes, 0x00, valStart, valEnd);
  const strEnd = firstNul >= 0 && (type === 2 || type === 129) ? firstNul : valEnd;
  const decoded = decodeUtf8(bytes, valStart, strEnd);
  return cleanExifField(decoded);
}

function readExifUserComment(
  bytes: Uint8Array,
  tiffStart: number,
  tiffEnd: number,
  entryOffset: number,
  count: number,
  littleEndian: boolean,
): string | undefined {
  if (count <= 8) return undefined;
  const clampedCount = Math.min(count, 65_536);
  const relOffset = readUint32(bytes, entryOffset + 8, littleEndian);
  const valStart = tiffStart + relOffset;
  if (valStart < tiffStart || valStart + 8 >= tiffEnd) {
    return undefined;
  }
  const valEnd = Math.min(tiffEnd, valStart + clampedCount);

  // Standard EXIF UserComment starts with an 8-byte character code prefix
  if (bytesMatchAscii(bytes, valStart, valEnd, "ASCII")) {
    return cleanExifField(decodeUtf8(bytes, valStart + 8, valEnd));
  }
  if (bytesMatchAscii(bytes, valStart, valEnd, "UNICODE")) {
    const bodyStart = valStart + 8;
    const bodyLen = valEnd - bodyStart;
    if (bodyLen >= 2) {
      let useLe = littleEndian;
      let startPos = bodyStart;
      if (bytes[bodyStart] === 0xff && bytes[bodyStart + 1] === 0xfe) {
        useLe = true;
        startPos += 2;
      } else if (bytes[bodyStart] === 0xfe && bytes[bodyStart + 1] === 0xff) {
        useLe = false;
        startPos += 2;
      } else if (bytes[bodyStart] === 0x00 && bytes[bodyStart + 1] !== 0x00) {
        useLe = false;
      } else if (bytes[bodyStart] !== 0x00 && bytes[bodyStart + 1] === 0x00) {
        useLe = true;
      }
      let out = "";
      for (let p = startPos; p + 1 < valEnd; p += 2) {
        const code = useLe ? readUint16LE(bytes, p) : readUint16BE(bytes, p);
        if (code === 0) break;
        out += String.fromCharCode(code);
      }
      return cleanExifField(out);
    }
  }
  return cleanExifField(decodeUtf8(bytes, valStart, valEnd));
}

function parseTiffExif(
  bytes: Uint8Array,
  start: number,
  length: number,
  out: ParsedExifFields,
): void {
  if (start < 0 || length < 8 || start >= bytes.length) {
    return;
  }
  const end = Math.min(bytes.length, start + length);
  let tiffStart = start;

  // Handle optional "Exif\0\0" header prefix (common in JPEG APP1 and occasional WebP/PNG EXIF)
  if (
    tiffStart + 6 <= end &&
    bytes[tiffStart] === 0x45 &&
    bytes[tiffStart + 1] === 0x78 &&
    bytes[tiffStart + 2] === 0x69 &&
    bytes[tiffStart + 3] === 0x66 &&
    bytes[tiffStart + 4] === 0x00 &&
    bytes[tiffStart + 5] === 0x00
  ) {
    tiffStart += 6;
  }

  if (tiffStart + 8 > end) {
    return;
  }

  let littleEndian: boolean;
  if (bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49) {
    littleEndian = true; // "II"
  } else if (bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d) {
    littleEndian = false; // "MM"
  } else {
    return;
  }

  const magic = readUint16(bytes, tiffStart + 2, littleEndian);
  if (magic !== 42) {
    return;
  }

  const ifd0RelOffset = readUint32(bytes, tiffStart + 4, littleEndian);
  if (ifd0RelOffset < 8 || tiffStart + ifd0RelOffset + 2 > end) {
    return;
  }

  let exifIfdRelOffset: number | undefined;

  const parseIfd = (relOffset: number, isExifSubIfd: boolean) => {
    const ifdPos = tiffStart + relOffset;
    if (ifdPos < tiffStart + 8 || ifdPos + 2 > end) {
      return;
    }
    const rawCount = readUint16(bytes, ifdPos, littleEndian);
    const entryCount = Math.min(rawCount, MAX_IFD_ENTRIES);

    for (let i = 0; i < entryCount; i++) {
      const entryPos = ifdPos + 2 + i * 12;
      if (entryPos + 12 > end) {
        break;
      }

      const tag = readUint16(bytes, entryPos, littleEndian);
      const type = readUint16(bytes, entryPos + 2, littleEndian);
      const count = readUint32(bytes, entryPos + 4, littleEndian);

      if (!isExifSubIfd) {
        switch (tag) {
          case 0x010e: {
            const val = readTiffAsciiValue(bytes, tiffStart, end, entryPos, type, count, littleEndian);
            if (val && !out.imageDescription) out.imageDescription = val;
            break;
          }
          case 0x010f: {
            const val = readTiffAsciiValue(bytes, tiffStart, end, entryPos, type, count, littleEndian);
            if (val && !out.make) out.make = val;
            break;
          }
          case 0x0110: {
            const val = readTiffAsciiValue(bytes, tiffStart, end, entryPos, type, count, littleEndian);
            if (val && !out.model) out.model = val;
            break;
          }
          case 0x0131: {
            const val = readTiffAsciiValue(bytes, tiffStart, end, entryPos, type, count, littleEndian);
            if (val && !out.software) out.software = val;
            break;
          }
          case 0x0132: {
            const val = readTiffAsciiValue(bytes, tiffStart, end, entryPos, type, count, littleEndian);
            if (val && !out.dateTime) out.dateTime = val;
            break;
          }
          case 0x8769: {
            // ExifIFD pointer (LONG = 4 or IFD = 13)
            if ((type === 4 || type === 13) && count >= 1) {
              const ptr = readUint32(bytes, entryPos + 8, littleEndian);
              if (ptr >= 8 && tiffStart + ptr + 2 <= end) {
                exifIfdRelOffset = ptr;
              }
            }
            break;
          }
          default:
            break;
        }
      } else {
        switch (tag) {
          case 0x9003: {
            const val = readTiffAsciiValue(bytes, tiffStart, end, entryPos, type, count, littleEndian);
            if (val && !out.dateTimeOriginal) out.dateTimeOriginal = val;
            break;
          }
          case 0x9286: {
            const val = readExifUserComment(bytes, tiffStart, end, entryPos, count, littleEndian);
            if (val && !out.userComment) out.userComment = val;
            break;
          }
          default:
            break;
        }
      }
    }
  };

  parseIfd(ifd0RelOffset, false);
  if (exifIfdRelOffset !== undefined && exifIfdRelOffset !== ifd0RelOffset) {
    parseIfd(exifIfdRelOffset, true);
  }
}

function isPng(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

function parsePng(bytes: Uint8Array, meta: ExtractedMetadata, collectIdat: boolean): void {
  let pos = 8;
  let chunks = 0;

  while (pos + 8 <= bytes.length && chunks < MAX_CHUNKS) {
    chunks++;
    const chunkLen = readUint32BE(bytes, pos);
    const chunkType = decodeLatin1(bytes, pos + 4, pos + 8);
    const dataStart = pos + 8;

    // Guard against huge/corrupt chunk lengths
    if (chunkLen > 0x7fff_ffff) {
      break;
    }

    const dataEnd = Math.min(bytes.length, dataStart + chunkLen);

    if (chunkType === "IHDR" && dataEnd - dataStart >= 13 && !meta.pngHeader) {
      meta.pngHeader = {
        width: readUint32BE(bytes, dataStart),
        height: readUint32BE(bytes, dataStart + 4),
        bitDepth: bytes[dataStart + 8],
        colorType: bytes[dataStart + 9],
        compressionMethod: bytes[dataStart + 10],
        filterMethod: bytes[dataStart + 11],
        interlaceMethod: bytes[dataStart + 12],
      };
    } else if (chunkType === "IDAT" && collectIdat) {
      if (dataEnd > dataStart) {
        meta.pngIdatChunks.push(bytes.subarray(dataStart, dataEnd));
      }
    } else if (chunkType === "tEXt") {
      const nul = indexOfByte(bytes, 0x00, dataStart, dataEnd);
      if (nul > dataStart) {
        const keyword = decodeLatin1(bytes, dataStart, nul).trim();
        const text = decodeLatin1(bytes, nul + 1, dataEnd);
        meta.pngTexts.push({ keyword, text, compressed: false, isUtf8: false });
        if (text.length > 0) {
          meta.textSnippets.push(text);
        }
      }
    } else if (chunkType === "iTXt") {
      const nul1 = indexOfByte(bytes, 0x00, dataStart, dataEnd);
      if (nul1 > dataStart && nul1 + 2 < dataEnd) {
        const keyword = decodeLatin1(bytes, dataStart, nul1).trim();
        const compFlag = bytes[nul1 + 1];
        const compMethod = bytes[nul1 + 2];
        const nul2 = indexOfByte(bytes, 0x00, nul1 + 3, dataEnd);
        if (nul2 >= 0) {
          const nul3 = indexOfByte(bytes, 0x00, nul2 + 1, dataEnd);
          if (nul3 >= 0) {
            if (compFlag === 0) {
              const text = decodeUtf8(bytes, nul3 + 1, dataEnd);
              meta.pngTexts.push({ keyword, text, compressed: false, isUtf8: true });
              if (text.length > 0) {
                meta.textSnippets.push(text);
              }
            } else {
              const compressedPayload =
                compMethod === 0 && nul3 + 1 < dataEnd
                  ? bytes.subarray(nul3 + 1, dataEnd)
                  : undefined;
              meta.pngTexts.push({
                keyword,
                text: "",
                compressed: true,
                isUtf8: true,
                compressedPayload,
              });
            }
          }
        }
      }
    } else if (chunkType === "zTXt") {
      const nul = indexOfByte(bytes, 0x00, dataStart, dataEnd);
      if (nul > dataStart) {
        const keyword = decodeLatin1(bytes, dataStart, nul).trim();
        const compMethod = nul + 1 < dataEnd ? bytes[nul + 1] : 255;
        const compressedPayload =
          compMethod === 0 && nul + 2 < dataEnd
            ? bytes.subarray(nul + 2, dataEnd)
            : undefined;
        meta.pngTexts.push({
          keyword,
          text: "",
          compressed: true,
          isUtf8: false,
          compressedPayload,
        });
      }
    } else if (chunkType === "caBX") {
      // Official C2PA JUMBF PNG chunk
      meta.c2paDetected = true;
      const rawText = decodeUtf8(bytes, dataStart, dataEnd, MAX_C2PA_DECODE_BYTES).replace(
        /\u0000+/g,
        " ",
      );
      if (rawText.length > 0) {
        meta.c2paSnippets.push(rawText);
      }
    } else if (chunkType === "eXIf") {
      parseTiffExif(bytes, dataStart, dataEnd - dataStart, meta.exif);
    } else if (chunkType === "IEND") {
      break;
    }

    const nextPos = dataStart + chunkLen + 4; // +4 CRC
    if (nextPos <= pos || nextPos > bytes.length) {
      break;
    }
    pos = nextPos;
  }
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8;
}

function isAsciiHexRun(bytes: Uint8Array, start: number, len: number): boolean {
  if (start + len > bytes.length) return false;
  for (let i = 0; i < len; i++) {
    const b = bytes[start + i];
    const isDigit = b >= 0x30 && b <= 0x39;
    const isUpperHex = b >= 0x41 && b <= 0x46;
    const isLowerHex = b >= 0x61 && b <= 0x66;
    if (!isDigit && !isUpperHex && !isLowerHex) return false;
  }
  return true;
}

function parseJpeg(bytes: Uint8Array, meta: ExtractedMetadata): void {
  let pos = 2;
  let segments = 0;
  let metadataBytesScanned = 0;
  let app11BytesScanned = 0;

  let app11Run: Uint8Array[] = [];
  let app11RunHasJumbBox = false;
  const extXmpParts: Uint8Array[] = [];
  let extXmpBytes = 0;

  const flushApp11Run = () => {
    if (app11Run.length === 0) return;
    const combined = concatUint8Arrays(app11Run, MAX_C2PA_DECODE_BYTES);
    app11Run = [];
    app11RunHasJumbBox = false;
    const rawText = decodeUtf8(combined, 0, combined.length, MAX_C2PA_DECODE_BYTES).replace(
      /\u0000+/g,
      " ",
    );
    if (rawText.length === 0) return;
    const looksLikeC2pa =
      /(?:c2pa|jumb|trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia|algorithmicMedia|compositeSynthetic|trainedAlgorithmicData|digitalSourceType)/i.test(
        rawText,
      );
    if (looksLikeC2pa) {
      if (/(?:c2pa|jumb)/i.test(rawText)) {
        meta.c2paDetected = true;
      }
      meta.c2paSnippets.push(rawText);
    }
  };

  while (
    pos < bytes.length &&
    segments < MAX_CHUNKS &&
    metadataBytesScanned < MAX_JPEG_HEADER_SCAN_BYTES
  ) {
    segments++;

    // JPEG markers begin with 0xFF (possibly repeated fill bytes)
    if (bytes[pos] !== 0xff) {
      break;
    }
    while (pos < bytes.length && bytes[pos] === 0xff) {
      pos++;
    }
    if (pos >= bytes.length) {
      break;
    }

    const marker = bytes[pos++];

    // Stop at Start of Scan (0xFFDA) or End of Image (0xFFD9)
    if (marker === 0xda || marker === 0xd9) {
      break;
    }

    // Standalone markers without payload length
    if (
      marker === 0x00 ||
      marker === 0x01 ||
      marker === 0xd8 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      continue;
    }

    if (pos + 2 > bytes.length) {
      break;
    }
    const segLen = readUint16BE(bytes, pos);
    if (segLen < 2) {
      break;
    }

    const payloadStart = pos + 2;
    const payloadEnd = Math.min(bytes.length, pos + segLen);
    const payloadLen = payloadEnd - payloadStart;

    if (marker !== 0xeb && app11Run.length > 0) {
      flushApp11Run();
    }

    if (marker === 0xe2) {
      // APP2 (ICC_PROFILE / MPF): skip cleanly WITHOUT counting against metadata scan budget!
      const nextPos = pos + segLen;
      if (nextPos <= pos || nextPos > bytes.length) {
        break;
      }
      pos = nextPos;
      continue;
    }

    if (marker === 0xe1) {
      metadataBytesScanned += segLen;
      // APP1: EXIF, Standard XMP, or Extended XMP
      if (
        payloadStart + 6 <= payloadEnd &&
        bytes[payloadStart] === 0x45 &&
        bytes[payloadStart + 1] === 0x78 &&
        bytes[payloadStart + 2] === 0x69 &&
        bytes[payloadStart + 3] === 0x66 &&
        bytes[payloadStart + 4] === 0x00 &&
        bytes[payloadStart + 5] === 0x00
      ) {
        parseTiffExif(bytes, payloadStart + 6, payloadEnd - (payloadStart + 6), meta.exif);
      } else if (
        bytesMatchAscii(bytes, payloadStart, payloadEnd, "http://ns.adobe.com/xap/1.0/\0")
      ) {
        const xmpText = decodeUtf8(bytes, payloadStart + 29, payloadEnd);
        if (xmpText.length > 0) {
          meta.textSnippets.push(xmpText);
        }
      } else if (
        bytesMatchAscii(bytes, payloadStart, payloadEnd, "http://ns.adobe.com/xmp/extension/\0")
      ) {
        // Extended XMP: 35-byte namespace + optional 32-byte ASCII hex GUID + 4-byte totalLen + 4-byte offset
        const afterNs = payloadStart + 35;
        let chunkStart = afterNs;
        if (afterNs + 40 < payloadEnd && isAsciiHexRun(bytes, afterNs, 32)) {
          chunkStart = afterNs + 40;
        }
        if (chunkStart < payloadEnd && extXmpBytes < MAX_TEXT_DECODE_BYTES) {
          const slice = bytes.subarray(chunkStart, payloadEnd);
          extXmpParts.push(slice);
          extXmpBytes += slice.byteLength;
        }
      }
    } else if (marker === 0xeb) {
      // APP11: JPEG XT / JUMBF / C2PA metadata — concatenate contiguous APP11 segments
      if (app11BytesScanned < MAX_C2PA_DECODE_BYTES && payloadLen > 0) {
        let dataSlice: Uint8Array;
        if (payloadLen > 10 && bytesMatchAscii(bytes, payloadStart, payloadEnd, "CI")) {
          // Strip 10-byte JPEG XT box header when "CI" marker is present
          dataSlice = bytes.subarray(payloadStart + 10, payloadEnd);
        } else if (
          payloadLen >= 16 &&
          bytesMatchAscii(bytes, payloadStart, payloadEnd, "JP") &&
          bytesMatchAscii(bytes, payloadStart + 12, payloadEnd, "jumb")
        ) {
          // Standard ISO 18477-3 / C2PA JPEG XT JUMBF box:
          // CI="JP"(2) + En(2) + Z(4) + LBox(4) + TBox="jumb"(4) + body
          if (!app11RunHasJumbBox) {
            app11RunHasJumbBox = true;
            dataSlice = bytes.subarray(payloadStart + 8, payloadEnd);
          } else {
            // Continuation segment repeats the 16-byte JP+En+Z+LBox+TBox header
            dataSlice = bytes.subarray(payloadStart + 16, payloadEnd);
          }
        } else {
          // Raw concat fallback
          dataSlice = bytes.subarray(payloadStart, payloadEnd);
        }
        if (dataSlice.byteLength > 0) {
          app11Run.push(dataSlice);
          app11BytesScanned += dataSlice.byteLength;
        }
      }
    } else if (marker === 0xfe) {
      metadataBytesScanned += segLen;
      // COM: JPEG comment
      const comment = decodeUtf8(bytes, payloadStart, payloadEnd);
      if (comment.length > 0) {
        meta.textSnippets.push(comment);
      }
    } else {
      metadataBytesScanned += Math.min(segLen, 16_384);
    }

    const nextPos = pos + segLen;
    if (nextPos <= pos || nextPos > bytes.length) {
      break;
    }
    pos = nextPos;
  }

  flushApp11Run();

  if (extXmpParts.length > 0) {
    const extBuf = concatUint8Arrays(extXmpParts, MAX_TEXT_DECODE_BYTES);
    const extText = decodeUtf8(extBuf, 0, extBuf.length);
    if (extText.length > 0) {
      meta.textSnippets.push(extText);
    }
  }
}

function isWebp(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytesMatchAscii(bytes, 0, 4, "RIFF") &&
    bytesMatchAscii(bytes, 8, 12, "WEBP")
  );
}

function parseWebp(bytes: Uint8Array, meta: ExtractedMetadata): void {
  let pos = 12;
  let chunks = 0;

  while (pos + 8 <= bytes.length && chunks < MAX_CHUNKS) {
    chunks++;
    const fourCC = decodeLatin1(bytes, pos, pos + 4);
    const chunkSize = readUint32LE(bytes, pos + 4);
    const dataStart = pos + 8;

    if (chunkSize > 0x7fff_ffff) {
      break;
    }

    const dataEnd = Math.min(bytes.length, dataStart + chunkSize);

    if (fourCC === "EXIF") {
      parseTiffExif(bytes, dataStart, dataEnd - dataStart, meta.exif);
    } else if (fourCC === "XMP ") {
      const xmpText = decodeUtf8(bytes, dataStart, dataEnd);
      if (xmpText.length > 0) {
        meta.textSnippets.push(xmpText);
      }
    } else if (fourCC === "C2PA" || fourCC === "c2pa") {
      meta.c2paDetected = true;
      const rawText = decodeUtf8(bytes, dataStart, dataEnd, MAX_C2PA_DECODE_BYTES).replace(
        /\u0000+/g,
        " ",
      );
      if (rawText.length > 0) {
        meta.c2paSnippets.push(rawText);
      }
    }

    // RIFF chunks are padded to an even byte boundary
    const paddedSize = chunkSize + (chunkSize & 1);
    const nextPos = dataStart + paddedSize;
    if (nextPos <= pos || nextPos > bytes.length) {
      break;
    }
    pos = nextPos;
  }
}

interface PatternRule {
  label: string;
  regex: RegExp;
  group?: string;
}

const AI_TEXT_RULES: readonly PatternRule[] = [
  { label: "ComfyUI", regex: /\bcomfyui\b/i },
  { label: "Automatic1111", regex: /\bautomatic1111\b/i },
  { label: "Stable Diffusion", regex: /\bstable[\s_-]*diffusion\b/i },
  { label: "SDXL", regex: /\bsdxl\b/i },
  { label: "Midjourney", regex: /\bmidjourney\b/i },
  { label: "NijiJourney", regex: /\bniji[\s_-]*journey\b/i },
  { label: "Midjourney DigitalImageGUID", regex: /\bDigitalImageGUID\b/i },
  { label: "DALL-E", regex: /\bdall[\s\-·\u00b7]+e(?:\b|\d)/i },
  { label: "GPT-Image", regex: /\bgpt-image-\d+\b/i },
  { label: "Made with Google AI", regex: /\bmade\s+with\s+google\s+ai\b/i },
  { label: "NovelAI", regex: /\bnovelai\b/i },
  { label: "InvokeAI", regex: /\b(?:invokeai_metadata|invokeai|sd-metadata)\b/i },
  { label: "SwarmUI", regex: /\b(?:sui_image_params|swarmui)\b/i },
  { label: "Fooocus", regex: /\b(?:fooocus_scheme|fooocus)\b/i },
  { label: "Draw Things", regex: /\bdraw\s+things\b/i },
  { label: "DreamStudio", regex: /\bdreamstudio\b/i },
  { label: "Adobe Firefly", regex: /\badobe[\s_-]+firefly\b/i },
  { label: "Ideogram", regex: /\b(?:ideogram\.ai|ideogram[\s_-]+(?:ai|v?\d+(?:\.\d+)?))\b/i },
  { label: "Leonardo AI", regex: /\bleonardo[\s.]ai\b/i },
  {
    label: "Flux / Black Forest Labs",
    regex: /\b(?:flux[\s._-]*(?:1|2|dev|pro|schnell|kontext)|black\s+forest\s+labs)\b/i,
  },
  { label: "Recraft", regex: /\b(?:recraft\.ai|recraft[\s_-]+(?:ai|v?\d+(?:\.\d+)?))\b/i },
  { label: "Krea AI", regex: /\bkrea[\s_-]+ai\b/i },
  { label: "Playground AI", regex: /\bplayground[\s_-]+ai\b/i },
  { label: "NightCafe", regex: /\bnightcafe\b/i },
  { label: "Civitai", regex: /\bcivitai\b/i },
  { label: "HiDream", regex: /\bhidream\b/i },
  { label: "Seedream", regex: /\bseedream\b/i },
  { label: "Qwen-Image", regex: /\bqwen[\s_-]*image\b/i },
  { label: "SD.Next", regex: /\bsd\.next\b/i },
  {
    label: "SD WebUI Forge",
    regex: /\b(?:sd[\s_-]*webui[\s_-]*forge|webui[\s_-]*forge|stable[\s_-]*diffusion[\s_-]*forge|reforge)\b/i,
  },
  {
    label: "C2PA compositeWithTrainedAlgorithmicMedia",
    regex: /compositeWithTrainedAlgorithmicMedia/i,
    group: "c2pa-ai",
  },
  {
    label: "C2PA TrainedAlgorithmicMedia",
    regex: /trainedAlgorithmicMedia/i,
    group: "c2pa-ai",
  },
  {
    label: "C2PA trainedAlgorithmicData",
    regex: /trainedAlgorithmicData/i,
    group: "c2pa-ai",
  },
  {
    label: "C2PA compositeSynthetic",
    regex: /compositeSynthetic/i,
    group: "c2pa-ai",
  },
  {
    label: "C2PA algorithmicMedia",
    regex: /algorithmicMedia/i,
    group: "c2pa-ai",
  },
];

const UPSCALER_TEXT_RULES: readonly PatternRule[] = [
  { label: "Topaz Gigapixel AI", regex: /\btopaz[\s_-]+gigapixel[\s_-]+ai\b/i, group: "topaz-gigapixel" },
  { label: "Topaz Gigapixel", regex: /\btopaz[\s_-]+gigapixel\b/i, group: "topaz-gigapixel" },
  { label: "Gigapixel AI", regex: /\bgigapixel[\s_-]+ai\b/i, group: "topaz-gigapixel" },
  { label: "Topaz Photo AI", regex: /\btopaz[\s_-]+photo[\s_-]+ai\b/i, group: "topaz-photo" },
  { label: "Topaz Photo", regex: /\btopaz[\s_-]+photo\b/i, group: "topaz-photo" },
  { label: "Upscayl", regex: /\bupscayl\b/i },
  { label: "Real-ESRGAN", regex: /\breal[\s_-]?esrgan\b/i, group: "esrgan" },
  { label: "R-ESRGAN", regex: /\br[\s_-]?esrgan\b/i, group: "esrgan" },
  { label: "ESRGAN", regex: /\besrgan\b/i, group: "esrgan" },
  { label: "SUPIR", regex: /\bsupir\b/i },
  { label: "4x-UltraSharp", regex: /\b4x[\s_-]*ultrasharp\b/i },
  { label: "4x_NMKD", regex: /\b4x[\s_-]*nmkd\b/i },
  { label: "SwinIR", regex: /\bswinir\b/i },
  { label: "Krea Enhancer", regex: /\bkrea[\s_-]+enhancer\b/i },
  { label: "Clarity Upscaler", regex: /\bclarity[\s_-]+upscaler\b/i },
  { label: "HitPaw", regex: /\bhitpaw\b/i },
  { label: "waifu2x", regex: /\bwaifu2x\b/i },
  { label: "chaiNNer", regex: /\bchainner\b/i },
  { label: "Magnific AI", regex: /\bmagnific[\s_-]+ai\b/i },
  { label: "Let's Enhance", regex: /\blet['’]?s[\s_-]+enhance\b/i },
  { label: "Bigjpg", regex: /\bbigjpg\b/i },
  { label: "Cupscale", regex: /\bcupscale\b/i },
];

const CREATOR_TOOL_RULES: readonly PatternRule[] = [
  { label: "Blender", regex: /\bblender\b/i },
  { label: "Octane", regex: /\boctane(?:\s*render)?\b/i },
  { label: "Cinema 4D", regex: /\b(?:cinema\s*4d|maxon\s*c4d)\b/i },
  { label: "Houdini", regex: /\bhoudini\b/i },
  { label: "Clip Studio Paint", regex: /\bclip\s*studio\s*paint\b/i },
  { label: "Procreate", regex: /\bprocreate\b/i },
  { label: "Krita", regex: /\bkrita\b/i },
  { label: "PaintTool SAI", regex: /\bpainttool\s*sai\b/i },
  { label: "Adobe Illustrator", regex: /\badobe\s*illustrator\b/i },
  { label: "Figma", regex: /\bfigma\b/i },
  { label: "Lightroom", regex: /\blightroom\b/i },
  { label: "Capture One", regex: /\bcapture\s*one\b/i },
  { label: "Darktable", regex: /\bdarktable\b/i },
  { label: "Photoshop", regex: /\bphotoshop\b/i },
];

const CAMERA_MAKER_ALLOWLIST_RE =
  /\b(?:canon|nikon|sony|fujifilm|fuji|leica|hasselblad|olympus|om\s+digital|om\s+system|panasonic|lumix|pentax|ricoh|sigma|phase\s+one|dji|apple|iphone|samsung|google|pixel|xiaomi|oneplus|huawei|gopro|minolta|konica|mamiya|kodak|epson|cruse|better\s+light)\b/i;

const C2PA_AI_GENERATOR_RE =
  /\b(?:openai|chatgpt|dall[\s\-·\u00b7]*e|gpt-image-\d+|firefly|midjourney|nijijourney|google\s+ai|imagen|gemini|black\s+forest\s+labs|flux|stable\s+diffusion|stability\s+ai|ideogram|recraft|bing\s+image|microsoft\s+designer|meta\s+ai|grok|xai|runway|seedream|hidream|qwen[\s_-]*image|krea|leonardo|nightcafe|playground)\b/i;

function addUnique(list: string[], value: string): void {
  if (!list.includes(value)) {
    list.push(value);
  }
}

function scanRules(text: string, rules: readonly PatternRule[], reasons: string[]): void {
  if (!text) return;
  const matchedGroups = new Set<string>();
  for (const rule of rules) {
    if (rule.group && matchedGroups.has(rule.group)) {
      continue;
    }
    if (rule.regex.test(text)) {
      addUnique(reasons, rule.label);
      if (rule.group) {
        matchedGroups.add(rule.group);
      }
    }
  }
}

function isNovelAiCommentJson(text: string): boolean {
  return (
    text.includes("{") &&
    /"uc"\s*:/.test(text) &&
    /"steps"\s*:/.test(text) &&
    /"scale"\s*:/.test(text)
  );
}

const SOFTWARE_ONLY_AI_RULES: readonly PatternRule[] = [
  { label: "Ideogram", regex: /\bideogram\b/i },
  { label: "Recraft", regex: /\brecraft\b/i },
];

function isForgeSoftwareToken(text: string): boolean {
  if (!/\bforge\b/i.test(text)) return false;
  if (/\b(?:fontforge|sourceforge|sound\s*forge|curseforge)\b/i.test(text)) return false;
  return true;
}

function inspectStructuredText(
  keyword: string,
  val: string,
  compressed: boolean,
  aiReasons: string[],
  upscalerReasons: string[],
): void {
  const kwLower = keyword.trim().toLowerCase();

  if (kwLower === "dream") {
    addUnique(aiReasons, 'PNG "Dream" AI chunk');
  } else if (kwLower === "digitalimageguid") {
    addUnique(aiReasons, "Midjourney DigitalImageGUID");
  } else if (kwLower === "invokeai_metadata" || kwLower === "sd-metadata") {
    addUnique(aiReasons, "InvokeAI");
  } else if (kwLower === "sui_image_params") {
    addUnique(aiReasons, "SwarmUI");
  } else if (kwLower === "fooocus_scheme") {
    addUnique(aiReasons, "Fooocus");
  } else if (kwLower === "parameters") {
    if (compressed && val.length === 0) {
      addUnique(aiReasons, 'PNG zTXt "parameters" chunk');
    } else if (/\b(?:Steps|Sampler|CFG\s*scale)\s*:/i.test(val)) {
      addUnique(aiReasons, "PNG parameters (Stable Diffusion)");
      if (/\bVersion\s*:\s*[^\n]*\bforge\b/i.test(val)) {
        addUnique(aiReasons, "SD WebUI Forge");
      }
    }
  } else if (kwLower === "workflow") {
    if (compressed && val.length === 0) {
      addUnique(aiReasons, 'PNG zTXt "workflow" chunk');
    } else if (val.includes("{") && /(?:nodes|class_type|KSampler)/.test(val)) {
      addUnique(aiReasons, "PNG ComfyUI workflow");
    }
  } else if (kwLower === "prompt") {
    if (compressed && val.length === 0) {
      addUnique(aiReasons, 'PNG zTXt "prompt" chunk');
    } else if (val.includes("{") && /class_type/.test(val)) {
      addUnique(aiReasons, "PNG ComfyUI prompt");
    }
  } else if (kwLower === "comment" && isNovelAiCommentJson(val)) {
    addUnique(aiReasons, "NovelAI Comment JSON");
  }

  if (val.length > 0) {
    if (
      (kwLower === "description" || kwLower === "comment") &&
      /\bJob\s*ID\s*:\s*[0-9a-zA-Z_-]{6,}/i.test(val)
    ) {
      addUnique(aiReasons, "Midjourney Job ID");
    }
    if (kwLower === "software" || kwLower === "creator" || kwLower === "creation tool") {
      if (isForgeSoftwareToken(val)) {
        addUnique(aiReasons, "SD WebUI Forge");
      }
      scanRules(val, SOFTWARE_ONLY_AI_RULES, aiReasons);
    }
    if (isNovelAiCommentJson(val)) {
      addUnique(aiReasons, "NovelAI Comment JSON");
    }
    scanRules(val, AI_TEXT_RULES, aiReasons);
    scanRules(val, UPSCALER_TEXT_RULES, upscalerReasons);
  }
}

function inspectC2paSnippet(text: string, aiReasons: string[], upscalerReasons: string[]): void {
  if (!text) return;
  scanRules(text, AI_TEXT_RULES, aiReasons);
  scanRules(text, SOFTWARE_ONLY_AI_RULES, aiReasons);
  scanRules(text, UPSCALER_TEXT_RULES, upscalerReasons);
  if (/c2pa\.created/i.test(text) && C2PA_AI_GENERATOR_RE.test(text)) {
    addUnique(aiReasons, "C2PA c2pa.created AI generator");
  }
}

function inspectExifMakeModelForAi(
  value: string | undefined,
  fieldLabel: "Make" | "Model",
  aiReasons: string[],
  upscalerReasons: string[],
): boolean {
  if (!value) return false;
  let poisoned = false;

  if (/^\s*(?:prompt|workflow)\s*:/i.test(value) || /\b(?:prompt|workflow)\s*:\s*\{/i.test(value)) {
    addUnique(aiReasons, `EXIF ${fieldLabel} ComfyUI metadata`);
    poisoned = true;
  } else if (value.includes("{") && /(?:class_type|KSampler|"nodes"|"inputs")/i.test(value)) {
    addUnique(aiReasons, `EXIF ${fieldLabel} ComfyUI JSON`);
    poisoned = true;
  } else if (/\b(?:Steps|Sampler|CFG\s*scale)\s*:/i.test(value)) {
    addUnique(aiReasons, `EXIF ${fieldLabel} (Stable Diffusion)`);
    poisoned = true;
  }

  const beforeAi = aiReasons.length;
  const beforeUp = upscalerReasons.length;
  scanRules(value, AI_TEXT_RULES, aiReasons);
  scanRules(value, UPSCALER_TEXT_RULES, upscalerReasons);
  if (aiReasons.length > beforeAi || upscalerReasons.length > beforeUp) {
    poisoned = true;
  }

  if (value.includes("{") || value.includes("}") || value.length > 100) {
    poisoned = true;
  }

  return poisoned;
}

function buildValidatedCameraName(
  make: string | undefined,
  model: string | undefined,
  makePoisoned: boolean,
  modelPoisoned: boolean,
): string | undefined {
  if (makePoisoned || modelPoisoned) {
    return undefined;
  }
  const cleanMake = cleanExifField(make);
  const cleanModel = cleanExifField(model);
  if (!cleanMake && !cleanModel) {
    return undefined;
  }

  let candidate: string;
  if (cleanMake && cleanModel) {
    const makeLower = cleanMake.toLowerCase();
    const modelLower = cleanModel.toLowerCase();
    if (modelLower.startsWith(makeLower)) {
      candidate = cleanModel;
    } else {
      const makeBrand = cleanMake.split(/\s+/)[0]?.toLowerCase() ?? "";
      if (
        makeBrand.length >= 3 &&
        (modelLower === makeBrand || modelLower.startsWith(`${makeBrand} `))
      ) {
        candidate = cleanModel;
      } else {
        candidate = `${cleanMake} ${cleanModel}`;
      }
    }
  } else {
    candidate = (cleanModel ?? cleanMake)!;
  }

  if (!CAMERA_MAKER_ALLOWLIST_RE.test(candidate)) {
    return undefined;
  }
  return candidate;
}

function extractCreatorTool(meta: ExtractedMetadata): string | undefined {
  const candidates: string[] = [];
  if (meta.exif.software) {
    candidates.push(meta.exif.software);
  }
  for (const chunk of meta.pngTexts) {
    const kw = chunk.keyword.toLowerCase();
    if (
      chunk.text.length > 0 &&
      (kw === "software" ||
        kw === "creator" ||
        kw === "source" ||
        kw.includes("xmp") ||
        kw === "creation tool")
    ) {
      candidates.push(chunk.text);
    }
  }
  for (const snippet of meta.textSnippets) {
    const xmpTag = snippet.match(/<xmp:CreatorTool[^>]*>([^<]{1,160})<\/xmp:CreatorTool>/i);
    if (xmpTag?.[1]) candidates.push(xmpTag[1]);
    const xmpAttr = snippet.match(/xmp:CreatorTool\s*=\s*["']([^"']{1,160})["']/i);
    if (xmpAttr?.[1]) candidates.push(xmpAttr[1]);
    const tiffSoft = snippet.match(/<tiff:Software[^>]*>([^<]{1,160})<\/tiff:Software>/i);
    if (tiffSoft?.[1]) candidates.push(tiffSoft[1]);
    const tiffSoftAttr = snippet.match(/tiff:Software\s*=\s*["']([^"']{1,160})["']/i);
    if (tiffSoftAttr?.[1]) candidates.push(tiffSoftAttr[1]);
  }

  for (const text of candidates) {
    for (const rule of CREATOR_TOOL_RULES) {
      if (rule.regex.test(text)) {
        return rule.label;
      }
    }
  }
  return undefined;
}

function parseExifYear(dateTaken?: string): number | undefined {
  if (!dateTaken) return undefined;
  const match = dateTaken.match(/(?:^|\b)((?:1\d|20)\d{2})(?:[:\-/\s]|$)/);
  if (!match) return undefined;
  const year = Number.parseInt(match[1], 10);
  if (!Number.isFinite(year) || year < 1000 || year > 2100) {
    return undefined;
  }
  return year;
}

function evaluateMetadata(meta: ExtractedMetadata): ForensicsReport {
  const aiReasons: string[] = [];
  const upscalerReasons: string[] = [];

  // 1. Inspect structured PNG text keywords & payloads
  for (const chunk of meta.pngTexts) {
    inspectStructuredText(chunk.keyword, chunk.text, chunk.compressed, aiReasons, upscalerReasons);
  }

  // 2. Scan EXIF Make & Model for ComfyUI / AI / upscaler BEFORE camera validation
  const makePoisoned = inspectExifMakeModelForAi(
    meta.exif.make,
    "Make",
    aiReasons,
    upscalerReasons,
  );
  const modelPoisoned = inspectExifMakeModelForAi(
    meta.exif.model,
    "Model",
    aiReasons,
    upscalerReasons,
  );

  // 3. Scan remaining EXIF / XMP / COM snippets
  const scanPool: string[] = [];
  if (meta.exif.software) {
    scanPool.push(meta.exif.software);
    if (isForgeSoftwareToken(meta.exif.software)) {
      addUnique(aiReasons, "SD WebUI Forge");
    }
    scanRules(meta.exif.software, SOFTWARE_ONLY_AI_RULES, aiReasons);
  }
  if (meta.exif.imageDescription) scanPool.push(meta.exif.imageDescription);
  if (meta.exif.userComment) {
    scanPool.push(meta.exif.userComment);
    if (/\b(?:Steps|Sampler|CFG\s*scale)\s*:/i.test(meta.exif.userComment)) {
      addUnique(aiReasons, "EXIF UserComment (Stable Diffusion)");
    }
  }
  for (const snippet of meta.textSnippets) {
    scanPool.push(snippet);
    const creatorToolMatch = snippet.match(
      /<(?:xmp:CreatorTool|tiff:Software)[^>]*>([^<]{1,160})<\/(?:xmp:CreatorTool|tiff:Software)>/i,
    );
    if (creatorToolMatch?.[1]) {
      scanRules(creatorToolMatch[1], SOFTWARE_ONLY_AI_RULES, aiReasons);
    }
    const creatorToolAttr = snippet.match(
      /(?:xmp:CreatorTool|tiff:Software)\s*=\s*["']([^"']{1,160})["']/i,
    );
    if (creatorToolAttr?.[1]) {
      scanRules(creatorToolAttr[1], SOFTWARE_ONLY_AI_RULES, aiReasons);
    }
  }

  for (const text of scanPool) {
    if (isNovelAiCommentJson(text)) {
      addUnique(aiReasons, "NovelAI Comment JSON");
    }
    if (/\bJob\s*ID\s*:\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(text)) {
      addUnique(aiReasons, "Midjourney Job ID");
    }
    scanRules(text, AI_TEXT_RULES, aiReasons);
    scanRules(text, UPSCALER_TEXT_RULES, upscalerReasons);
  }

  // 4. Scan C2PA / JUMBF chunks (PNG caBX, WebP C2PA, concatenated JPEG APP11)
  for (const c2paText of meta.c2paSnippets) {
    inspectC2paSnippet(c2paText, aiReasons, upscalerReasons);
  }

  // 5. Assemble strictly allowlisted camera & clean provenance metadata
  const camera = buildValidatedCameraName(
    meta.exif.make,
    meta.exif.model,
    makePoisoned,
    modelPoisoned,
  );
  const creatorTool = extractCreatorTool(meta);
  const software = cleanExifField(meta.exif.software);
  const dateTaken =
    cleanExifField(meta.exif.dateTimeOriginal) ?? cleanExifField(meta.exif.dateTime);
  const year = parseExifYear(dateTaken);
  const isPreAiExif = year !== undefined ? year >= 1000 && year <= 2021 : undefined;

  const report: ForensicsReport = {
    aiDetected: aiReasons.length > 0,
    aiReasons,
    upscalerDetected: upscalerReasons.length > 0,
    upscalerReasons,
  };

  if (meta.c2paDetected) report.c2paDetected = true;
  if (camera !== undefined) report.camera = camera;
  if (creatorTool !== undefined) report.creatorTool = creatorTool;
  if (software !== undefined) report.software = software;
  if (dateTaken !== undefined) report.dateTaken = dateTaken;
  if (isPreAiExif !== undefined) report.isPreAiExif = isPreAiExif;

  return report;
}

function extractRawMetadata(
  rawBytes: Uint8Array | ArrayBuffer,
  collectIdat: boolean,
): ExtractedMetadata | null {
  let bytes: Uint8Array;
  try {
    bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  } catch {
    return null;
  }

  if (bytes.byteLength < 8) {
    return null;
  }

  const meta: ExtractedMetadata = {
    exif: {},
    pngTexts: [],
    textSnippets: [],
    c2paSnippets: [],
    c2paDetected: false,
    pngIdatChunks: [],
  };

  try {
    if (isPng(bytes)) {
      parsePng(bytes, meta, collectIdat);
    } else if (isJpeg(bytes)) {
      parseJpeg(bytes, meta);
    } else if (isWebp(bytes)) {
      parseWebp(bytes, meta);
    }
  } catch {
    // Never propagate binary parsing errors on corrupt inputs
  }

  return meta;
}

/**
 * Inspect raw PNG, JPEG, or WebP file headers (EXIF TIFF, XMP, Extended XMP,
 * C2PA/JUMBF caBX/C2PA/APP11, JPEG COM, PNG tEXt/iTXt/zTXt/eXIf) for AI generation
 * metadata, AI upscaler fingerprints, creator tools, and validated camera EXIF.
 *
 * Strictly bounds-checked so truncated or corrupt files never throw.
 */
export function inspectImageForensics(rawBytes: Uint8Array | ArrayBuffer): ForensicsReport {
  const meta = extractRawMetadata(rawBytes, false);
  if (!meta) {
    return {
      aiDetected: false,
      aiReasons: [],
      upscalerDetected: false,
      upscalerReasons: [],
    };
  }
  return evaluateMetadata(meta);
}

// ---------------------------------------------------------------------------
// Async Forensics: zTXt/iTXt Zlib Decompression + 152-Row Streaming Stealth LSB
// ---------------------------------------------------------------------------

async function inflateZlibLimited(
  inputs: Uint8Array[],
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === "undefined" || inputs.length === 0 || maxBytes <= 0) {
    return null;
  }

  try {
    const ds = new DecompressionStream("deflate");
    const writer = ds.writable.getWriter();
    const reader = ds.readable.getReader();

    let stopped = false;
    const writePromise = (async () => {
      try {
        const sliceSize = 16_384;
        for (const chunk of inputs) {
          if (stopped) break;
          for (let off = 0; off < chunk.byteLength; off += sliceSize) {
            if (stopped) break;
            const end = Math.min(chunk.byteLength, off + sliceSize);
            const copy = new Uint8Array(end - off);
            copy.set(chunk.subarray(off, end));
            await writer.write(copy);
          }
        }
        if (!stopped) {
          await writer.close();
        }
      } catch {
        // Expected on early stop or corrupt zlib streams
      }
    })();

    const outChunks: Uint8Array[] = [];
    let total = 0;

    try {
      while (total < maxBytes) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          const remaining = maxBytes - total;
          if (value.byteLength >= remaining) {
            outChunks.push(value.subarray(0, remaining));
            total += remaining;
            stopped = true;
            break;
          }
          outChunks.push(value);
          total += value.byteLength;
        }
      }
    } catch {
      // Corrupt/truncated zlib stream — preserve any decoded prefix
    } finally {
      stopped = true;
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      try {
        await writer.abort();
      } catch {
        // ignore
      }
      await writePromise.catch(() => {});
    }

    if (total === 0) {
      return null;
    }

    const out = new Uint8Array(total);
    let pos = 0;
    for (const c of outChunks) {
      out.set(c, pos);
      pos += c.byteLength;
    }
    return out;
  } catch {
    return null;
  }
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilterPngCol0(
  inflated: Uint8Array,
  rowBytes: number,
  bpp: number,
  rowCount: number,
): Uint8Array {
  const col0 = new Uint8Array(rowCount * bpp);
  const prev = new Uint8Array(bpp);
  const curr = new Uint8Array(bpp);

  for (let y = 0; y < rowCount; y++) {
    const rowOff = y * rowBytes;
    const filter = inflated[rowOff];

    for (let i = 0; i < bpp; i++) {
      const filt = inflated[rowOff + 1 + i];
      const a = 0; // Left byte is always 0 at x = 0 (i < bpp)
      const b = y > 0 ? prev[i] : 0;
      const c = 0; // Upper-left byte is always 0 at x = 0

      let recon: number;
      switch (filter) {
        case 0: // None
          recon = filt;
          break;
        case 1: // Sub
          recon = (filt + a) & 0xff;
          break;
        case 2: // Up
          recon = (filt + b) & 0xff;
          break;
        case 3: // Average
          recon = (filt + ((a + b) >> 1)) & 0xff;
          break;
        case 4: // Paeth
          recon = (filt + paethPredictor(a, b, c)) & 0xff;
          break;
        default:
          recon = filt;
          break;
      }

      curr[i] = recon;
      col0[y * bpp + i] = recon;
    }
    prev.set(curr);
  }

  return col0;
}

function decodeAsciiBytes(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

async function detectStealthPngLsb(
  header: PngHeaderInfo,
  idatChunks: Uint8Array[],
): Promise<{ detected: boolean; reason?: string }> {
  if (
    header.bitDepth !== 8 ||
    header.compressionMethod !== 0 ||
    header.filterMethod !== 0 ||
    header.interlaceMethod !== 0 ||
    (header.colorType !== 6 && header.colorType !== 2) ||
    header.width < 1 ||
    header.width > MAX_STEALTH_WIDTH ||
    idatChunks.length === 0
  ) {
    return { detected: false };
  }

  const isRgba = header.colorType === 6;
  const canCheckAlpha = isRgba && header.height >= 152;
  const canCheckRgb = header.height >= 51;
  if (!canCheckAlpha && !canCheckRgb) {
    return { detected: false };
  }

  const bpp = isRgba ? 4 : 3;
  const rowBytes = 1 + header.width * bpp;
  const rowsNeeded = Math.min(header.height, canCheckAlpha ? 152 : 51);
  const maxBytes = rowsNeeded * rowBytes;

  if (maxBytes <= 0 || maxBytes > MAX_STEALTH_INFLATE_BYTES) {
    return { detected: false };
  }

  const inflated = await inflateZlibLimited(idatChunks, maxBytes);
  if (!inflated || inflated.byteLength < rowBytes * 40) {
    return { detected: false };
  }

  const decodedRows = Math.min(rowsNeeded, Math.floor(inflated.byteLength / rowBytes));
  const col0 = unfilterPngCol0(inflated, rowBytes, bpp, decodedRows);

  // 1. RGBA alpha-channel LSB check: 1 bit/pixel from (A & 1), rows y = 0..119 (120 bits = 15 bytes)
  if (canCheckAlpha && decodedRows >= 152) {
    const alphaMagicBytes = new Uint8Array(15);
    for (let y = 0; y < 120; y++) {
      const bit = col0[y * 4 + 3] & 1;
      alphaMagicBytes[y >> 3] |= bit << (7 - (y & 7));
    }
    const alphaMagic = decodeAsciiBytes(alphaMagicBytes);
    if (alphaMagic === "stealth_pnginfo" || alphaMagic === "stealth_pngcomp") {
      return { detected: true, reason: "Stealth AI PNG metadata (NovelAI / SD)" };
    }
  }

  // 2. RGB / RGBA RGB-channel LSB check: 3 bits/pixel (R&1, G&1, B&1), rows y = 0..50 (first 120 bits = 15 bytes)
  if (canCheckRgb && decodedRows >= 51) {
    const rgbMagicBytes = new Uint8Array(15);
    let bitIdx = 0;
    for (let y = 0; y < 40; y++) {
      const base = y * bpp;
      const rBit = col0[base] & 1;
      const gBit = col0[base + 1] & 1;
      const bBit = col0[base + 2] & 1;
      rgbMagicBytes[bitIdx >> 3] |= rBit << (7 - (bitIdx & 7));
      bitIdx++;
      rgbMagicBytes[bitIdx >> 3] |= gBit << (7 - (bitIdx & 7));
      bitIdx++;
      rgbMagicBytes[bitIdx >> 3] |= bBit << (7 - (bitIdx & 7));
      bitIdx++;
    }
    const rgbMagic = decodeAsciiBytes(rgbMagicBytes);
    if (rgbMagic === "stealth_rgbinfo" || rgbMagic === "stealth_rgbcomp") {
      return { detected: true, reason: "Stealth AI RGB metadata (NovelAI / SD)" };
    }
  }

  return { detected: false };
}

/**
 * Full async forensics inspection: runs all synchronous container checks,
 * natively decompresses PNG `zTXt` and compressed `iTXt` chunks via
 * `DecompressionStream("deflate")`, and runs the 152-row streaming PNG
 * `stealth_pnginfo` / `stealth_rgbinfo` LSB steganography detector.
 */
export async function inspectImageForensicsAsync(
  rawBytes: Uint8Array | ArrayBuffer,
): Promise<ForensicsReport> {
  const meta = extractRawMetadata(rawBytes, true);
  if (!meta) {
    return {
      aiDetected: false,
      aiReasons: [],
      upscalerDetected: false,
      upscalerReasons: [],
    };
  }

  // 1. Decompress PNG zTXt / compressed iTXt chunks up to 256 KiB each
  for (const chunk of meta.pngTexts) {
    if (!chunk.compressed || !chunk.compressedPayload || chunk.compressedPayload.byteLength === 0) {
      continue;
    }
    const inflated = await inflateZlibLimited([chunk.compressedPayload], MAX_TEXT_DECODE_BYTES);
    if (!inflated || inflated.byteLength === 0) {
      continue;
    }
    const text = chunk.isUtf8
      ? decodeUtf8(inflated, 0, inflated.byteLength, MAX_TEXT_DECODE_BYTES)
      : decodeLatin1(inflated, 0, inflated.byteLength, MAX_TEXT_DECODE_BYTES);
    if (text.length > 0) {
      chunk.text = text;
      meta.textSnippets.push(text);
    }
  }

  const report = evaluateMetadata(meta);

  // 2. 152-row streaming stealth_pnginfo / stealth_rgbinfo detector on 8-bit PNGs
  if (meta.pngHeader && meta.pngIdatChunks.length > 0) {
    const stealth = await detectStealthPngLsb(meta.pngHeader, meta.pngIdatChunks);
    if (stealth.detected && stealth.reason) {
      report.aiDetected = true;
      report.stealthAiDetected = true;
      addUnique(report.aiReasons, stealth.reason);
    }
  }

  return report;
}
