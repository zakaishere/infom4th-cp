// Minimal dependency-free PDF text extraction for contest statement PDFs.
// It handles FlateDecode/ASCIIHexDecode/ASCII85Decode streams and the common
// PDF text operators. It is intentionally conservative: scanned/image-only PDFs
// produce no text and are skipped by the catalog builder.
import fs from 'node:fs';
import zlib from 'node:zlib';

const LIGATURES = new Map([
  [2, 'fi'],
  [3, 'fl'],
  [12, 'fi'],
  [14, 'fi']
]);

function decodeOctal(code) {
  const value = parseInt(code, 8);
  return LIGATURES.get(value) || String.fromCharCode(value);
}

function decodePdfString(raw) {
  let out = '';
  for (let i = 1; i < raw.length - 1; i += 1) {
    const char = raw[i];
    if (char !== '\\') {
      out += char;
      continue;
    }
    const next = raw[i + 1];
    if (next === 'n') { out += '\n'; i += 1; }
    else if (next === 'r') { out += '\r'; i += 1; }
    else if (next === 't') { out += '\t'; i += 1; }
    else if (next === 'b') { out += '\b'; i += 1; }
    else if (next === 'f') { out += '\f'; i += 1; }
    else if (/[0-7]/.test(next || '')) {
      const code = (next + (raw[i + 2] || '') + (raw[i + 3] || '')).match(/^[0-7]{1,3}/)?.[0] || next;
      out += decodeOctal(code);
      i += code.length;
    } else {
      out += next || '';
      i += 1;
    }
  }
  return out;
}

