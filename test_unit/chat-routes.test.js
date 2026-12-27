'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lms-chat-test-'));
process.env.DATA_DIR = tempDir;
process.env.SESSION_SECRET = 'chat-route-test-secret';

const express = require('express');
const db = require('../database');
const chat = require('../services/chat-core');
const { makeSubmissionChatRouter, makeStudentGroupChatRouter } = require('../services/chat-routes');
const teacherMessages = require('../routes/teacher/messages');

let server;
let base;
let sent;
let listed;
let failSave = false;
const savedFiles = [];

before(async () => {
  db.query = async (sql, params = []) => {
    if (sql.includes('SELECT * FROM groups WHERE id')) return { rows: [{ id: Number(params[0]), name: 'Group' }] };
    if (sql.includes('SELECT 1 FROM teaching_periods')) return { rows: [{}] };
    return { rows: [] };
  };
  db.transaction = async (fn) => fn({});
  chat.ensureConversation = async () => 819;
  chat.markRead = async () => {};
  chat.listMessages = async (kind, ownerId) => {
    listed = { kind, ownerId };
    return [];
  };
  chat.addMessage = async (kind, ownerId, data) => {
    sent = { kind, ownerId, data };
    if (data.file_path) savedFiles.push(path.join(tempDir, 'storage', data.file_path));
    if (failSave) throw new Error('test database failure');
  };
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.session = req.path.startsWith('/g/')
      ? { teacherId: 9, teacherName: 'Teacher' }
      : { studentId: 7, studentName: 'Student' };
    res.render = (view, locals) => res.send(locals.message || view);
    next();
  });
  app.use('/groups/:groupId/teachers/:teacherId', makeStudentGroupChatRouter({
    basePath: (req) => `/groups/${req.group.id}/teachers/${req.teacher.id}`,
    loadContext: [(req, res, next) => {
      req.group = { id: Number(req.params.groupId) };
      req.teacher = { id: Number(req.params.teacherId) };
      next();
    }],
  }));
  app.use('/submissions/:id', makeSubmissionChatRouter({
    basePath: (req) => `/submissions/${req.submission.id}`,
    loadContext: [(req, res, next) => {
      req.submission = { id: Number(req.params.id) };
      next();
    }],
    canWrite: (req) => req.submission.id !== 99,
    getSender: (req) => ({ id: req.session.studentId, name: req.session.studentName }),
  }));
  app.use(teacherMessages);
  app.use((err, req, res, next) => res.status(500).send(err.message));
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  for (const file of savedFiles) {
    try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  for (const dir of [path.join(tempDir, 'storage', 'chats'), path.join(tempDir, 'storage'), tempDir]) {
    try { fs.rmdirSync(dir); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
});

async function post(url, message, fileName) {
  const form = new FormData();
  if (message !== null) form.set('message', message);
  if (fileName) form.set('file', new Blob(['attachment'], { type: 'text/plain' }), fileName);
  return fetch(base + url, { method: 'POST', body: form, redirect: 'manual' });
}

test('student group form sends multipart text and attachment to the group', async () => {
  const response = await post('/groups/42/teachers/9/messages', 'group message', 'message.txt');
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/groups/42/teachers/9');
  assert.equal(sent.kind, 'group');
  assert.equal(sent.ownerId, 42);
  assert.equal(sent.data.message, 'group message');
  assert.equal(sent.data.senderId, 7);
  assert.equal(sent.data.file_name, 'message.txt');
  assert.equal(sent.data.file_size, 10);
  assert.equal(fs.readFileSync(savedFiles.at(-1), 'utf8'), 'attachment');
});

test('teacher group form and reads use the group ID, not the conversation ID', async () => {
  const response = await post('/g/42/chat/messages', 'teacher message');
  assert.equal(response.status, 302);
  assert.equal(sent.kind, 'group');
  assert.equal(sent.ownerId, 42);
  assert.equal(sent.data.senderId, 9);
  assert.equal((await fetch(base + '/g/42/chat')).status, 200);
  assert.deepEqual(listed, { kind: 'group', ownerId: 42 });
  assert.equal((await fetch(base + '/g/42/chat/messages.json')).status, 200);
  assert.deepEqual(listed, { kind: 'group', ownerId: 42 });
});

test('submission form and legacy endpoint send messages', async () => {
  for (const url of ['/submissions/12/messages', '/submissions/12']) {
    const response = await post(url, 'submission message');
    assert.equal(response.status, 302);
    assert.equal(sent.kind, 'submission');
    assert.equal(sent.ownerId, 12);
    assert.equal(sent.data.message, 'submission message');
  }
});

test('closed submissions, empty messages and invalid files are rejected', async () => {
  assert.equal((await post('/submissions/99/messages', 'closed', 'message.txt')).status, 403);
  assert.equal((await post('/groups/42/teachers/9/messages', '')).status, 400);
  assert.equal((await post('/groups/42/teachers/9/messages', 'bad', 'malware.exe')).status, 400);
});

test('failed message persistence removes the newly uploaded file', async () => {
  failSave = true;
  try {
    const response = await post('/groups/42/teachers/9/messages', 'failure', 'message.txt');
    assert.equal(response.status, 500);
    assert.equal(fs.existsSync(savedFiles.at(-1)), false);
  } finally {
    failSave = false;
  }
});
