// test/global-setup.e2e.js
'use strict';

// Загружаем .env до любых других require (config → database)
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });

process.env.NODE_ENV = 'test';
process.env.DEMO_MODE = 'true';
process.env.SESSION_SECRET = require('crypto').randomBytes(32).toString('hex');

let _server = null;

module.exports = async function globalSetup() {
  // Инициализация БД (схема, настройки, демо-данные)
  const db = require('../database');
  await db.init();

  const app = require('../app');
  _server = app.listen(0);
  const port = _server.address().port;

  const fs = require('node:fs');
  const path = require('node:path');
  const portFile = path.join(__dirname, '.test-port');
  fs.writeFileSync(portFile, String(port));

  console.log(`[test] Server started on port ${port}`);
};
