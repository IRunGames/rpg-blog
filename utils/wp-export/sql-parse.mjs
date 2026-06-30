// Minimal, dependency-free parser for a mysqldump of a single table.
//
// It does NOT try to be a general SQL parser. It finds each
//   INSERT INTO `tbl` (`col`, ...) VALUES (..),(..);
// statement, reads the column list, then walks the VALUES blob
// character-by-character respecting MySQL string-literal escaping so that
// commas, parens, quotes and escaped newlines inside content don't break it.

import { readFileSync } from 'node:fs';

// Unescape a MySQL single-quoted string body (without the surrounding quotes).
function unescape(body) {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== '\\') {
      out += c;
      continue;
    }
    const n = body[++i];
    switch (n) {
      case 'n': out += '\n'; break;
      case 'r': out += '\r'; break;
      case 't': out += '\t'; break;
      case '0': out += '\0'; break;
      case 'b': out += '\b'; break;
      case 'Z': out += '\x1a'; break;
      case '\\': out += '\\'; break;
      case "'": out += "'"; break;
      case '"': out += '"'; break;
      case undefined: break; // trailing backslash, shouldn't happen
      default: out += n; // unknown escape -> keep the char
    }
  }
  return out;
}

// Walk a VALUES blob starting just after "VALUES". Returns array of tuples,
// each tuple an array of field values (string | null), and the index where
// parsing stopped (at the terminating ';').
function parseTuples(text, start) {
  const tuples = [];
  let i = start;
  const len = text.length;

  while (i < len) {
    // skip whitespace and commas between tuples
    while (i < len && /[\s,]/.test(text[i])) i++;
    if (text[i] === ';') { i++; break; }
    if (text[i] !== '(') break;
    i++; // consume '('

    const fields = [];
    while (i < len) {
      // skip leading whitespace before a field
      while (i < len && /\s/.test(text[i])) i++;

      if (text[i] === "'") {
        // quoted string
        i++; // opening quote
        let buf = '';
        while (i < len) {
          const c = text[i];
          if (c === '\\') { buf += c + text[i + 1]; i += 2; continue; }
          if (c === "'") { i++; break; } // closing quote
          buf += c;
          i++;
        }
        fields.push(unescape(buf));
      } else {
        // unquoted token: number, NULL, etc. read until , or )
        let buf = '';
        while (i < len && text[i] !== ',' && text[i] !== ')') {
          buf += text[i];
          i++;
        }
        buf = buf.trim();
        fields.push(buf === 'NULL' ? null : buf);
      }

      // after a field: skip ws, expect ',' or ')'
      while (i < len && /\s/.test(text[i])) i++;
      if (text[i] === ',') { i++; continue; }
      if (text[i] === ')') { i++; break; }
    }
    tuples.push(fields);
  }
  return { tuples, end: i };
}

// Parse the dump file and yield row objects (keyed by column name) for the
// given table. Multiple INSERT statements (and multi-row VALUES) are handled.
export function parseDump(filePath, tableName) {
  const text = readFileSync(filePath, 'utf8');
  const rows = [];

  // Match each INSERT for this table and capture its column list.
  const insertRe = new RegExp(
    'INSERT INTO `' + tableName + '` \\(([^)]*)\\)\\s*VALUES',
    'g'
  );

  let m;
  while ((m = insertRe.exec(text)) !== null) {
    const cols = m[1]
      .split(',')
      .map((c) => c.trim().replace(/^`|`$/g, ''));
    const valuesStart = m.index + m[0].length;
    const { tuples, end } = parseTuples(text, valuesStart);
    for (const t of tuples) {
      const row = {};
      cols.forEach((col, idx) => { row[col] = t[idx] ?? null; });
      rows.push(row);
    }
    // continue scanning after this statement
    insertRe.lastIndex = end;
  }

  return rows;
}
