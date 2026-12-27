/**
 * @file Реестр системных утилит.
 * @module utils/system/index
 */
'use strict';

// Пространства имён, а не spread: audit и audit-labels оба отдают
// getActionLabel, counters и session-counters — похожие имена.
module.exports = {
  audit: require('./audit'),
  auditLabels: require('./audit-labels'),
  cache: require('./cache'),
  counters: require('./counters'),
  countersNotify: require('./counters-notify'),
  lifecycle: require('./lifecycle'),
  sanitize: require('./sanitize'),
  sessionCounters: require('./session-counters'),
  sessions: require('./sessions'),
};