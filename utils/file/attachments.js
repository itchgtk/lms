/**
 * @file File and folder operations over normalized storage tables.
 * @module utils/file/attachments
 */
'use strict';
const fs = require('node:fs');
const db = require('../../database');
const config = require('../../config');
const { safeJoin, fixFilename } = require('../helpers');

const DEFAULT_FOLDER_NAME = 'По умолчанию';
const MAX_FOLDER_NAME = 100;
const MAX_FILE_NAME = 255;
const FOLDER_KINDS = Object.freeze({
  student: { ownerColumn: 'user_id' },
  teacher: { ownerColumn: 'user_id' },
  subject: { ownerColumn: 'subject_id' },
});
const FILE_KINDS = Object.freeze({
  topic: { table: 'topic_files', ownerColumn: 'topic_id', ownerTable: 'topics', scope: 'subject_id' },
  assignment: { table: 'assignment_files', ownerColumn: 'assignment_id', ownerTable: 'assignments', scope: 'subject_id' },
  submission: { table: 'submission_files', ownerColumn: 'submission_id', ownerTable: 'submissions', scope: 'user_id' },
});

function cleanFolderName(name) {
  const s = String(name == null ? '' : name).trim().replace(/\s+/g, ' ').slice(0, MAX_FOLDER_NAME);
  if (!s) throw new Error('Имя папки не указано.');
  return s;
}

function fileRow(row, kind, ownerId, position = 0) {
  if (!row) return null;
  return {
    ...row,
    owner_kind: kind,
    owner_id: Number(ownerId),
    position: Number(position),
    stored_name: row.storage_key,
    filename: row.original_name,
    filesize: Number(row.size_bytes),
  };
}

async function listAttachments(kind, ownerId) {
  const params = [ownerId];
  if (kind === 'student' || kind === 'teacher') {
    const userRole = kind;
    return (await db.query(
      `SELECT f.*, 0 AS position FROM files f JOIN users u ON u.id=f.user_id
       WHERE f.user_id=$1 AND u.role=$2 ORDER BY f.created_at,f.id`,
      [ownerId, userRole]
    )).rows.map((r) => fileRow(r, kind, ownerId));
  }
  if (kind === 'subject') {
    return (await db.query(
      'SELECT f.*, 0 AS position FROM files f WHERE f.subject_id=$1 ORDER BY f.created_at,f.id', params
    )).rows.map((r) => fileRow(r, kind, ownerId));
  }
  const conf = FILE_KINDS[kind];
  if (!conf) throw new Error(`Unknown file owner kind: ${kind}`);
  return (await db.query(
    `SELECT f.*, l.position FROM ${conf.table} l JOIN files f ON f.id=l.file_id
     WHERE l.${conf.ownerColumn}=$1 ORDER BY l.position,f.id`, params
  )).rows.map((r) => fileRow(r, kind, ownerId, r.position));
}

async function listAttachmentsBatch(kind, ownerIds) {
  const map = new Map();
  if (!Array.isArray(ownerIds) || ownerIds.length === 0) return map;
  const conf = FILE_KINDS[kind];
  if (!conf) {
    for (const id of ownerIds) map.set(Number(id), await listAttachments(kind, id));
    return map;
  }
  const rows = (await db.query(
    `SELECT l.${conf.ownerColumn} AS owner_id,l.position,f.* FROM ${conf.table} l
     JOIN files f ON f.id=l.file_id WHERE l.${conf.ownerColumn}=ANY($1::int[])
     ORDER BY l.${conf.ownerColumn},l.position,f.id`, [ownerIds]
  )).rows;
  for (const row of rows) {
    const ownerId = Number(row.owner_id);
    if (!map.has(ownerId)) map.set(ownerId, []);
    map.get(ownerId).push(fileRow(row, kind, ownerId, row.position));
  }
  return map;
}