function decodeHexString(raw) {
  const hex = raw.slice(1, -1).replace(/\s+/g, '');
  const bytes = [];
  for (let i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  return Buffer.from(bytes).toString('latin1');
}

function decodeAscii85(input) {
  let text = input.replace(/\s+/g, '');
  if (text.startsWith('<~')) text = text.slice(2);
  if (text.endsWith('~>')) text = text.slice(0, -2);
  const bytes = [];
  let group = [];
  for (const char of text) {
    if (char === 'z') {
      if (group.length) throw new Error('Bad ASCII85 z position');
      bytes.push(0, 0, 0, 0);
      continue;
    }
    group.push(char);
    if (group.length === 5) {
      let value = 0;
      for (const item of group) value = value * 85 + (item.charCodeAt(0) - 33);
      bytes.push((value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255);
      group = [];
    }
  }
  if (group.length > 1) {
    const pad = 5 - group.length;
    const padded = [...group, ...Array(pad).fill('u')];
    let value = 0;
    for (const item of padded) value = value * 85 + (item.charCodeAt(0) - 33);
    const raw = [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
    bytes.push(...raw.slice(0, group.length - 1));
  }
  return Buffer.from(bytes);
}

function applyFilters(data, filters) {
  let result = data;
  for (const filter of filters) {
    if (/FlateDecode/.test(filter)) {
      result = zlib.inflateSync(result);
    } else if (/ASCIIHexDecode/.test(filter)) {
      const hex = result.toString('latin1').replace(/[^0-9A-Fa-f]/g, '').replace(/>$/, '');
      const bytes = [];
      for (let i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
      result = Buffer.from(bytes);
    } else if (/ASCII85Decode/.test(filter)) {
      result = decodeAscii85(result.toString('latin1'));
    }
  }
  return result;
}

function contentText(content) {
  let out = '';
  let line = '';
  let inArray = false;
  let arrayStrings = [];
  let operands = [];

  const flush = () => {
    const trimmed = line.trim();
    if (trimmed) out += `${trimmed}\n`;
    line = '';
  };

  const tokenPattern = /\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]*>|\[|\]|[^\s\[\]()<>]+/g;
  const tokens = [...content.matchAll(tokenPattern)].flatMap(match => {
    const combined = match[0].match(/^([A-Za-z*'" ]+)(\/.+)$/);
    return combined ? [combined[1].trim(), combined[2]] : [match[0]];
  });
  for (const token of tokens) {

    if (token === '[') {
      inArray = true;
      arrayStrings = [];
      continue;
    }
    if (token === ']') {
      operands.push(arrayStrings);
      inArray = false;
      continue;
    }
    if (inArray) {
      if (token.startsWith('(')) arrayStrings.push(decodePdfString(token));
      else if (token.startsWith('<')) arrayStrings.push(decodeHexString(token));
      else if (/^-?\d+(\.\d+)?$/.test(token) && Math.abs(Number(token)) > 100) arrayStrings.push(' ');
      continue;
    }

    if (token.startsWith('(')) operands.push(decodePdfString(token));
    else if (token.startsWith('<')) operands.push(decodeHexString(token));
    else if (/^-?\d+(\.\d+)?$/.test(token)) operands.push(token);
    else {
      switch (token) {
        case 'BT':
          flush();
          operands = [];
          break;
        case 'ET':
          flush();
          operands = [];
          break;
        case 'Tj': {
          const value = operands[operands.length - 1];
          if (typeof value === 'string') line += value;
          operands = [];
          break;
        }
        case 'TJ': {
          const value = operands[operands.length - 1];
          if (Array.isArray(value)) line += value.join('');
          operands = [];
          break;
        }
        case 'Td':
        case 'TD':
        case 'T*':
        case "'":
        case '"':
          flush();
          operands = [];
          break;
        default:
          operands = [];
      }
    }
  }
  flush();
  return out;
}

function normalizeText(text) {
  let out = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ');
  for (let pass = 0; pass < 4; pass += 1) {
    out = out.replace(/\b([B-HJ-Zb-hj-z]) +([a-z])/g, '$1$2');
  }
  return out
    .split(/\n{2,}/)
    .map(paragraph => paragraph.replace(/\n+/g, ' ').replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n');
}

export function extractPdfText(file) {
  const buffer = fs.readFileSync(file);
  const source = buffer.toString('latin1');
  const chunks = [];
  const streamPattern = /stream\r?\n/g;
  let match;

  while ((match = streamPattern.exec(source))) {
    const start = match.index + match[0].length;
    const end = source.indexOf('endstream', start);
    if (end < 0) break;
    const before = source.slice(Math.max(0, start - 600), start);
    const filterMatch = before.match(/\/Filter\s*(\/[A-Za-z0-9]+|\[[^\]]*\])/g);
    const declared = filterMatch ? filterMatch[filterMatch.length - 1].replace(/^\/Filter\s*/, '').replace(/^\[|\]$/g, '') : '';
    const filters = declared.match(/\/[A-Za-z0-9]+/g)?.map(name => name.slice(1)) || [];
    const raw = source.slice(start, end).replace(/\r?\n$/, '');
    try {
      const data = filters ? applyFilters(Buffer.from(raw, 'latin1'), filters) : Buffer.from(raw, 'latin1');
      const text = contentText(data.toString('latin1'));
      if (text.trim()) chunks.push(text);
    } catch {
      // Image, font or unsupported stream. Statement text streams still work.
    }
    streamPattern.lastIndex = end + 9;
  }

  return normalizeText(chunks.join('\n'));
}

export function extractPdfChunks(file) {
  const buffer = fs.readFileSync(file);
  const source = buffer.toString('latin1');
  const chunks = [];
  const streamPattern = /stream\r?\n/g;
  let match;
  while ((match = streamPattern.exec(source))) {
    const start = match.index + match[0].length;
    const end = source.indexOf('endstream', start);
    if (end < 0) break;
    const before = source.slice(Math.max(0, start - 600), start);
    const filterMatch = before.match(/\/Filter\s*(\/[A-Za-z0-9]+|\[[^\]]*\])/g);
    const declared = filterMatch ? filterMatch[filterMatch.length - 1].replace(/^\/Filter\s*/, '').replace(/^\[|\]$/g, '') : '';
    const filters = declared.match(/\/[A-Za-z0-9]+/g)?.map(name => name.slice(1)) || [];
    const raw = source.slice(start, end).replace(/\r?\n$/, '');
    try {
      const data = filters ? applyFilters(Buffer.from(raw, 'latin1'), filters) : Buffer.from(raw, 'latin1');
      const text = contentText(data.toString('latin1'));
      if (text.trim()) chunks.push(normalizeText(text));
    } catch {}
    streamPattern.lastIndex = end + 9;
  }
  return chunks;
}

export { normalizeText, contentText };
