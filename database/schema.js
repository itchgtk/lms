/**
 * @file Compose schema modules in dependency order. This initializer creates a fresh schema; it does not migrate databases.
 * @module database/schema
 */
'use strict';
module.exports = [
  require('./schema-users'),
  require('./schema-catalog'),
  require('./schema-learning-content'),
  require('./schema-responses'),
  require('./schema-chats'),
  require('./schema-announcements-conferences'),
  require('./schema-storage'),
  require('./schema-system'),
  require('./schema-triggers'),
].join('\n');