async function getAttachment(id) {
  const row = (await db.query(
    `SELECT f.*,COALESCE(tf.topic_id,af.assignment_id,sf.submission_id,mf.message_id,
                         f.subject_id,f.group_id,f.user_id) AS owner_id,
            CASE WHEN tf.topic_id IS NOT NULL THEN 'topic'
                 WHEN af.assignment_id IS NOT NULL THEN 'assignment'
                 WHEN sf.submission_id IS NOT NULL THEN 'submission'
                 WHEN mf.message_id IS NOT NULL THEN 'message'
                 WHEN f.subject_id IS NOT NULL THEN 'subject'
                 WHEN f.group_id IS NOT NULL THEN 'group'
                 ELSE u.role END AS owner_kind,
            COALESCE(tf.position,af.position,sf.position,mf.position,0) AS position
     FROM files f LEFT JOIN topic_files tf ON tf.file_id=f.id
     LEFT JOIN assignment_files af ON af.file_id=f.id
     LEFT JOIN submission_files sf ON sf.file_id=f.id
     LEFT JOIN message_files mf ON mf.file_id=f.id
     LEFT JOIN users u ON u.id=f.user_id WHERE f.id=$1`, [id]
  )).rows[0];
  return row ? fileRow(row, row.owner_kind, row.owner_id, row.position) : null;
}

async function addAttachment(kind, ownerId, data, client = db) {
  const fileName=fixFilename(String(data.original_name ?? data.filename ?? '')).slice(0,MAX_FILE_NAME);
  const size=Number(data.size_bytes ?? data.filesize)||0;
  const storageKey=String(data.storage_key ?? data.stored_name ?? '');
  const folderId = data.folder_id ?? null;
  let row;
  if (kind === 'student' || kind === 'teacher') {
    row = (await client.query(
      `INSERT INTO files(user_id,folder_id,storage_key,original_name,size_bytes,mime_type,uploaded_by)
       SELECT u.id,$2,$3,$4,$5,$6,u.id FROM users u WHERE u.id=$1 AND u.role=$7
       RETURNING id`,
      [ownerId, folderId, storageKey, fileName, size, data.mime_type || 'application/octet-stream', kind]
    )).rows[0];
  } else if (kind === 'subject') {
    row = (await client.query(
      `INSERT INTO files(subject_id,folder_id,storage_key,original_name,size_bytes,mime_type,uploaded_by)
       SELECT s.id,$2,$3,$4,$5,$6,s.created_by FROM subjects s WHERE s.id=$1 RETURNING id`,
      [ownerId, folderId, storageKey, fileName, size, data.mime_type || 'application/octet-stream']
    )).rows[0];
  } else {
    const conf = FILE_KINDS[kind];
    if (!conf) throw new Error(`Unknown file owner kind: ${kind}`);
    const owner = conf.scope === 'subject_id'
      ? `SELECT o.id,o.subject_id AS scope_id,${kind === 'assignment' ? 'o.created_by' : 's.created_by'} AS uploader_id
         FROM ${conf.ownerTable} o JOIN subjects s ON s.id=o.subject_id WHERE o.id=$1`
      : `SELECT o.id,m.student_id AS scope_id,m.student_id AS uploader_id FROM submissions o JOIN students s ON s.user_id=o.student_id WHERE o.id=$1`;
    const inserted = (await client.query(
      `INSERT INTO files(${conf.scope},folder_id,storage_key,original_name,size_bytes,mime_type,uploaded_by)
       SELECT x.scope_id,$2,$3,$4,$5,$6,x.uploader_id FROM (${owner}) x RETURNING id`,
      [ownerId, folderId, storageKey, fileName, size, data.mime_type || 'application/octet-stream']
    )).rows[0];
    if (!inserted) throw new Error('Владелец файла не найден.');
    const position = (await client.query(
      `SELECT COALESCE(MAX(position),-1)+1 AS position FROM ${conf.table} WHERE ${conf.ownerColumn}=$1`, [ownerId]
    )).rows[0].position;
    await client.query(
      `INSERT INTO ${conf.table}(${conf.ownerColumn},file_id,position) VALUES($1,$2,$3)`,
      [ownerId, inserted.id, position]
    );
    row = inserted;
  }
  if (!row) throw new Error('Пользователь или предмет не найден.');
  return Number(row.id);
}

