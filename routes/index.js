/**
 * @file Реестр маршрутов приложения.
 * @module routes/index
 */
'use strict';
const express = require('express');
const router = express.Router();
const { adminIpWhitelist } = require('../middleware/ip-whitelist');

// /admin/login обслуживается модулем auth, который подключён раньше admin,
// поэтому IP-whitelist до него не доходит — вешаем guard явно.
router.use('/admin/login', adminIpWhitelist);

// Модули подключаются в порядке определения — первый захватывает путь.
// Более специфичные маршруты quiz-image идут до общего /file/:kind/:id.
const modules = [
  require('./public'),
  require('./auth'),
  require('./api'),
  require('./quiz-image'),
  require('./files'),
  require('./shared/profile'),
  require('./support'),
  require('./student'),
  require('./teacher'),
  require('./admin'),
];

for (const mod of modules) {
  router.use(mod);
}

module.exports = router;