'use strict';

/**
 * Buffers rows and flushes them as multi-row parameterized INSERT statements.
 * `mapRow(row)` must return an array of values matching `columns` order, or
 * null/undefined to skip the row.
 */
class BatchInserter {
  constructor(pool, table, columns, { batchSize = 1000, ignore = true } = {}) {
    this.pool = pool;
    this.table = table;
    this.columns = columns;
    this.batchSize = batchSize;
    this.buffer = [];
    this.total = 0;
    this.ignore = ignore;
    const placeholders = `(${columns.map(() => '?').join(',')})`;
    this.sqlPrefix = `INSERT ${ignore ? 'IGNORE ' : ''}INTO \`${table}\` (${columns
      .map((c) => `\`${c}\``)
      .join(',')}) VALUES `;
    this._placeholderOne = placeholders;
  }

  async add(values) {
    if (!values) return;
    this.buffer.push(values);
    if (this.buffer.length >= this.batchSize) await this.flush();
  }

  async flush() {
    if (this.buffer.length === 0) return;
    const rows = this.buffer;
    this.buffer = [];
    const sql = this.sqlPrefix + rows.map(() => this._placeholderOne).join(',');
    const params = [];
    for (const r of rows) params.push(...r);
    await this.pool.query(sql, params);
    this.total += rows.length;
  }
}

module.exports = { BatchInserter };
