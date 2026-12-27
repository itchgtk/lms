'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');

const filename = path.join(__dirname, '..', 'views', 'shared', 'ui', 'file-manager-body.ejs');

test('ungrouped files appear in the system folder regardless of its database ID', async () => {
  const html = await ejs.renderFile(filename, {
    pageTop: {}, error: null, files: [
      { id: 8, filename: 'ungrouped.txt', folder_id: null, filesize: 12 },
      { id: 9, filename: 'assigned.txt', folder_id: 71, filesize: 20 },
    ],
    folders: [{ id: 42, name: 'Default', is_system: true }, { id: 71, name: 'Other', is_system: false }],
    includePrefix: '../', tabs: '', showInfoBox: false, basePath: '/my-files',
    downloadUrlBase: '/my-files', inputId: 'input', btnId: 'button',
    uploadLimits: null, defaultFolderName: 'Default', jsSrc: '/file-manager.js',
    formatDate: () => 'date',
  }, { includer: () => ({ template: '' }) });
  assert.match(html, /data-folder-toggle="42"[\s\S]*?ungrouped\.txt/);
  assert.match(html, /data-folder-toggle="71"[\s\S]*?assigned\.txt/);
  assert.equal((html.match(/ungrouped\.txt/g) || []).length, 2);
});
