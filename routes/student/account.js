/**
 * @file Подтверждение регистрации студента.
 * @module routes/student/account
 */
'use strict';
// Раньше здесь жил весь профиль (и /my-profile, и /change-password-required).
// Теперь они в routes/shared/profile.js — единая точка для teacher и student.
// В этом файле остался только /pending-approval — спецстраница студента,
// ожидающего подтверждения регистрации.
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkStudent } = require('../shared/authz');
const { handler, renderWith } = require('../shared/handlers');

router.get('/pending-approval', checkStudent, handler(async (req, res) => {
  const row = (await db.query(
    `SELECT u.id, u.full_name AS name, s.application_status AS status, u.deleted_at, s.approved_at,
            s.rejection_reason, s.group_id, g.name AS group_name
     FROM users u
     JOIN students s ON s.user_id = u.id
     LEFT JOIN groups g ON g.id = s.group_id
     WHERE u.id = $1 AND u.role = 'student'`,
    [req.session.studentId]
  )).rows[0];
  if (!row) return res.redirect('/login');
  if (row.approved_at) return res.redirect('/');
  if (row.status === 'rejected' || row.rejection_reason) {
    return res.status(403).render('common/error', {
      title: 'Учётная запись отклонена',
      message: 'Ваша учётная запись отклонена. Причина: ' + (row.rejection_reason || 'не указана'),
    });
  }
  // Секреты в шаблон не отдаём.
  const { password_hash, activation_code, ...me } = row;
  return renderWith(res, 'student/messages/pending-approval', {
    title: 'Ожидание подтверждения',
    me,
  });
}));

module.exports = router;