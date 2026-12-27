// test/global-teardown.e2e.js
'use strict';

const path = require('node:path');
const fs = require('node:fs');

module.exports = async function globalTeardown() {
  const portFile = path.join(__dirname, '.test-port');
  if (fs.existsSync(portFile)) {
    fs.unlinkSync(portFile);
  }
  console.log('[test] Teardown complete');
};
