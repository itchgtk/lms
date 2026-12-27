/**
 * @file Просмотр задания.
 * @module routes/student/works/assignment-view
 */
'use strict';
const express = require('express');
const router = express.Router();
const { checkStudent } = require('../../shared/authz');
const { handler, renderWith } = require('../../shared/handlers');
const { loadStudentRow } = require('../../../services/loaders');
const loadFormLocals = require('./load-form-locals');

router.get(
  '/t/:subjectId/assignments/:assignmentId',
  checkStudent, loadStudentRow,
  handler(async (req, res) => {
    const subjectId = Number(req.params.subjectId);
    const assignmentId = Number(req.params.assignmentId);
    if (!Number.isSafeInteger(subjectId) || subjectId < 1
      || !Number.isSafeInteger(assignmentId) || assignmentId < 1) {
      return res.status(404).render('common/error', {
        title: 'Не найдено', message: 'Задание не найдено.',
      });
    }
    const locals = await loadFormLocals(req.me, subjectId, assignmentId);
    if (!locals) {
      return res.status(404).render('common/error', {
        title: 'Не найдено', message: 'Задание не найдено.',
      });
    }
    if (locals.submitBlocked) {
      return res.redirect(`/t/${subjectId}/assignments/${assignmentId}/archive`);
    }
    return renderWith(res, 'student/content/assignment-submit', {
      ...locals,
      justUploaded: req.query.uploaded === '1',
    });
  })
);

module.exports = router;