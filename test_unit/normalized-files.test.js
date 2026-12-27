'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { addAttachment } = require('../utils/file/attachments');
const { saveTopicLinks } = require('../utils/topic-links');

function clientReturningFile(id = 41) {
  const statements = [];
  return {
    statements,
    query: async (sql, params) => {
      statements.push({ sql, params });
      if (sql.includes('INSERT INTO files')) return { rows: [{ id }] };
      if (sql.includes('MAX(position)')) return { rows: [{ position: 0 }] };
      return { rows: [], rowCount: 1 };
    },
  };
}

describe('normalized files attachment API', () => {
  test('persists source and homework links in topic_links', async () => {
    const statements = [];
    await saveTopicLinks({ query: async (sql, params) => { statements.push({ sql, params }); } }, 12, {
      contentUrl: 'https://example.com/material',
      assignmentUrl: 'https://example.com/homework',
    });

    assert.match(statements[0].sql, /DELETE FROM topic_links WHERE topic_id = \$1/);
    assert.deepEqual(statements.slice(1).map(({ params }) => params), [
      [12, 'source', 'https://example.com/material'],
      [12, 'homework', 'https://example.com/homework'],
    ]);
    assert.ok(statements.slice(1).every(({ sql }) => /INSERT INTO topic_links/.test(sql)));
  });

  test('creates a subject-scoped file and links it with topic_files', async () => {
    const client = clientReturningFile(51);
    const id = await addAttachment('topic', 12, {
      storage_key: 'seed/topic/lecture.pdf',
      original_name: 'lecture.pdf',
      size_bytes: 4096,
      mime_type: 'application/pdf',
    }, client);

    assert.equal(id, 51);
    assert.match(client.statements[0].sql, /INSERT INTO files\(subject_id,/);
    assert.match(client.statements[0].sql, /FROM topics o JOIN subjects s/);
    assert.match(client.statements[2].sql, /INSERT INTO topic_files\(topic_id,file_id,position\)/);
    assert.deepEqual(client.statements[0].params.slice(1, 5), [
      null, 'seed/topic/lecture.pdf', 'lecture.pdf', 4096,
    ]);
    assert.ok(client.statements.every(({ sql }) => !/\battachments\b/.test(sql)));
  });

  test('uses the assignment-files mapping and the assignment creator as uploader', async () => {
    const client = clientReturningFile(62);
    const id = await addAttachment('assignment', 21, {
      storage_key: 'seed/assignment/task.docx',
      original_name: 'task.docx',
      size_bytes: 512,
    }, client);

    assert.equal(id, 62);
    assert.match(client.statements[0].sql, /INSERT INTO files\(subject_id,/);
    assert.match(client.statements[0].sql, /o\.created_by AS uploader_id/);
    assert.match(client.statements[2].sql, /INSERT INTO assignment_files\(assignment_id,file_id,position\)/);
  });

  test('stores submissions under their student user and links submission_files', async () => {
    const client = clientReturningFile(73);
    const id = await addAttachment('submission', 31, {
      storage_key: 'seed/submission/work.pdf',
      original_name: 'work.pdf',
      size_bytes: 2048,
    }, client);

    assert.equal(id, 73);
    assert.match(client.statements[0].sql, /INSERT INTO files\(user_id,/);
    assert.match(client.statements[0].sql, /FROM submissions o JOIN student_memberships m/);
    assert.match(client.statements[2].sql, /INSERT INTO submission_files\(submission_id,file_id,position\)/);
  });
});
