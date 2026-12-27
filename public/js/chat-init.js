/**
 * @file Инициализация данных чата из data-атрибутов.
 * @module public/js/chat-init
 */
(function () {
  'use strict';
  var container = document.getElementById('chat-container');
  if (!container) return;

  window.submissionId = Number(container.dataset.submissionId) || 0;
  window.userRole = container.dataset.userRole || '';
  window.userId = Number(container.dataset.userId) || 0;
  window.baseUrl = container.dataset.baseUrl || '';
})();
