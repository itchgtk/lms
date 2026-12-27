/**
 * @file Видеовстречи Телемост — маршруты преподавателя.
 * @module routes/teacher/meetings
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const settings = require('../../config/settings');
const { checkTeacher } = require('../shared/authz');
const { handler, renderWith, forbid, audit } = require('../shared/handlers');
const telemost = require('../../services/telemost');
const { utcToLocalParts } = require('../../utils/data/timezone');

const MEETING_MODES = Object.freeze(['group', 'all', 'broadcast']);
const WAITING_ROOM_LEVELS = Object.freeze(['PUBLIC', 'ORGANIZATION', 'ADMINS']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_TITLE_PLACEHOLDER = 'Например: Лекция по математике';

function normalizeMode(raw) {
  const v = String(raw || '');
  return MEETING_MODES.includes(v) ? v : 'all';
}

async function loadTeacherGroups(tid) {
  return (await db.query(
    `SELECT DISTINCT g.id, g.name FROM teacher_groups tg
     JOIN groups g ON g.id = tg.group_id
     WHERE tg.teacher_id = $1 AND g.deleted_at IS NULL ORDER BY g.name`,
    [tid]
  )).rows;
}

async function formLocals(req, overrides = {}) {
  const tid = req.session.teacherId;
  const [groups, subjects, authorized] = await Promise.all([
    loadTeacherGroups(tid),
    (async () => {
      const res = await db.query(
        `SELECT s.id, s.title FROM subjects s
         JOIN teacher_groups tg ON tg.subject_id = s.id
         WHERE tg.teacher_id = $1 AND s.deleted_at IS NULL
         GROUP BY s.id, s.title ORDER BY s.title`,
        [tid]
      );
      return res.rows;
    })(),
    telemost.hasTeacherToken(tid),
  ]);
  const broadcastDefaultTitle = settings.get('telemost.broadcastDefaultTitle') || '';
  return {
    title: 'Создать встречу',
    error: null,
    existingToken: !!settings.get('telemost.enabled') && authorized,
    subjectTitle: '',
    groups,
    subjects,
    selectedMode: 'all',
    waitingRoomLevel: settings.get('telemost.waitingRoomLevel') || 'PUBLIC',
    broadcastDefaultTitle,
    broadcastDefaultTitlePlaceholder: broadcastDefaultTitle || DEFAULT_TITLE_PLACEHOLDER,
    teacherCohosts: req.session.teacherCohosts || [],
    broadcastAllowed: !!settings.get('telemost.broadcastEnabled'),
    ...overrides,
  };
}

router.get(
  '/api/subjects-for-group/:groupId',
  checkTeacher,
  handler(async (req, res) => {
    const tid = req.session.teacherId;
    const gid = Number(req.params.groupId);
    if (!Number.isSafeInteger(gid) || gid < 1) return res.status(400).json([]);
    const subjects = (await db.query(
      `SELECT s.id, s.title FROM subjects s
       JOIN teacher_groups tg ON tg.subject_id = s.id
       WHERE tg.group_id = $1 AND tg.teacher_id = $2 AND s.deleted_at IS NULL
       ORDER BY s.title`,
      [gid, tid]
    )).rows;
    return res.json(subjects);
  })
);

router.get(
  '/',
  checkTeacher,
  handler(async (req, res) => {
    const tid = req.session.teacherId;
    const conferences = (await db.query(
      `SELECT c.*, u.full_name AS teacher_display_name, u.full_name AS name,
              s.title AS subject_title, g.name AS group_name
       FROM conferences c
       LEFT JOIN teacher_groups tg ON tg.id = c.teacher_group_id
       LEFT JOIN users u ON u.id = COALESCE(tg.teacher_id, c.created_by)
       LEFT JOIN subjects s ON s.id = tg.subject_id
       LEFT JOIN groups g ON g.id = tg.group_id
       WHERE (tg.teacher_id = $1 OR c.created_by = $1) AND c.deleted_at IS NULL
       ORDER BY c.created_at DESC, c.id DESC`,
      [tid]
    )).rows;
    const tz = settings.get('college.timezone') || 'Asia/Irkutsk';
    const pad = (n) => String(n).padStart(2, '0');
    for (const c of conferences) {
      const p = utcToLocalParts(c.created_at, tz);
      c.created_at_local = p
        ? `${pad(p.d)}.${pad(p.mo)}.${p.y} ${pad(p.h)}:${pad(p.mi)}`
        : c.created_at;
    }
    return renderWith(res, 'teacher/meetings/list', {
      title: 'Видеовстречи',
      conferences,
    });
  })
);

router.get(
  '/new',
  checkTeacher,
  handler(async (req, res) => {
    const tid = req.session.teacherId;
    const selectedMode = normalizeMode(req.query.mode);
    let subjectTitle = '';
    const groupId = Number(req.query.group);
    // Для режима «предмет» — берём первый предмет учителя.
    if (selectedMode === 'group') {
      const subj = (await db.query(
        `SELECT s.title FROM subjects s
         JOIN teacher_groups tg ON tg.subject_id = s.id
         WHERE tg.teacher_id = $1 AND s.deleted_at IS NULL
         ORDER BY s.title LIMIT 1`,
        [tid]
      )).rows[0];
      if (subj) subjectTitle = subj.title;
    } else if (selectedMode === 'all' && Number.isSafeInteger(groupId) && groupId > 0) {
      const grp = (await db.query(
        `SELECT name FROM groups WHERE id = $1 AND deleted_at IS NULL`,
        [groupId]
      )).rows[0];
      if (grp) subjectTitle = grp.name;
    }
    return renderWith(res, 'teacher/meetings/form',
      await formLocals(req, { selectedMode, subjectTitle }));
  })
);

/**
 * Создание встречи.
 */
