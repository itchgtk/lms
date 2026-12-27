/**
 * @file Главная админки.
 * @module routes/admin/home
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkAdmin } = require('../shared/authz');
const { handler, renderWith } = require('../shared/handlers');

router.get(
  '/admin',
  checkAdmin,
  handler(async (req, res) => {
    const stats = (await db.query(`
      SELECT
        (SELECT COUNT(*) FROM users WHERE role = 'teacher' AND status = 'active' AND deleted_at IS NULL) AS teachers,
        (SELECT COUNT(*) FROM users u JOIN students st ON st.user_id = u.id
                 WHERE u.role = 'student' AND u.status = 'active' AND st.application_status = 'approved' AND u.deleted_at IS NULL) AS students,
        (SELECT COUNT(*) FROM groups WHERE status = 'active' AND deleted_at IS NULL) AS groups,
        (SELECT COUNT(*) FROM groups WHERE status = 'finished' AND deleted_at IS NULL) AS finished_groups,
        (SELECT COUNT(*) FROM users u JOIN students st ON st.user_id = u.id
         WHERE st.application_status IN ('pre_registered', 'pending') AND u.deleted_at IS NULL) AS pending_approvals,
        (SELECT COUNT(*) FROM subjects WHERE status = 'active' AND deleted_at IS NULL) AS subjects,
        (SELECT COUNT(*) FROM submissions WHERE status = 'pending' AND deleted_at IS NULL) AS pending_works,
        (SELECT COUNT(*) FROM messages m
          JOIN conversations c ON c.id = m.conversation_id
          JOIN users author ON author.id = m.author_id
          WHERE c.kind = 'support' AND author.role <> 'admin' AND m.deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM conversation_reads cr
              WHERE cr.conversation_id = c.id AND cr.user_id = $1 AND cr.last_read_at >= m.created_at)) AS "supportUnread"
    `, [req.session.adminId])).rows[0];
    return renderWith(res, 'admin/home', {
      title: 'Админка',
      stats,
      adminName: req.session.adminName,
    });
  })
);

module.exports = router;