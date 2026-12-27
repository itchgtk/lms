/**
 * @file Пагинация и списки.
 * @module routes/shared/lists
 */
'use strict';

const COLUMN_RE = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/i;
function col(column) {
  if (!COLUMN_RE.test(String(column))) {
    throw new Error(`Недопустимое имя колонки: ${column}`);
  }
  return column;
}

const normalizeStatus = (v) =>
  ['active', 'finished', 'all'].includes(v) ? v : 'active';

const statusWhere = (column, mode) => {
  const c = col(column);
  if (mode === 'finished') return ` AND ${c} = 'finished'`;
  if (mode === 'all') return '';
  return ` AND ${c} = 'active'`;
};

const deletedWhere = (column, mode) => {
  const c = col(column);
  if (mode === 'yes') return ` AND ${c} IS NOT NULL`;
  if (mode === 'all') return '';
  return ` AND ${c} IS NULL`;
};

const normalizeSort = (
  v,
  allowed = ['date_desc', 'date_asc', 'name_asc', 'name_desc', 'status'],
  def
) => allowed.includes(v) ? v : (def || allowed[0]);

const normalizePeriod = (v) =>
  ['all', 'week', 'month', 'today'].includes(v) ? v : 'all';

const periodWhere = (column, period) => {
  const c = col(column);
  if (period === 'today') return ` AND ${c} >= date_trunc('day', NOW())`;
  if (period === 'week') return ` AND ${c} >= NOW() - INTERVAL '7 days'`;
  if (period === 'month') return ` AND ${c} >= NOW() - INTERVAL '30 days'`;
  return '';
};

function paginate(rawPage, total, pageSize = 50) {
  const size = Math.max(1, Math.trunc(Number(pageSize) || 50));
  const count = Math.max(0, Number(total) || 0);
  const pages = Math.max(1, Math.ceil(count / size));
  // Страница — целое: дробное значение давало дробный OFFSET.
  const page = Math.max(1, Math.min(Math.trunc(Number(rawPage) || 1), pages));
  return { page, pages, offset: (page - 1) * size, limit: size };
}

module.exports = {
  normalizeStatus, statusWhere, deletedWhere,
  normalizeSort, normalizePeriod, periodWhere,
  paginate,
};