/**
 * @file Отправка файлов.
 * @module routes/shared/http
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { fixFilename, encodeFilename } = require('../../utils/helpers');
const { getMimeType, getPreviewCategory, getExt } = require('../../utils/file/mime');

function sendFile(req, res, next, absPath, displayName) {
  fs.stat(absPath, (err, stat) => {
    if (err || !stat.isFile()) {
      if (err && err.code !== 'ENOENT') console.error('[file] stat:', err.code || err.message);
      return res.status(404).send('Файл не найден.');
    }
    const safeName = path.basename(fixFilename(displayName || 'file'));
    const ext = getExt(safeName);
    const inline = req.query.inline === '1' && !!getPreviewCategory(safeName);

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Length', stat.size);
    if (inline) {
      res.setHeader('Content-Security-Policy', 'sandbox');
      res.setHeader('Content-Type', getMimeType(safeName));
      res.setHeader(
        'Content-Disposition',
        `inline; filename="file${ext}"; filename*=UTF-8''${encodeFilename(safeName)}`
      );
    } else {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="download"; filename*=UTF-8''${encodeFilename(safeName)}`
      );
    }

    const stream = fs.createReadStream(absPath);
    stream.on('error', (e) => {
      console.error('[file] read:', e.code || e.message);
      stream.destroy();
      if (res.headersSent) return res.destroy();
      if (e.code === 'ENOENT' || e.code === 'EACCES') {
        return res.status(404).send('Файл недоступен.');
      }
      return next(e);
    });
    res.on('close', () => stream.destroy());
    return stream.pipe(res);
  });
}

module.exports = { sendFile };