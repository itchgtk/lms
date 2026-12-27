/**
 * @file Видеовстречи — маршруты студента.
 * @module routes/student/meetings
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const settings = require('../../config/settings');
const { checkStudent } = require('../shared/authz');
const { handler, renderWith, notFound } = require('../shared/handlers');
const { utcToLocalParts } = require('../../utils/data/timezone');

/**
 * Главная страница встреч — все встречи списком.
 */
router.get(
  '/',
  checkStudent,
  handler(async (req, res) => {
    // Меню прячет пункт при выключенном Телемосте — прямой URL тоже закрываем.
    if (!settings.get('telemost.enabled')) {
      return notFound(res, 'Видеовстречи недоступны.');
    }
    // Группа и её имя — одним запросом (имя нужно и для пустого списка).
    const student = (await db.query(
      `SELECT s.group_id, g.name AS group_name
       FROM students s LEFT JOIN groups g ON g.id = s.group_id
       WHERE s.user_id = $1`,
      [req.session.studentId]
    )).rows[0];
    const groupId = student ? student.group_id : null;
    const conferences = (await db.query(
      `SELECT c.*, u.full_name AS teacher_display_name, u.full_name AS name,
              s.title AS subject_title, g.name AS group_name, tg.group_id
       FROM conferences c
       LEFT JOIN teacher_groups tg ON tg.id = c.teacher_group_id
       LEFT JOIN users u ON u.id = COALESCE(tg.teacher_id, c.created_by)
       LEFT JOIN subjects s ON s.id = tg.subject_id
       LEFT JOIN groups g ON g.id = tg.group_id
       WHERE c.deleted_at IS NULL AND c.status <> 'cancelled'
         AND (c.broadcast_enabled = true OR tg.group_id = $1)
       ORDER BY c.created_at DESC, c.id DESC`,
      [groupId]
    )).rows;
    if (conferences.length === 0) {
      return renderWith(res, 'student/meetings/empty', {
        title: 'Видеовстречи',
        studentGroup: student?.group_name || null,
      });
    }
    const tz = settings.get('college.timezone') || 'Asia/Irkutsk';
    const pad = (n) => String(n).padStart(2, '0');
    const conferencesWithUrl = conferences.map((c) => {
      const p = utcToLocalParts(c.created_at, tz);
      return {
        ...c,
        watch_url: c.live_stream_watch_url,
        created_at_local: p
          ? `${pad(p.d)}.${pad(p.mo)}.${p.y} ${pad(p.h)}:${pad(p.mi)}`
          : c.created_at,
      };
    });
    return renderWith(res, 'student/meetings/join', {
      title: 'Видеовстречи',
      conferences: conferencesWithUrl,
    });
  })
);

module.exports = router;