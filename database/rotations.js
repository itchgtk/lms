/**
 * @file Ротация логов (audit, slow-log) и автоотключение расширенного аудита.
 * @module database/rotations
 */
'use strict';
const settings = require('../config/settings');
function monthStart(date, offset = 0) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1));
}
function monthKey(date) {
  return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}
function quoteIdentifier(identifier) {
  return `"${identifier.replaceAll('"', '""')}"`;
}
async function ensureLogPartitions(db, table) {
  for (let offset = 0; offset <= 1; offset++) {
    const from = monthStart(new Date(), offset);
    const to = monthStart(from, 1);
    const partition = `${table}_${monthKey(from)}`;
    await db.query(
      `CREATE TABLE IF NOT EXISTS ${quoteIdentifier(partition)} PARTITION OF ${quoteIdentifier(table)} FOR VALUES FROM ('${from.toISOString()}') TO ('${to.toISOString()}')`
    );
  }
}
async function dropExpiredPartitions(db, table, cutoff) {
  const { rows } = await db.query(
    `SELECT child.relname
     FROM pg_inherits i
     JOIN pg_class parent ON parent.oid = i.inhparent
     JOIN pg_namespace n ON n.oid = parent.relnamespace
     JOIN pg_class child ON child.oid = i.inhrelid
     WHERE parent.relname = $1 AND n.nspname = current_schema()
       AND child.relname ~ ('^' || $1 || '_[0-9]{6}$')`,
    [table]
  );
  const cutoffKey = monthKey(monthStart(cutoff));
  const schema = (await db.query('SELECT current_schema() AS name')).rows[0].name;
  for (const { relname } of rows) {
    const match = new RegExp(`^${table}_(\\d{6})$`).exec(relname);
    if (match && match[1] < cutoffKey) {
      await db.query(`DROP TABLE ${quoteIdentifier(schema)}.${quoteIdentifier(relname)}`);
    }
  }
}
async function rotateAudit(db) {
  const days = Math.max(1, Number(settings.get('audit.retentionDays')) || 1500);
  await ensureLogPartitions(db, 'audit_log');
  await dropExpiredPartitions(db, 'audit_log', new Date(Date.now() - days * 24 * 60 * 60 * 1000));
}
async function rotateSlowLog(db) {
  await ensureLogPartitions(db, 'slow_log');
  await dropExpiredPartitions(db, 'slow_log', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));
}
function initAutoDisableExtendedAudit() {
  setInterval(async () => {
    try {
      if (!settings.get('audit.extended')) return;
      const until = settings.get('audit.extendedUntil');
      if (until == null) return;
      if (Date.now() >= Number(until)) {
        await settings.setMany({ 'audit.extended': false, 'audit.extendedUntil': null });
        console.log('[audit] extended-аудит автоматически выключен (истёк срок)');
      }
    } catch (e) {
      console.error('[audit] auto-disable:', e.message);
    }
  }, 60 * 1000).unref();
}
module.exports = {
  rotateAudit,
  rotateSlowLog,
  initAutoDisableExtendedAudit,
};