router.post(
  '/',
  checkTeacher,
  handler(async (req, res) => {
    const tid = req.session.teacherId;
    const mode = normalizeMode(req.body.mode);
    const isBroadcast = mode === 'broadcast';
    const fail = async (error) => renderWith(res, 'teacher/meetings/form',
      await formLocals(req, { error, selectedMode: mode }));

    if (!settings.get('telemost.enabled')) {
      return fail('Видеовстречи отключены администратором.');
    }
    if (isBroadcast && !settings.get('telemost.broadcastEnabled')) {
      return fail('Трансляции отключены администратором.');
    }

    let title = String(req.body.title || '').trim().slice(0, 200);
    let groupId = Number(req.body.group_id) || null;
    let subjectId = Number(req.body.subject_id) || null;

    const raw = req.body.telemostCohosts;
    const rawCohosts = raw == null || raw === '' ? [] : (Array.isArray(raw) ? raw : [raw]);
    const cohosts = [...new Set(rawCohosts
      .map((e) => String(e).trim().toLowerCase())
      .filter((e) => EMAIL_RE.test(e)))];
    req.session.teacherCohosts = cohosts;

    const wrRaw = String(req.body.waiting_room_level || '');
    const wrLevel = WAITING_ROOM_LEVELS.includes(wrRaw)
      ? wrRaw
      : (settings.get('telemost.waitingRoomLevel') || 'PUBLIC');
    const broadcastDefaultTitle = settings.get('telemost.broadcastDefaultTitle') || '';

    if (mode === 'group') {
      // Для предмета — нужен активный period с subject_id.
      if (!subjectId) return fail('Выберите предмет.');
      const ok = (await db.query(
        `SELECT 1 FROM subjects s
         JOIN teacher_groups tg ON tg.subject_id = s.id
         WHERE s.id = $1 AND s.created_by = $2 AND tg.teacher_id = $2
           AND s.deleted_at IS NULL`,
        [subjectId, tid]
      )).rows[0];
      if (!ok) return fail('Предмет не найден или не привязан к вам.');

      // groupId не обязателен, но если указан — проверяем.
      if (groupId) {
        const grp = (await db.query(
          `SELECT g.id, g.name FROM groups g
           WHERE g.id = $1 AND g.deleted_at IS NULL
             AND EXISTS (SELECT 1 FROM teacher_groups tg WHERE tg.group_id = g.id
                         AND tg.teacher_id = $2)`,
          [groupId, tid]
        )).rows[0];
        if (!grp) return fail('Группа не найдена или не принадлежит вам.');
      }

      if (!title) {
        const subj = (await db.query(
          'SELECT title FROM subjects WHERE id = $1 AND created_by = $2 AND deleted_at IS NULL',
          [subjectId, tid]
        )).rows[0];
        if (subj) title = subj.title;
      }
    } else if (mode === 'all') {
      // Для всех групп — нужен активный period (любая группа, без subject_id).
      const grp = (await db.query(
        `SELECT g.id, g.name FROM groups g
         WHERE g.id = $1 AND g.deleted_at IS NULL
           AND EXISTS (SELECT 1 FROM teacher_groups tg WHERE tg.group_id = g.id
                       AND tg.teacher_id = $2)`,
        [groupId, tid]
      )).rows[0];
      if (!grp) return fail('Выберите группу или убедитесь, что вы назначены на группы.');
      subjectId = null;

      if (!title) title = grp.name;
    } else {
      // Трансляция — без привязки к группе и предмету.
      if (!title && broadcastDefaultTitle) title = broadcastDefaultTitle;
    }

    try {
      let period;
      // Для режима «для предмета» — активный period с subject_id.
      // Для «для всех» — активный period (любая группа).
      // Для «трансляция» — любой period (без привязки).
      if (mode === 'group') {
        const p = (await db.query(
          `SELECT id, subject_id, group_id FROM teacher_groups
           WHERE teacher_id = $1 AND subject_id = $2
           ORDER BY id LIMIT 1`, [tid, subjectId]
        )).rows[0];
        if (!p) return fail('Нет активного периода для выбранного предмета.');
        period = p;
      } else if (mode === 'all') {
        // Для всех — активный period с указанной группой.
        const p = (await db.query(
          `SELECT id, subject_id, group_id FROM teacher_groups
           WHERE teacher_id = $1 AND group_id = $2
           ORDER BY id DESC LIMIT 1`, [tid, groupId]
        )).rows[0];
        if (!p) return fail('Нет активного периода для выбранной группы.');
        period = p;
      } else {
        // Трансляция — без teaching_period (NULL).
        period = null;
      }
      const conference = await telemost.createConference(tid, title, {
        waitingRoomLevel: wrLevel,
        broadcastEnabled: isBroadcast,
        cohosts,
      });
      const r = await db.query(
        `INSERT INTO conferences
           (teacher_group_id, created_by, title, meeting_id, join_url, status,
            broadcast_enabled, live_stream_watch_url)
          VALUES ($1, $2, $3, $4, $5, 'scheduled', $6, $7)
          RETURNING id`,
         [period?.id, tid, title || 'Без названия', conference.id, conference.join_url,
          isBroadcast, conference.live_stream?.watch_url || null]
      );
      await audit(req, 'conference.create', 'conference', Number(r.rows[0].id), {
        group_id: groupId, subject_id: subjectId, broadcast: isBroadcast,
      });
      return res.redirect('/meetings');
    } catch (e) {
      console.error('[meetings] Ошибка создания встречи:', e.message);
      return renderWith(res, 'teacher/meetings/form', await formLocals(req, {
        error: `Не удалось создать встречу: ${e.message}`,
        selectedMode: mode,
        subjectTitle: title,
        waitingRoomLevel: wrLevel,
        teacherCohosts: cohosts,
      }));
    }
  })
);

