/**
 * @file Проверка доступа к файлам.
 * @module routes/files/access
 */
'use strict';
const db = require('../../database');
const { nowSql } = require('../../utils/data/dates');

/**
 * Снимок истории: файл виден студенту, если тема/задание были созданы
 * до закрытия группы и (available_from IS NULL или наступил до закрытия).
 */
async function resolvePairMode(subjectId, groupId) {
  const active = !!(await db.query(
    'SELECT 1 FROM teacher_groups WHERE subject_id=$1 AND group_id=$2',
    [subjectId, groupId]
  )).rows[0];
  if (active) return { mode: 'active' };
  return { mode: 'none' };
}

function topicVisibleForStudent({ created_at, available_from }, pairMode) {
  if (pairMode.mode === 'active') {
    if (available_from && available_from > nowSql()) return false;
    return true;
  }
  if (pairMode.mode === 'history') {
    const f = pairMode.finished_at;
    if (created_at && created_at > f) return false;
    if (available_from && available_from > f) return false;
    return true;
  }
  return false;
}

module.exports = { resolvePairMode, topicVisibleForStudent };