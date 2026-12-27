/**
 * @file Страница работы студента.
 * @module routes/student/works/submission
 */
'use strict';
const express = require('express');
const router = express.Router();
const { getCountersCached } = require('../../../utils/system/counters');
const { invalidateSessionCounters } = require('../../../utils/system/session-counters');
const { checkStudent } = require('../../shared/authz');
const { handler, renderWith } = require('../../shared/handlers');
const { loadStudentRow, loadSubmissionAsStudent } = require('../../../services/loaders');
const { makeSubmissionChatRouter } = require('../../../services/chat-routes');
const chat = require('../../../services/chat-core');
const { markStatusRead, rejectReadonlySubmission } = require('./helpers');
const { flashQuery } = require('../../../utils/helpers');

function submissionLocals(req, messages, q, extra = {}) {
  return {
    title: req.submission.topic,
    me: req.me,
    submission: req.submission,
    attachments: req.submission.attachments,
    messages,
    q,
    justUploaded: false,
    justReplaced: false,
    basePath: `/t/${req.submission.subject_id}/works/${req.submission.id}`,
    ...extra,
  };
}

router.get(
  '/t/:subjectId/works/:id',
  checkStudent, loadStudentRow, loadSubmissionAsStudent, rejectReadonlySubmission,
  handler(async (req, res) => {
    await chat.markRead('submission', req.submission.id, 'student');
    await markStatusRead(req.submission.id, req.session.studentId, req.submission.status);
    invalidateSessionCounters(req.session);
    try {
      const c = await getCountersCached(req.session, req.sessionID);
      res.locals.inboxCount = c.inboxCount;
    } catch (e) {
      console.error('[submission counters]', e.message);
    }
    const q = String(req.query.q || '').trim().slice(0, 200);
    const messages = await chat.listMessages('submission', req.submission.id, { q });
    return renderWith(res, 'student/works/submission', submissionLocals(req, messages, q, {
      justUploaded: req.query.new === '1',
      justReplaced: req.query.replaced === '1',
      query: flashQuery(req),
    }));
  })
);

router.use(
  '/t/:subjectId/works/:id',
  makeSubmissionChatRouter({
    basePath: (req) => `/t/${req.submission.subject_id}/works/${req.submission.id}`,
    loadContext: [
      checkStudent,
      loadStudentRow,
      loadSubmissionAsStudent,
      rejectReadonlySubmission,
    ],
    canView: () => true,
    canWrite: (req) => req.submission.status !== 'accepted',
    getSender: (req) => ({
      type: 'student',
      id: req.session.studentId,
      name: req.session.studentName || 'Студент',
    }),
    getViewLocals: (req) => ({
      view: 'student/works/submission',
      locals: (messages, q) => submissionLocals(req, messages, q),
    }),
  })
);

module.exports = router;