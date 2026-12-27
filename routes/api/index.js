/**
 * @file API: SSE-стрим счётчиков и управление группами преподавателя.
 * @module routes/api/index
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkTeacher } = require('../shared/authz');
const { parseId } = require('../../utils/helpers');
const { setSseStreams } = require('../../utils/system/counters');
const { cacheAndPushCounters } = require('../../utils/system/session-counters');

// ─── SSE-стримы для push-обновления счётчиков ───
const sseStreams = new Map(); // sessionID → response
setSseStreams(sseStreams);

// Русская плюрализация (как plural в middleware/view-helpers).
function plural(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

/**
 * Отправляет счётчики из сессии через SSE.
 * Если в сессии нет — вычисляем заново (первая загрузка после инвалидации).
 * @param {import('express').Response} res
 * @param {import('express-session').Session & Record<string, any>} session
 */
async function sendCounters(res, session) {
  if (res.writableEnded) return;
  // Сначала пробуем из сессии (без SQL); иначе вычисляем.
  const counters = session._counters || await cacheAndPushCounters(session);
  // Ошибки вычисления не глотаем — пусть уходят в обработчик Express.
  // Запись в уже закрытый поток — штатная ситуация SSE, её игнорируем.
  try {
    res.write(`data: ${JSON.stringify({ ok: true, ...counters })}\n\n`);
  } catch { /* поток закрыт */ }
}

router.get('/api/counters/stream', async (req, res) => {
  const s = req.session;
  if (!s?.studentId && !s?.teacherId && !s?.adminId) {
    return res.status(401).end();
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const sid = req.sessionID;
  // Один стрим на сессию: предыдущую вкладку закрываем, иначе она висела бы до таймаута.
  const prev = sseStreams.get(sid);
  if (prev && prev !== res) { try { prev.end(); } catch { /* ignore */ } }

  // Начальные данные — из сессии (без SQL).
  await sendCounters(res, s);
  sseStreams.set(sid, res);

  // Heartbeat: комментарий SSE каждые 25с, чтобы прокси не рвал idle-соединение.
  const heartbeat = setInterval(() => {
    if (res.writableEnded) return;
    try { res.write(': ping\n\n'); } catch { /* ignore */ }
  }, 25 * 1000);
  heartbeat.unref();

  // Таймаут: если стрим висит > 5 мин — закрываем (защита от утечки).
  const cleanupTimer = setTimeout(() => {
    try { res.end(); } catch { /* ignore */ }
  }, 5 * 60 * 1000);
  cleanupTimer.unref();

  // При любом завершении — чистим стрим и таймеры.
  // Удаляем только если в Map ещё этот же res (не затёрт новой вкладкой).
  const removeStream = () => {
    clearTimeout(cleanupTimer);
    clearInterval(heartbeat);
    if (sseStreams.get(sid) === res) sseStreams.delete(sid);
  };
  res.on('close', removeStream);
  res.on('error', removeStream);
  res.on('finish', removeStream);
});

router.get('/api/counters', async (req, res) => {
  const s = req.session;
  if (!s?.studentId && !s?.teacherId && !s?.adminId) {
    return res.status(401).json({
      ok: false, error: 'unauthorized', message: 'Требуется вход в систему.',
    });
  }
  // Сначала пробуем из сессии (без SQL), иначе вычисляем.
  const counters = s._counters || await cacheAndPushCounters(s);
  res.set('Cache-Control', 'no-store');
  return res.json({ ok: true, ...counters });
});

router.post('/api/my-groups/:id', checkTeacher, async (req, res) => {
  const gid = parseId(req.params.id);
  if (!gid) {
    return res.status(400).json({
      ok: false, error: 'bad_id', message: 'Некорректный id группы.',
    });
  }
  const g = (await db.query('SELECT id FROM groups WHERE id = $1 AND deleted_at IS NULL', [gid])).rows[0];
  if (!g) {
    return res.status(404).json({
      ok: false, error: 'not_found', message: 'Группа не найдена.',
    });
  }
  await db.query(
    `INSERT INTO teacher_groups(subject_id,group_id,teacher_id)
     SELECT s.id,$2,$1 FROM subjects s
     WHERE s.created_by=$1 AND s.deleted_at IS NULL
     ON CONFLICT (subject_id, group_id, teacher_id) DO NOTHING`,
    [req.session.teacherId, gid]
  );
  return res.json({ ok: true });
});

router.delete('/api/my-groups/:id', checkTeacher, async (req, res) => {
  const gid = parseId(req.params.id);
  if (!gid) {
    return res.status(400).json({
      ok: false, error: 'bad_id', message: 'Некорректный id группы.',
    });
  }
  const force = req.query.force === '1';
  const worksCount = Number((await db.query(
    `SELECT COUNT(*) AS c FROM submissions s
     JOIN assignments a ON a.id = s.assignment_id
     JOIN subjects sj ON sj.id = a.subject_id
     WHERE sj.created_by=$1 AND sj.id = (
       SELECT subject_id FROM teacher_groups WHERE group_id=$2 AND teacher_id=$1 LIMIT 1
     ) AND s.deleted_at IS NULL`,
    [req.session.teacherId, gid]
  )).rows[0].c);
  if (worksCount > 0 && !force) {
    return res.status(409).json({
      ok: false, error: 'has_works', works: worksCount,
      message:
        `У вас ${worksCount} ${plural(worksCount, 'работа', 'работы', 'работ')} в этой группе. `
        + 'При отвязке они пропадут из «Моих групп» (сами работы и файлы сохранятся). Продолжить?',
    });
  }
  await db.query(
    `DELETE FROM teacher_groups
     WHERE group_id=$1 AND teacher_id=$2`,
    [gid, req.session.teacherId]
  );
  return res.json({ ok: true });
});

module.exports = router;