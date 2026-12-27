/**
 * @file Обработчики доступа к файлам.
 * @module routes/files/file-access
 */
'use strict';
const path = require('node:path');
const db = require('../../database');
const config = require('../../config');
const { safeJoin, parseId } = require('../../utils/helpers');
const { sendFile } = require('../shared/http');
const {
  isAdmin, isTeacher, isStudent,
  isOwnerStudent, isAddresseeTeacher,
  isStudentOfGroup, isStudentOfSubject, isTeacherOfGroup,
} = require('../shared/authz');
const { SUPPORT_FILES_DIR } = require('../../utils/storage/paths');
const attachments = require('../../utils/file/attachments');
const { resolvePairMode, topicVisibleForStudent } = require('./access');

const SUPPORT_IMAGE_FILENAME_RE = /^sup-[a-f0-9-]+\.(png|jpg|jpeg)$/i;

/* ─── /file/submission/:id ─── */
async function handleSubmission(req, res, next) {
  const id = parseId(req.params.id);
  if (!id) return res.status(404).send('Файл не найден.');
  const work = (await db.query(
    `SELECT s.*,s.student_id,tp.teacher_id,a.subject_id,
            sub.status AS subject_status,sub.deleted_at AS subject_deleted_at,
            u.status AS teacher_status,u.deleted_at AS teacher_deleted_at
     FROM submissions s
     JOIN users u ON u.id=s.student_id
     JOIN students st ON st.user_id = u.id
     JOIN groups g ON g.id = s.group_id
     JOIN users u2 ON u2.id=s.teacher_id
     LEFT JOIN assignments a ON a.id=s.assignment_id
     LEFT JOIN subjects sub ON sub.id=a.subject_id WHERE s.id=$1`,
    [id]
  )).rows[0];
  if (!work) return res.status(404).send('Файл не найден.');
  if (isStudent(req)) {
    if (work.deleted_at) return res.status(404).send('Файл не найден.');
    if (work.subject_deleted_at) return res.status(404).send('Файл не найден.');
    if (work.teacher_deleted_at) return res.status(404).send('Файл не найден.');
    const student = req.currentStudent;
    if (student) {
      const pairMode = await resolvePairMode(work.subject_id, student.group_id);
      if (pairMode.mode === 'history' && pairMode.finished_at
        && work.uploaded_at && work.uploaded_at > pairMode.finished_at) {
        return res.status(404).send('Файл не найден.');
      }
      // pairMode.mode === 'none' — legacy: доступ решает проверка владельца ниже.
    }
  }
  const allowed = isAdmin(req)
    || isOwnerStudent(req, work)
    || isAddresseeTeacher(req, work);
  if (!allowed) return res.status(404).send('Файл не найден.');
  const first = (await attachments.listAttachments('submission', id))[0];
  if (!first) return res.status(404).send('Файл не найден.');
  return sendFile(req, res, next,
    safeJoin(config.STORAGE_DIR, first.stored_name), first.filename);
}