async function deleteAttachmentFile(storedName) {
  if (!storedName) return;
  let abs;
  try { abs = safeJoin(config.STORAGE_DIR, storedName); } catch { return; }
  try { await fs.promises.unlink(abs); }
  catch (e) { if (e.code !== 'ENOENT') console.error('[attachments] unlink:', e.code || e.message); }
}

async function removeAttachment(id, client = db) {
  const r = await client.query('DELETE FROM files WHERE id=$1 RETURNING storage_key', [id]);
  const row = r.rows[0] ? { stored_name: r.rows[0].storage_key } : null;
  if (row && client === db) await deleteAttachmentFile(row.stored_name);
  return row;
}

async function moveAttachmentToFolder(id, folderId) {
  await db.query('UPDATE files SET folder_id=$1 WHERE id=$2', [folderId ?? null, id]);
}

function folderConf(kind) {
  const conf = FOLDER_KINDS[kind];
  if (!conf) throw new Error(`Unknown folder kind: ${kind}`);
  return conf;
}
function folderOwner(kind) {
  return FOLDER_KINDS[kind].ownerColumn;
}
function folderKindPredicate(kind) {
  if (kind === 'student' || kind === 'teacher') {
    return `EXISTS(SELECT 1 FROM users u WHERE u.id=f.user_id AND u.role='${kind}')`;
  }
  return 'f.subject_id IS NOT NULL';
}
async function listFoldersGeneric(kind, ownerId) {
  const conf = folderConf(kind);
  const rows = (await db.query(
    `SELECT f.* FROM folders f WHERE f.${conf.ownerColumn}=$1 AND ${folderKindPredicate(kind)}
     ORDER BY f.is_system DESC,f.name`, [ownerId]
  )).rows;
  return rows.map((r) => ({ ...r, [kind === 'student' ? 'student_id' : kind === 'teacher' ? 'teacher_id' : 'subject_id']: ownerId }));
}
async function getFolderGeneric(kind, id) {
  const conf = folderConf(kind);
  const row = (await db.query(
    `SELECT f.* FROM folders f WHERE f.id=$1 AND ${folderKindPredicate(kind)}`, [id]
  )).rows[0];
  return row ? { ...row, [kind === 'student' ? 'student_id' : kind === 'teacher' ? 'teacher_id' : 'subject_id']: row[conf.ownerColumn] } : null;
}
async function getFolderByNameGeneric(kind, ownerId, name) {
  const conf = folderConf(kind);
  const row = (await db.query(
    `SELECT f.* FROM folders f WHERE f.${conf.ownerColumn}=$1 AND ${folderKindPredicate(kind)}
     AND lower(f.name)=lower($2)`, [ownerId,String(name || '')]
  )).rows[0];
  return row ? { ...row, [kind === 'student' ? 'student_id' : kind === 'teacher' ? 'teacher_id' : 'subject_id']: ownerId } : null;
}
async function ensureDefaultFolderGeneric(kind, ownerId) {
  const conf = folderConf(kind);
  await db.query(
    `INSERT INTO folders(${conf.ownerColumn},name,is_system)
     SELECT $1,$2,true WHERE NOT EXISTS
     (SELECT 1 FROM folders WHERE ${conf.ownerColumn}=$1 AND name=$2)`, [ownerId, DEFAULT_FOLDER_NAME]
  );
  const row = await getFolderByNameGeneric(kind, ownerId, DEFAULT_FOLDER_NAME);
  return row ? Number(row.id) : null;
}
async function createFolderGeneric(kind, ownerId, name) {
  const conf = folderConf(kind);
  const clean = cleanFolderName(name);
  if (await getFolderByNameGeneric(kind, ownerId, clean)) throw new Error('Папка с таким именем уже существует.');
  const row = (await db.query(
    `INSERT INTO folders(${conf.ownerColumn},name,is_system) VALUES($1,$2,false) RETURNING id`, [ownerId, clean]
  )).rows[0];
  return Number(row.id);
}
async function renameFolderGeneric(kind, id, name) {
  const folder = await getFolderGeneric(kind, id);
  if (!folder) throw new Error('Папка не найдена.');
  if (folder.is_system) throw new Error('Нельзя переименовать системную папку.');
  const clean = cleanFolderName(name);
  const ownerId = folder[folderOwner(kind)];
  const duplicate = await getFolderByNameGeneric(kind, ownerId, clean);
  if (duplicate && Number(duplicate.id) !== Number(id)) throw new Error('Папка с таким именем уже существует.');
  await db.query('UPDATE folders SET name=$1 WHERE id=$2', [clean, id]);
}
async function deleteFolderGeneric(kind, id) {
  const folder = await getFolderGeneric(kind, id);
  if (!folder) throw new Error('Папка не найдена.');
  if (folder.is_system) throw new Error('Нельзя удалить системную папку.');
  await db.transaction(async (client) => {
    await client.query('UPDATE files SET folder_id=NULL WHERE folder_id=$1', [id]);
    await client.query('DELETE FROM folders WHERE id=$1', [id]);
  });
}