router.post(
  '/:id/cancel',
  checkTeacher,
  handler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(404).send('Не найдено');
    const conference = (await db.query(
      `SELECT c.id, c.created_by, c.meeting_id, c.broadcast_enabled FROM conferences c
       WHERE c.id = $1 AND c.deleted_at IS NULL`,
      [id]
    )).rows[0];
    if (!conference) return res.status(404).send('Не найдено');
    // Отменить может только создатель встречи.
    if (Number(conference.created_by) !== Number(req.session.teacherId)) {
      return forbid(res, 'Доступ запрещён.');
    }
    // Для получения teacher_id для Telemost API — из teaching_period или created_by.
    const teacherId = (await db.query(
      `SELECT tg.teacher_id FROM conferences c
       LEFT JOIN teacher_groups tg ON tg.id = c.teacher_group_id
       WHERE c.id = $1`,
      [id]
    )).rows[0];
    const telemostTeacherId = teacherId?.teacher_id || conference.created_by;
    if (conference.meeting_id) {
      try {
        await telemost.deleteConference(telemostTeacherId, conference.meeting_id);
      } catch (e) {
        console.error('[meetings] Ошибка завершения встречи в API:', e.message);
      }
    }
    await db.query(
      `UPDATE conferences
       SET status = 'cancelled', deleted_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [id]
    );
    await audit(req, 'conference.cancel', 'conference', id, {});
    return res.redirect('/meetings');
  })
);

module.exports = router;