/* ─── /file/attachment/:id ─── */
async function handleAttachment(req, res, next) {
  const id = parseId(req.params.id);
  if (!id) return res.status(404).send('Файл не найден.');
  const att = await attachments.getAttachment(id);
  if (!att) return res.status(404).send('Файл не найден.');
  let allowed = false;

  if (att.owner_kind === 'submission') {
    const sub = (await db.query(
      `SELECT s.student_id,tp.teacher_id,s.deleted_at,s.uploaded_at,a.subject_id,
              sub.status AS subject_status,sub.deleted_at AS subject_deleted_at,
              u.status AS teacher_status,u.deleted_at AS teacher_deleted_at
       FROM submissions s
       JOIN users u ON u.id=s.student_id
       JOIN students st ON st.user_id = u.id
       JOIN groups g ON g.id = s.group_id
       JOIN users u2 ON u2.id=s.teacher_id
       LEFT JOIN assignments a ON a.id=s.assignment_id
       LEFT JOIN subjects sub ON sub.id=a.subject_id WHERE s.id=$1`,
      [att.owner_id]
    )).rows[0];
    if (!sub) return res.status(404).send('Файл не найден.');
    if (isStudent(req)) {
      if (sub.deleted_at) return res.status(404).send('Файл не найден.');
      if (sub.subject_deleted_at) return res.status(404).send('Файл не найден.');
      if (sub.teacher_deleted_at) return res.status(404).send('Файл не найден.');
      const student = req.currentStudent;
      if (student) {
        const pm = await resolvePairMode(sub.subject_id, student.group_id);
        if (pm.mode === 'history' && pm.finished_at
          && sub.uploaded_at && sub.uploaded_at > pm.finished_at) {
          return res.status(404).send('Файл не найден.');
        }
      }
    }
    allowed = isAdmin(req) || isOwnerStudent(req, sub) || isAddresseeTeacher(req, sub);
  } else if (att.owner_kind === 'topic') {
    const t = (await db.query(
      `SELECT t.subject_id,t.status,t.deleted_at,t.created_at,t.available_from,
              s.deleted_at AS subject_deleted_at,
              EXISTS(SELECT 1 FROM teacher_groups tg JOIN users u ON u.id=tg.teacher_id
                     WHERE tg.subject_id=s.id AND tg.teacher_id=$2
                       AND u.deleted_at IS NULL) AS teacher_allowed
       FROM topics t JOIN subjects s ON s.id=t.subject_id WHERE t.id=$1`,
      [att.owner_id, req.session?.teacherId || 0]
    )).rows[0];
    if (!t) return res.status(404).send('Файл не найден.');
    if (isStudent(req)) {
      if (t.deleted_at) return res.status(404).send('Файл не найден.');
      if (t.status === 'draft') return res.status(404).send('Файл не найден.');
      if (t.subject_deleted_at) return res.status(404).send('Файл не найден.');
      if (t.teacher_deleted_at) return res.status(404).send('Файл не найден.');
      const student = req.currentStudent;
      if (student) {
        const pm = await resolvePairMode(t.subject_id, student.group_id);
        if (!topicVisibleForStudent(
          { created_at: t.created_at, available_from: t.available_from }, pm
        )) {
          return res.status(404).send('Файл не найден.');
        }
      }
    }
    allowed = isAdmin(req)
      || (isTeacher(req) && t.teacher_allowed)
      || (isStudent(req) && await isStudentOfSubject(req, t.subject_id));
  } else if (att.owner_kind === 'assignment') {
    const a = (await db.query(
      `SELECT a.subject_id,a.status,a.deleted_at,s.deleted_at AS subject_deleted_at,
              EXISTS(SELECT 1 FROM teacher_groups tg JOIN users u ON u.id=tg.teacher_id
                     WHERE tg.subject_id=s.id AND tg.teacher_id=$2
                       AND u.deleted_at IS NULL) AS teacher_allowed
       FROM assignments a LEFT JOIN subjects s ON s.id=a.subject_id WHERE a.id=$1`,
      [att.owner_id, req.session?.teacherId || 0]
    )).rows[0];
    if (!a) return res.status(404).send('Файл не найден.');
    if (isStudent(req)) {
      if (a.deleted_at) return res.status(404).send('Файл не найден.');
      if (a.status === 'draft') return res.status(404).send('Файл не найден.');
      if (a.subject_deleted_at) return res.status(404).send('Файл не найден.');
      if (a.teacher_deleted_at) return res.status(404).send('Файл не найден.');
      const student = req.currentStudent;
      if (student) {
        const topic = (await db.query(
          'SELECT created_at, available_from FROM topics WHERE assignment_id = $1 AND deleted_at IS NULL LIMIT 1',
          [att.owner_id]
        )).rows[0];
        if (topic) {
          const pm = await resolvePairMode(a.subject_id, student.group_id);
          if (!topicVisibleForStudent(
            { created_at: topic.created_at, available_from: topic.available_from }, pm
          )) {
            return res.status(404).send('Файл не найден.');
          }
        }
      }
    }
    allowed = isAdmin(req)
      || (isTeacher(req) && a.teacher_allowed)
      || (isStudent(req) && await isStudentOfSubject(req, a.subject_id));
  } else {
    return res.status(404).send('Файл не найден.');
  }

  if (!allowed) return res.status(404).send('Файл не найден.');
  return sendFile(req, res, next,
    safeJoin(config.STORAGE_DIR, att.stored_name), att.filename);
}

