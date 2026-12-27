/**
 * @file Переключение табов.
 * @module public/js/tabs
 */
(() => {
  'use strict';
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-tabs] [data-action]');
    if (!btn) return;
    var action = btn.dataset.action;
    // Whitelist actions — расширяй при необходимости
    var allowed = {
      'switch-to-students': function () { /* handled by nav */ },
      'switch-to-teachers': function () { /* handled by nav */ },
      'switch-to-groups': function () { /* handled by nav */ },
    };
    if (allowed[action]) {
      allowed[action]();
    }
  });
})();
