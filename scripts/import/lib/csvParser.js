'use strict';

const fs = require('fs');

/** Splits one CSV line into fields, honoring double-quoted fields with "" escaping. */
function splitCsvLine(line) {
  const fields = [];
  let buf = '';
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuote) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          buf += '"';
          i++;
        } else {
          inQuote = false;
        }
      } else {
        buf += ch;
      }
    } else if (ch === '"') {
      inQuote = true;
    } else if (ch === ',') {
      fields.push(buf);
      buf = '';
    } else {
      buf += ch;
    }
  }
  fields.push(buf);
  return fields;
}

/**
 * Reads a whole CSV file (small/medium files only) and returns { headers, rows }
 * where rows is an array of plain objects keyed by header.
 */
function readCsv(filePath) {
  let content = fs.readFileSync(filePath, 'utf8');
  if (content.charCodeAt(0) === 0xfeff) content = content.slice(1); // strip BOM
  const lines = content.split(/\r?\n/).filter((l) => l.length > 0);
  const headers = splitCsvLine(lines[0]).map((h) => h.trim());
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const fields = splitCsvLine(lines[i]);
    const row = {};
    headers.forEach((h, idx) => {
      row[h] = fields[idx] !== undefined ? fields[idx].trim() : '';
    });
    rows.push(row);
  }
  return { headers, rows };
}

/**
 * Streams a CSV file of any size, invoking `onRow(row)` once per data row with a
 * plain object keyed by header. Handles quoted fields containing commas and
 * newlines. `onRow` may be async; the read stream applies backpressure.
 * Returns { rowCount }.
 */
async function streamCsv(filePath, onRow) {
  const stream = fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: 1 << 20 });

  let headers = null;
  let rowCount = 0;
  let fields = [];
  let buf = '';
  let inQuote = false;
  let quoteJustClosed = false; // distinguishes "" escape from field-closing quote
  let sawAnyChar = false;

  const emitRecord = async () => {
    fields.push(buf);
    buf = '';
    const record = fields;
    fields = [];
    if (!headers) {
      headers = record.map((h) => h.trim());
      return;
    }
    const row = {};
    for (let i = 0; i < headers.length; i++) {
      row[headers[i]] = record[i] !== undefined ? record[i].trim() : '';
    }
    rowCount++;
    await onRow(row);
  };

  for await (const chunk of stream) {
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];

      if (!sawAnyChar) {
        sawAnyChar = true;
        if (ch.charCodeAt(0) === 0xfeff) continue; // strip BOM
      }

      if (inQuote) {
        if (ch === '"') {
          inQuote = false;
          quoteJustClosed = true;
        } else {
          buf += ch;
        }
        continue;
      }

      if (quoteJustClosed) {
        quoteJustClosed = false;
        if (ch === '"') {
          // escaped quote inside a quoted field
          buf += '"';
          inQuote = true;
          continue;
        }
      }

      if (ch === '"') {
        inQuote = true;
      } else if (ch === ',') {
        fields.push(buf);
        buf = '';
      } else if (ch === '\n') {
        await emitRecord();
      } else if (ch !== '\r') {
        buf += ch;
      }
    }
  }

  // trailing record with no final newline
  if (buf.length > 0 || fields.length > 0) await emitRecord();

  return { rowCount };
}

module.exports = { readCsv, splitCsvLine, streamCsv };
