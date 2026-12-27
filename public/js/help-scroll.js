/**
 * @file Раскрытие секций помощи по якорям.
 * @module public/js/help-scroll
 */
(function () {
  'use strict';
  var prefersReducedMotion = window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var scrollBehavior = prefersReducedMotion ? 'auto' : 'smooth';

  // Раскрывает <details id="...">. Возвращает элемент или null,
  // если такого нет (например, admin-раздел под не-админом).
  function openSection(id) {
    if (!id) return null;
    var el = document.getElementById(id);
    if (!el || el.tagName !== 'DETAILS') return null;
    if (!el.open) el.open = true;
    return el;
  }

  // Клик по ссылке «Содержания».
  document.addEventListener('click', function (e) {
    var a = e.target.closest('a[href^="#"]');
    if (!a) return;
    var id = a.getAttribute('href').slice(1);
    if (!id) return;
    var target = document.getElementById(id);
    if (!target) return;
    e.preventDefault();
    openSection(id);
    try { history.replaceState(null, '', '#' + id); } catch (err) { /* ignore */ }
    target.scrollIntoView({ behavior: scrollBehavior, block: 'start' });
  });

  // Заход по закладке с #hash (например, /help#special из закладок).
  function openFromHash() {
    var id = location.hash.replace(/^#/, '');
    if (id) openSection(id);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', openFromHash, { once: true });
  } else {
    openFromHash();
  }
  // Ручная смена хеша в адресной строке или возврат/вперёд по истории.
  window.addEventListener('hashchange', openFromHash);
})();
