/**
 * @file Удаление файлов с диска.
 * Вызывается ПОСле коммита: откат транзакции не должен терять файлы.
 * @module utils/storage/cleanup
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { safeJoin } = require('../helpers');
const { STORAGE_DIR, lectureImagesDir, lectureImageRel } = require('./paths');
const cascade = require('./cascade');

// Только что загруженные картинки ещё не привязаны к теме — не трогаем их.
const ORPHAN_GRACE_MS = 60 * 60 * 1000;
const LECTURE_IMAGE_RE = /\/uploads\/lecture-images\/(\d+)\/([a-f0-9-]+\.(?:png|jpg|jpeg|webp))/gi;

/** Удаляет список ссылок; ENOENT — норма, прочее логируем. */
async function unlinkRefs(refs) {
  let removed = 0;
  for (const { base, rel } of refs) {
    let abs;
    try { abs = safeJoin(base, rel); } catch { continue; }
    try {
      await fs.promises.unlink(abs);
      removed++;
    } catch (e) {
      if (e.code !== 'ENOENT') console.error('[cleanup] unlink:', e.code || e.message);
    }
  }
  return removed;
}

const cleanupStudentFiles = async (db, id) => unlinkRefs(await cascade.collectStudentFiles(db, id));
const cleanupTeacherFiles = async (db, id) => unlinkRefs(await cascade.collectTeacherFiles(db, id));
const cleanupAssignmentFiles = async (db, id) => unlinkRefs(await cascade.collectAssignmentFiles(db, id));
const cleanupTopicFiles = async (db, id) => unlinkRefs(await cascade.collectTopicFiles(db, id));
const cleanupSubjectFiles = async (db, id) => unlinkRefs(await cascade.collectSubjectFiles(db, id));
const cleanupSubmissionFiles = async (db, id) => unlinkRefs(await cascade.collectSubmissionFiles(db, id));

/** Имена файлов картинок лекций, упомянутых в HTML. */
function extractLectureImages(html, subjectId) {
  const out = new Set();
  const text = String(html || '');
  LECTURE_IMAGE_RE.lastIndex = 0;
  let m;
  while ((m = LECTURE_IMAGE_RE.exec(text)) !== null) {
    if (Number(m[1]) === Number(subjectId)) out.add(m[2]);
  }
  return out;
}

/**
 * Удаляет картинки лекций предмета, на которые больше никто не ссылается.
 * @param {string} [extraHtml] новый HTML, который ещё не сохранён в БД
 */
async function cleanupImagesFromHtml(db, subjectId, extraHtml = '') {
  const dir = lectureImagesDir(subjectId);
  let entries;
  try { entries = await fs.promises.readdir(dir); }
  catch (e) {
    if (e.code !== 'ENOENT') console.error('[cleanup] readdir:', e.code || e.message);
    return 0;
  }
  const rows = (await db.query(
    'SELECT description FROM topics WHERE subject_id = $1 AND deleted_at IS NULL',
    [subjectId]
  )).rows;
  const used = extractLectureImages(extraHtml, subjectId);
  for (const r of rows) {
    for (const name of extractLectureImages(r.description, subjectId)) used.add(name);
  }
  const refs = [];
  const now = Date.now();
  for (const name of entries) {
    if (used.has(name)) continue;
    const abs = path.join(dir, name);
    try {
      const st = await fs.promises.stat(abs);
      if (!st.isFile() || now - st.mtimeMs < ORPHAN_GRACE_MS) continue;
    } catch { continue; }
    refs.push({ base: STORAGE_DIR, rel: lectureImageRel(subjectId, name) });
  }
  return unlinkRefs(refs);
}

/** Картинки удалённой темы — если на них не ссылается другая тема предмета. */
async function cleanupTopicImages(db, topicId) {
  const topic = (await db.query(
    'SELECT subject_id, description FROM topics WHERE id = $1', [topicId]
  )).rows[0];
  if (!topic) return 0;
  const names = extractLectureImages(topic.description, topic.subject_id);
  if (names.size === 0) return 0;
  const rows = (await db.query(
    'SELECT description FROM topics WHERE subject_id = $1 AND id <> $2 AND deleted_at IS NULL',
    [topic.subject_id, topicId]
  )).rows;
  const stillUsed = new Set();
  for (const r of rows) {
    for (const n of extractLectureImages(r.description, topic.subject_id)) stillUsed.add(n);
  }
  const refs = [...names]
    .filter((n) => !stillUsed.has(n))
    .map((n) => ({ base: STORAGE_DIR, rel: lectureImageRel(topic.subject_id, n) }));
  return unlinkRefs(refs);
}

module.exports = {
  unlinkRefs,
  cleanupStudentFiles,
  cleanupTeacherFiles,
  cleanupSubjectFiles,
  cleanupAssignmentFiles,
  cleanupTopicFiles,
  cleanupSubmissionFiles,
  cleanupImagesFromHtml,
  cleanupTopicImages,
};