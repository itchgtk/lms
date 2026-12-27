/**
 * @file Аудит: правила логирования и запись в audit_log.
 * @module utils/system/audit
 */
'use strict';
const db = require('../../database');
const settings = require('../../config/settings');
const { ACTION_LABELS, getActionLabel, getGroupLabel } = require('./audit-labels');

// Критические действия нельзя ни заглушить, ни включить принудительно —
// они пишутся всегда.
const CRITICAL_ACTIONS = new Set([
  'auth.login',
  'auth.login.failed',
  'auth.brute_force',
  'admin.ip_blocked',
  'settings.update',
  'session.delete',
  'session.logout_all',
  'system.update',
  'system.restart',
  'system.backup.create',
  'system.backup.delete',
  'audit.cleanup',
  'teacher.reset_password',
  'student.reset_password',
  'teacher.hard_delete',
  'student.hard_delete',
  'group.hard_delete',
  'subject.hard_delete',
]);

// Пишутся только при включённом расширенном аудите.
const EXTENDED_ACTIONS = new Set([
  'topic.create', 'topic.update', 'topic.import',
  'assignment.create', 'assignment.update',
  'subject.update', 'subject_groups.update',
  'announcement.create', 'announcement.update',
  'announcement.pin', 'announcement.unpin',
  'teacher.files.upload', 'teacher.file.move',
  'teacher.folder.create', 'teacher.folder.rename', 'teacher.folder.delete',
  'subject.documents.upload', 'subject.document.move',
  'subject.folder.create', 'subject.folder.rename', 'subject.folder.delete',
  'export.teachers', 'export.students', 'export.groups',
  'conference.create', 'conference.cancel',
]);

const KNOWN_ACTIONS = Object.freeze(Object.keys(ACTION_LABELS).sort());

function listOf(key) {
  const v = settings.get(key);
  return Array.isArray(v) ? v : [];
}

function isExtendedAuditActive() {
  if (!settings.get('audit.extended')) return false;
  const until = settings.get('audit.extendedUntil');
  return until == null || Date.now() < Number(until);
}

function isExtendedAllActive() {
  return isExtendedAuditActive() && !!settings.get('audit.extendedAll');
}

/** Нужно ли писать это действие в журнал. */
function shouldLog(action) {
  if (CRITICAL_ACTIONS.has(action)) return true;
  if (listOf('audit.forceLogActions').includes(action)) return true;
  if (listOf('audit.mutedActions').includes(action)) return false;
  if (EXTENDED_ACTIONS.has(action)) return isExtendedAuditActive();
  return true;
}

function actorOf(req) {
  const s = req?.session || {};
  if (s.adminId) return { type: 'admin', id: s.adminId, name: s.adminName || null };
  if (s.teacherId) return { type: 'teacher', id: s.teacherId, name: s.teacherName || null };
  if (s.studentId) return { type: 'student', id: s.studentId, name: s.studentName || null };
  return { type: 'anonymous', id: null, name: null };
}

/**
 * Запись в журнал. Ошибка аудита не должна ронять пользовательскую операцию —
 * она логируется в консоль, наружу не пробрасывается.
 * @returns {Promise<number|null>} id записи либо null
 */
async function audit(req, action, targetType = null, targetId = null, details = null) {
  try {
    if (!shouldLog(action)) return null;
    const actor = actorOf(req);
    const ip = req?.clientIp || req?.ip || null;
    const ua = String(req?.get?.('user-agent') || '').slice(0, 500) || null;
    const r = await db.query(
      `INSERT INTO audit_log
         (actor_type,actor_id,actor_name_snapshot,action,target_type,target_id,details,ip,user_agent)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING id`,
      [actor.type, actor.id, actor.name, action, targetType, targetId,
        details == null ? null : JSON.stringify(details), ip, ua]
    );
    return Number(r.rows[0].id);
  } catch (e) {
    console.error('[audit]', action, e.message);
    return null;
  }
}

/** Группировка действий для интерфейса настроек. */
function buildActionGroups(actions) {
  const map = new Map();
  for (const code of actions) {
    const prefix = String(code).split('.')[0];
    if (!map.has(prefix)) {
      map.set(prefix, { prefix, label: getGroupLabel(prefix), actions: [] });
    }
    map.get(prefix).actions.push({ code, label: getActionLabel(code) });
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
}

module.exports = {
  audit,
  shouldLog,
  isExtendedAuditActive,
  isExtendedAllActive,
  buildActionGroups,
  getActionLabel,
  CRITICAL_ACTIONS,
  EXTENDED_ACTIONS,
  KNOWN_ACTIONS,
};