const listFolders = (id) => listFoldersGeneric('student', id);
const getFolder = (id) => getFolderGeneric('student', id);
const getFolderByName = (ownerId, name) => getFolderByNameGeneric('student', ownerId, name);
const ensureDefaultFolder = (id) => ensureDefaultFolderGeneric('student', id);
const createFolder = (id, name) => createFolderGeneric('student', id, name);
const renameFolder = (id, name) => renameFolderGeneric('student', id, name);
const deleteFolder = (id) => deleteFolderGeneric('student', id);
const listTeacherFolders = (id) => listFoldersGeneric('teacher', id);
const getTeacherFolder = (id) => getFolderGeneric('teacher', id);
const getTeacherFolderByName = (ownerId, name) => getFolderByNameGeneric('teacher', ownerId, name);
const ensureDefaultTeacherFolder = (id) => ensureDefaultFolderGeneric('teacher', id);
const createTeacherFolder = (id, name) => createFolderGeneric('teacher', id, name);
const renameTeacherFolder = (id, name) => renameFolderGeneric('teacher', id, name);
const deleteTeacherFolder = (id) => deleteFolderGeneric('teacher', id);
const listSubjectFolders = (id) => listFoldersGeneric('subject', id);
const getSubjectFolder = (id) => getFolderGeneric('subject', id);
const getSubjectFolderByName = (ownerId, name) => getFolderByNameGeneric('subject', ownerId, name);
const ensureDefaultSubjectFolder = (id) => ensureDefaultFolderGeneric('subject', id);
const createSubjectFolder = (id, name) => createFolderGeneric('subject', id, name);
const renameSubjectFolder = (id, name) => renameFolderGeneric('subject', id, name);
const deleteSubjectFolder = (id) => deleteFolderGeneric('subject', id);

module.exports = {
  DEFAULT_FOLDER_NAME, listAttachments, listAttachmentsBatch, getAttachment, addAttachment,
  removeAttachment, deleteAttachmentFile, moveAttachmentToFolder,
  listFolders, getFolder, getFolderByName, ensureDefaultFolder, createFolder, renameFolder, deleteFolder,
  listTeacherFolders, getTeacherFolder, getTeacherFolderByName, ensureDefaultTeacherFolder,
  createTeacherFolder, renameTeacherFolder, deleteTeacherFolder,
  listSubjectFolders, getSubjectFolder, getSubjectFolderByName, ensureDefaultSubjectFolder,
  createSubjectFolder, renameSubjectFolder, deleteSubjectFolder,
};
