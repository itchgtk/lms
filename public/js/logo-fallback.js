/**
 * @file Fallback для логотипа при ошибке загрузки.
 * @module public/js/logo-fallback
 */
(() => {
  'use strict';
  document.addEventListener('DOMContentLoaded', function () {
    var logos = document.querySelectorAll('[data-logo-fallback]');
    logos.forEach(function (img) {
      function onFail() {
        img.classList.add('fallback-hidden');
        // 1. Сосед-элемент (emblem или .btn-logo-text)
        var next = img.nextElementSibling;
        if (next && next.classList) {
          next.classList.add('logo-fallback');
          return;
        }
        // 2. Текстовый узел-сосед (запасной вариант)
        var textNode = img.nextSibling;
        while (textNode && textNode.nodeType !== Node.TEXT_NODE) {
          textNode = textNode.nextSibling;
        }
        if (textNode) {
          textNode.nodeValue = ' ' + textNode.nodeValue.trim();
        }
      }
      if (img.complete && img.naturalWidth === 0) {
        onFail();
      } else {
        img.addEventListener('error', onFail);
      }
    });
  });
})();
