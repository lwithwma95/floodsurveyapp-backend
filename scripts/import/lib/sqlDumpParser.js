'use strict';

const fs = require('fs');
const readline = require('readline');

/**
 * Parses a raw Postgres pg_dump value token into a JS value.
 * Postgres text-format dumps escape a literal quote as '' (no backslash escaping).
 */
function parseValue(raw) {
  if (raw === 'NULL') return null;
  if (raw === 'true') return 1;
  if (raw === 'false') return 0;
  if (raw.length >= 2 && raw[0] === "'" && raw[raw.length - 1] === "'") {
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  return raw;
}

/**
 * Splits the inside of a tuple "(a,'b,c','d''e',NULL)" into raw value tokens,
 * respecting single-quoted strings (with '' escaping) so commas inside strings
 * are not treated as separators.
 */
function splitTuple(inner) {
  const tokens = [];
  let buf = '';
  let inQuote = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inQuote) {
      if (ch === "'") {
        if (inner[i + 1] === "'") {
          buf += "''";
          i++;
        } else {
          inQuote = false;
          buf += ch;
        }
      } else {
        buf += ch;
      }
    } else if (ch === "'") {
      inQuote = true;
      buf += ch;
    } else if (ch === ',') {
      tokens.push(buf.trim());
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (buf.trim().length > 0 || tokens.length > 0) tokens.push(buf.trim());
  return tokens;
}

/**
 * Streams a pg_dump-style file of the form:
 *   INSERT INTO public.table (col1,col2,...) VALUES
 *   \t (v1,v2,...),
 *   \t (v1,v2,...);
 * repeated many times, and calls onRow(rowObject) for every parsed tuple.
 * Handles tuples/statements split across lines by buffering incomplete lines.
 *
 * @param {string} filePath
 * @param {(row: Record<string, any>, columns: string[]) => Promise<void>|void} onRow
 * @returns {Promise<{columns: string[], rowCount: number}>}
 */
async function streamDump(filePath, onRow) {
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: 1024 * 1024 }),
    crlfDelay: Infinity,
  });

  let columns = null;
  let pending = ''; // buffered partial tuple text (may span lines, or contain literal newline inside a quoted string)
  let inQuote = false; // tracks quote state carried across lines within `pending`
  let rowCount = 0;

  const headerRe = /^INSERT INTO public\.\w+\s*\(([^)]*)\)\s*VALUES\s*$/i;

  for await (const line of rl) {
    const trimmed = line.trim();
    if (trimmed === '') continue;

    const headerMatch = trimmed.match(headerRe);
    if (headerMatch) {
      if (!columns) {
        columns = headerMatch[1].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
      }
      pending = '';
      inQuote = false;
      continue;
    }

    pending += (pending ? '\n' : '') + line;

    // Extract complete top-level tuples "(...)" from `pending`, tracking quote state.
    let depth = 0;
    let tupleStart = -1;
    let i = 0;
    let consumedUpTo = 0;
    const foundRows = [];
    while (i < pending.length) {
      const ch = pending[i];
      if (inQuote) {
        if (ch === "'") {
          if (pending[i + 1] === "'") {
            i += 2;
            continue;
          }
          inQuote = false;
        }
        i++;
        continue;
      }
      if (ch === "'") {
        inQuote = true;
        i++;
        continue;
      }
      if (ch === '(') {
        if (depth === 0) tupleStart = i;
        depth++;
        i++;
        continue;
      }
      if (ch === ')') {
        depth--;
        if (depth === 0 && tupleStart !== -1) {
          const inner = pending.slice(tupleStart + 1, i);
          const tokens = splitTuple(inner);
          const row = {};
          for (let c = 0; c < columns.length; c++) {
            row[columns[c]] = parseValue(tokens[c] === undefined ? 'NULL' : tokens[c]);
          }
          foundRows.push(row);
          rowCount++;
          tupleStart = -1;
          consumedUpTo = i + 1;
        }
        i++;
        continue;
      }
      i++;
    }
    // Keep only the unconsumed tail (in case of trailing "," or ";" or a still-open tuple)
    pending = pending.slice(consumedUpTo);
    if (pending === ',' || pending === ';' || pending === '') {
      pending = '';
    }
    for (const row of foundRows) {
      await onRow(row, columns);
    }
  }

  return { columns: columns || [], rowCount };
}

module.exports = { streamDump, parseValue, splitTuple };