/* ─── /file/chat-file/:filename ─── */
async function handleChatFile(req, res, next) {
  const filename = String(req.params.id || '');
  if (!filename
    || filename !== path.basename(filename)
    || filename.includes('..')
    || filename.includes('/')
    || filename.includes('\\')) {
    return res.status(404).send('Файл не найден.');
  }
  const msg = (await db.query(
    `SELECT f.original_name AS file_name,f.storage_key AS file_path,m.created_at,
            s.student_id,s.teacher_id,s.deleted_at AS sub_deleted_at,
            s.uploaded_at AS sub_uploaded_at,a.subject_id,sub.deleted_at AS subject_deleted_at,
            u.deleted_at AS teacher_deleted_at
     FROM files f JOIN message_files mf ON mf.file_id=f.id
     JOIN messages m ON m.id=mf.message_id JOIN conversations c ON c.id=m.conversation_id
     JOIN submissions s ON c.kind='submission' AND c.submission_id=s.id
     JOIN users u ON u.id=s.student_id
     JOIN students st ON st.user_id = u.id
     JOIN groups g ON g.id = s.group_id
     JOIN users u2 ON u2.id=s.teacher_id
     LEFT JOIN assignments a ON a.id=s.assignment_id
     LEFT JOIN subjects sub ON sub.id=a.subject_id
     WHERE m.deleted_at IS NULL AND right(f.storage_key,length($1))=$2
     ORDER BY m.created_at DESC,m.id DESC LIMIT 1`, [filename, filename]
  )).rows[0];
  const gm = (await db.query(
    `SELECT f.original_name AS file_name,f.storage_key AS file_path,c.group_id,
            tg.teacher_id,g.deleted_at AS group_deleted_at,u.deleted_at AS teacher_deleted_at
     FROM files f JOIN message_files mf ON mf.file_id=f.id
     JOIN messages m ON m.id=mf.message_id JOIN conversations c ON c.id=m.conversation_id
     JOIN teacher_groups tg ON tg.group_id=c.group_id
     JOIN users u ON u.id=tg.teacher_id LEFT JOIN groups g ON g.id=c.group_id
     WHERE c.kind='group' AND m.deleted_at IS NULL AND right(f.storage_key,length($1))=$2
     ORDER BY m.created_at DESC,m.id DESC LIMIT 1`, [filename, filename]
  )).rows[0];

  let storagePath;
  let displayName;
  let allowed = false;
  if (msg) {
    if (isStudent(req)) {
      if (msg.sub_deleted_at) return res.status(404).send('Файл не найден.');
      if (msg.subject_deleted_at) return res.status(404).send('Файл не найден.');
      if (msg.teacher_deleted_at) return res.status(404).send('Файл не найден.');
      const student = req.currentStudent;
      if (student) {
        const pm = await resolvePairMode(msg.subject_id, student.group_id);
        if (pm.mode === 'history' && pm.finished_at
          && msg.sub_uploaded_at && msg.sub_uploaded_at > pm.finished_at) {
          return res.status(404).send('Файл не найден.');
        }
        if (pm.mode === 'history' && pm.finished_at
          && msg.created_at && msg.created_at > pm.finished_at) {
          return res.status(404).send('Файл не найден.');
        }
      }
    }
    allowed = isAdmin(req) || isOwnerStudent(req, msg) || isAddresseeTeacher(req, msg);
    storagePath = msg.file_path;
    displayName = msg.file_name;
  } else if (gm) {
    if (isStudent(req)) {
      if (gm.group_deleted_at) return res.status(404).send('Файл не найден.');
      if (gm.teacher_deleted_at) return res.status(404).send('Файл не найден.');
    }
    allowed = isAdmin(req)
      || (isTeacher(req) && await isTeacherOfGroup(req, gm.group_id))
      || (isStudent(req) && await isStudentOfGroup(req, gm.group_id));
    storagePath = gm.file_path;
    displayName = gm.file_name;
  } else {
    return res.status(404).send('Файл не найден.');
  }

  if (!allowed) return res.status(404).send('Файл не найден.');
  return sendFile(req, res, next,
    safeJoin(config.STORAGE_DIR, storagePath), displayName);
}

/* ─── /file/support-image/:id ─── */
async function handleSupportImage(req, res, next) {
  const filename = String(req.params.id || '');
  if (!SUPPORT_IMAGE_FILENAME_RE.test(filename)) {
    return res.status(404).send('Файл не найден.');
  }
  const row = (await db.query(
    `SELECT f.storage_key AS file_path,c.user_id
     FROM files f JOIN message_files mf ON mf.file_id=f.id
     JOIN messages m ON m.id=mf.message_id JOIN conversations c ON c.id=m.conversation_id
     WHERE c.kind='support' AND m.deleted_at IS NULL AND right(f.storage_key,length($1))=$2 LIMIT 1`,
    [filename, filename]
  )).rows[0];
  if (!row) return res.status(404).send('Файл не найден.');
  const allowed = isAdmin(req)
    || (isStudent(req) && Number(req.session.studentId) === Number(row.user_id))
    || (isTeacher(req) && Number(req.session.teacherId) === Number(row.user_id));
  if (!allowed) return res.status(404).send('Файл не найден.');
  let abs;
  try { abs = safeJoin(SUPPORT_FILES_DIR, row.file_path); }
  catch { return res.status(404).send('Файл не найден.'); }
  return sendFile(req, res, next, abs, filename);
}

module.exports = {
  handleSubmission,
  handleAttachment,
  handleChatFile,
  handleSupportImage,
};