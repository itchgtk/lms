/**
 * @file Реестр файловых утилит.
 * @module utils/file/index
 */
'use strict';

// Пространства имён, а не spread — у модулей пересекаются имена хелперов.
module.exports = {
  attachments: require('./attachments'),
  mime: require('./mime'),
  fileSignature: require('./file-signature'),
};