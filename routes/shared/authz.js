/**
 * @file Проверка авторизации.
 * @module routes/shared/authz
 */
'use strict';
const db = require('../../database');

const SESSION_COOKIE = 'workstud.sid';

const isAdmin = (req) => !!req.session?.adminId;
const isTeacher = (req) => !!req.session?.teacherId;
const isStudent = (req) => !!req.session?.studentId;

const currentRole = (req) =>
  isAdmin(req) ? 'admin'
    : isTeacher(req) ? 'teacher'
    : isStudent(req) ? 'student'
    : 'guest';

function dropSession(req, res, to) {
  return req.session.destroy((err) => {
    if (err) console.error('[authz] session.destroy:', err.message);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return res.redirect(to);
  });
}

function checkAdmin(req, res, next) {
  if (isAdmin(req)) return next();
  return res.redirect('/admin/login');
}

function checkTeacher(req, res, next) {
  if (isAdmin(req)) return res.redirect('/admin');
  if (isStudent(req)) return res.redirect('/my-teachers');
  if (!isTeacher(req)) return res.redirect('/login');
  const t = req.currentTeacher;
  if (t && Number(t.must_change_password) === 1) {
    const allowed = ['/change-password-required', '/logout'];
    if (!allowed.includes(req.path)) return res.redirect('/change-password-required');
  }
  next();
}

function checkStudent(req, res, next) {
  if (isAdmin(req)) return res.redirect('/admin');
  if (isTeacher(req)) return res.redirect('/my-groups');
  if (!isStudent(req)) return res.redirect('/login');
  const s = req.currentStudent;
  if (!s) return dropSession(req, res, '/login');
  if (s.deleted_at || s.account_status !== 'active' || s.application_status === 'rejected') {
    return dropSession(req, res, '/login');
  }
  if (s.group_deleted_at) return dropSession(req, res, '/login');
  if (!s.approved_at) {
    const allowed = ['/pending-approval', '/logout', '/support',
      '/support/messages.json', '/support/upload-image'];
    if (!allowed.includes(req.path)) return res.redirect('/pending-approval');
    return next();
  }
  if (Number(s.must_change_password) === 1) {
    const allowed = ['/change-password-required', '/logout'];
    if (!allowed.includes(req.path)) return res.redirect('/change-password-required');
  }
  return next();
}

function checkStudentOrSkip(req, res, next) {
  if (isAdmin(req) || isTeacher(req)) return next('route');
  return checkStudent(req, res, next);
}

function canAccessProtectedContent(req) {
  if (isAdmin(req)) return true;
  if (isTeacher(req)) {
    const t = req.currentTeacher;
    if (!t) return false;
    if (t.deleted_at || t.status !== 'active') return false;
    if (Number(t.must_change_password) === 1) return false;
    return true;
  }
  if (!isStudent(req) || !req.currentStudent) return false;
  const s = req.currentStudent;
  if (s.deleted_at) return false;
  if (s.account_status !== 'active' || s.application_status === 'rejected') return false;
  if (s.group_deleted_at) return false;
  return !!s.approved_at && Number(s.must_change_password) !== 1;
}

const isOwnerStudent = (req, sub) =>
  isStudent(req) && Number(req.session.studentId) === Number(sub.student_id);

const isAddresseeTeacher = (req, sub) =>
  isTeacher(req) && Number(req.session.teacherId) === Number(sub.teacher_id);

const isTeacherOfGroup = async (req, groupId) =>
  isTeacher(req) && !!(await db.query(
    'SELECT 1 FROM teacher_groups WHERE teacher_id=$1 AND group_id=$2',
    [req.session.teacherId, groupId]
  )).rows[0];

const isStudentOfGroup = async (req, groupId) => {
  if (!isStudent(req)) return false;
  // Одним запросом: и принадлежность, и «группа не в корзине».
  return !!(await db.query(
    `SELECT 1 FROM students s JOIN groups g ON g.id=s.group_id
     WHERE s.user_id=$1 AND s.group_id=$2 AND g.deleted_at IS NULL`,
    [req.session.studentId, groupId]
  )).rows[0];
};

const isStudentOfSubject = async (req, subjectId) => {
  if (!isStudent(req)) return false;
  const s = req.currentStudent;
  if (!s) return false;
  if (s.deleted_at || s.account_status !== 'active' || s.application_status === 'rejected') return false;
  if (s.group_deleted_at) return false;
  const subject = (await db.query(
    `SELECT s.id FROM subjects s WHERE s.id=$1 AND s.deleted_at IS NULL`,
    [subjectId]
  )).rows[0];
  if (!subject) return false;
  const access = (await db.query(
    `SELECT
       EXISTS (SELECT 1 FROM teacher_groups tg WHERE tg.subject_id=$1 AND tg.group_id=$2)
       OR EXISTS (SELECT 1 FROM submissions sub
                  JOIN assignments a ON a.id = sub.assignment_id
                  WHERE a.subject_id=$1 AND sub.student_id=$3 AND sub.deleted_at IS NULL) AS allowed`,
    [subjectId, s.group_id, s.student_id]
  )).rows[0];
  return !!access?.allowed;
};

module.exports = {
  isAdmin, isTeacher, isStudent, currentRole,
  checkAdmin, checkTeacher, checkStudent, checkStudentOrSkip,
  canAccessProtectedContent,
  isOwnerStudent, isAddresseeTeacher,
  isTeacherOfGroup, isStudentOfGroup, isStudentOfSubject,
};