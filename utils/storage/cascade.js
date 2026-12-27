/**
 * @file Collect normalized file references before entity deletion.
 * @module utils/storage/cascade
 */
'use strict';
const { STORAGE_DIR, SUPPORT_FILES_DIR } = require('./paths');
function rowsToRefs(rows, base) {
  return rows.map((row) => row.rel).filter((rel) => typeof rel === 'string' && rel.length > 0)
    .map((rel) => ({ base, rel }));
}
async function collect(db, sql, params, base = STORAGE_DIR) {
  return rowsToRefs((await db.query(sql, params)).rows, base);
}
async function collectSubmissionFiles(db, submissionId) {
  return collect(db,
    `SELECT f.storage_key AS rel FROM submission_files sf JOIN files f ON f.id=sf.file_id
     WHERE sf.submission_id=$1
     UNION ALL
     SELECT f.storage_key FROM conversations c JOIN messages m ON m.conversation_id=c.id
     JOIN message_files mf ON mf.message_id=m.id JOIN files f ON f.id=mf.file_id
     WHERE c.kind='submission' AND c.submission_id=$1`, [submissionId]);
}
async function collectAssignmentFiles(db, assignmentId) {
  return collect(db,
    `SELECT f.storage_key AS rel FROM assignment_files af JOIN files f ON f.id=af.file_id
     WHERE af.assignment_id=$1
     UNION ALL
     SELECT f.storage_key FROM submissions s JOIN submission_files sf ON sf.submission_id=s.id
     JOIN files f ON f.id=sf.file_id WHERE s.assignment_id=$1
     UNION ALL
     SELECT f.storage_key FROM submissions s JOIN conversations c ON c.kind='submission' AND c.submission_id=s.id
     JOIN messages m ON m.conversation_id=c.id JOIN message_files mf ON mf.message_id=m.id
     JOIN files f ON f.id=mf.file_id WHERE s.assignment_id=$1`, [assignmentId]);
}
async function collectTopicFiles(db, topicId) {
  return collect(db,
    `SELECT f.storage_key AS rel FROM topic_files tf JOIN files f ON f.id=tf.file_id
     WHERE tf.topic_id=$1`, [topicId]);
}
async function collectSubjectFiles(db, subjectId) {
  return collect(db,
    `SELECT storage_key AS rel FROM files WHERE subject_id=$1
     UNION ALL SELECT f.storage_key FROM topics t JOIN topic_files tf ON tf.topic_id=t.id
       JOIN files f ON f.id=tf.file_id WHERE t.subject_id=$1
     UNION ALL SELECT f.storage_key FROM assignments a JOIN assignment_files af ON af.assignment_id=a.id
       JOIN files f ON f.id=af.file_id WHERE a.subject_id=$1
     UNION ALL SELECT f.storage_key FROM submissions s JOIN assignments a ON a.id=s.assignment_id
       JOIN submission_files sf ON sf.submission_id=s.id JOIN files f ON f.id=sf.file_id WHERE a.subject_id=$1
     UNION ALL SELECT f.storage_key FROM submissions s JOIN assignments a ON a.id=s.assignment_id
       JOIN conversations c ON c.kind='submission' AND c.submission_id=s.id
       JOIN messages m ON m.conversation_id=c.id JOIN message_files mf ON mf.message_id=m.id
       JOIN files f ON f.id=mf.file_id WHERE a.subject_id=$1`, [subjectId]);
}
async function collectStudentFiles(db, studentId) {
  const storage = await collect(db,
    `SELECT f.storage_key AS rel FROM files f JOIN users u ON u.id=f.user_id
     WHERE f.user_id=$1 AND u.role='student'
     UNION ALL SELECT f.storage_key FROM students s JOIN submissions s2 ON s2.student_id=s.user_id
       JOIN submission_files sf ON sf.submission_id=s2.id JOIN files f ON f.id=sf.file_id WHERE s.user_id=$1
     UNION ALL SELECT f.storage_key FROM students s JOIN submissions s2 ON s2.student_id=s.user_id
       JOIN conversations c ON c.kind='submission' AND c.submission_id=s2.id
       JOIN messages m ON m.conversation_id=c.id JOIN message_files mf ON mf.message_id=m.id
       JOIN files f ON f.id=mf.file_id WHERE s.user_id=$1
     UNION ALL SELECT f.storage_key FROM conversations c JOIN messages m ON m.conversation_id=c.id
       JOIN message_files mf ON mf.message_id=m.id JOIN files f ON f.id=mf.file_id
       WHERE c.kind='group' AND m.author_id=$1
     UNION ALL SELECT f.storage_key FROM conversations c JOIN messages m ON m.conversation_id=c.id
       JOIN message_files mf ON mf.message_id=m.id JOIN files f ON f.id=mf.file_id
       WHERE c.kind='support' AND c.user_id=$1`, [studentId]);
  const support = await collect(db,
    `SELECT f.storage_key AS rel FROM conversations c JOIN messages m ON m.conversation_id=c.id
     JOIN message_files mf ON mf.message_id=m.id JOIN files f ON f.id=mf.file_id
     WHERE c.kind='support' AND c.user_id=$1`, [studentId], SUPPORT_FILES_DIR);
  return [...storage, ...support];
}
async function collectTeacherFiles(db, teacherId) {
  const storage = await collect(db,
    `SELECT f.storage_key AS rel FROM files f JOIN users u ON u.id=f.user_id
     WHERE f.user_id=$1 AND u.role='teacher'
     UNION ALL SELECT f.storage_key FROM subjects s JOIN assignments a ON a.subject_id=s.id
       JOIN assignment_files af ON af.assignment_id=a.id
       JOIN files f ON f.id=af.file_id WHERE s.created_by=$1
     UNION ALL SELECT f.storage_key FROM subjects s JOIN topics t ON t.subject_id=s.id
       JOIN topic_files tf ON tf.topic_id=t.id
       JOIN files f ON f.id=tf.file_id WHERE s.created_by=$1
     UNION ALL SELECT f.storage_key FROM submissions s JOIN students st ON st.user_id=s.student_id
       JOIN teacher_groups tg ON tg.group_id=st.group_id
       JOIN submission_files sf ON sf.submission_id=s.id JOIN files f ON f.id=sf.file_id WHERE tg.teacher_id=$1
     UNION ALL SELECT f.storage_key FROM conversations c JOIN messages m ON m.conversation_id=c.id
       JOIN message_files mf ON mf.message_id=m.id JOIN files f ON f.id=mf.file_id
       WHERE c.kind='group' AND m.author_id=$1
     UNION ALL SELECT f.storage_key FROM submissions s JOIN students st ON st.user_id=s.student_id
       JOIN teacher_groups tg ON tg.group_id=st.group_id
       JOIN conversations c ON c.kind='submission' AND c.submission_id=s.id
       JOIN messages m ON m.conversation_id=c.id JOIN message_files mf ON mf.message_id=m.id
       JOIN files f ON f.id=mf.file_id WHERE tg.teacher_id=$1
     UNION ALL SELECT f.storage_key FROM conversations c JOIN messages m ON m.conversation_id=c.id
       JOIN message_files mf ON mf.message_id=m.id JOIN files f ON f.id=mf.file_id
       WHERE c.kind='support' AND m.author_id=$1`, [teacherId]);
  const support = await collect(db,
    `SELECT f.storage_key AS rel FROM conversations c JOIN messages m ON m.conversation_id=c.id
     JOIN message_files mf ON mf.message_id=m.id JOIN files f ON f.id=mf.file_id
     WHERE c.kind='support' AND m.author_id=$1`, [teacherId], SUPPORT_FILES_DIR);
  return [...storage, ...support];
}
module.exports = {
  collectSubmissionFiles, collectAssignmentFiles, collectTopicFiles,
  collectSubjectFiles, collectStudentFiles, collectTeacherFiles,
};
