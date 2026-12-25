import { check, str } from './base.mjs';

// UTF-8 CSV, including quoted commas, CRLF, embedded newlines and "".
export function rowsOf(input, allowed, max = 2000) {
  const source = str(input, 1_300_000).replace(/^\uFEFF/, '');
  let rows;
  if (source[0] === '[') {
    try {
      rows = JSON.parse(source);
    } catch {
      check(false, 400, '请检查 JSON 数组格式。');
    }
  } else {
    const table = [];
    let quoted = false,
      finished = false,
      field = '',
      row = [];
    for (let i = 0; i <= source.length; i++) {
      const ch = source[i] ?? '\n';
      if (quoted) {
        if (ch !== '"') field += ch;
        else if (source[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          finished = true;
        }
      } else if (ch === ',' || ch === '\n' || ch === '\r') {
        row.push(field.trim());
        field = '';
        finished = false;
        check(row.length <= allowed.length, 400, '列数过多，请核对引号和逗号。');
        if (ch !== ',') {
          if (row.some(Boolean)) table.push(row);
          row = [];
          if (ch === '\r' && source[i + 1] === '\n') i++;
          check(table.length <= max + 1, 400, '单次最多导入 ' + max + ' 行。');
        }
      } else if (ch === '"' && field === '' && !finished) quoted = true;
      else {
        check(!finished && ch !== '"', 400, 'CSV 中的引号格式有误。');
        field += ch;
      }
    }
    check(!quoted, 400, 'CSV 引号未闭合。');
    const header = table.shift() || [];
    check(
      header.length && new Set(header).size === header.length && header.every((h) => allowed.includes(h)),
      400,
      '请使用模板中的列名，列名不可重复。'
    );
    rows = table.map((r, i) => {
      check(r.length === header.length, 400, '第 ' + (i + 2) + ' 行列数与表头不符。');
      return Object.fromEntries(header.map((k, j) => [k, r[j]]));
    });
  }
  check(Array.isArray(rows) && rows.length && rows.length <= max, 400, '需要 1 至 ' + max + ' 行数据。');
  for (const r of rows)
    check(
      r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).every((k) => allowed.includes(k)),
      400,
      '数据包含未知列。'
    );
  return rows;
}

export function encodeCSV(rows) {
  const cell = (value) => {
    const s = String(value ?? '').replace(/\0/g, '');
    // Quoting alone does not prevent formula evaluation by spreadsheet apps.
    const safe = /^[\s\uFEFF]*[=+\-@＝＋－＠]/u.test(s) ? "'" + s : s;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return '\uFEFF' + rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
