(function () {
  'use strict';
  document.addEventListener('DOMContentLoaded', function () {
    var tabs = document.querySelectorAll('.tab[data-tab]');
    var panels = document.querySelectorAll('.tab-panel[data-tab]');
    if (!tabs.length || !panels.length) return;

    function activateTab(name) {
      tabs.forEach(function (t) {
        t.classList.toggle('active', t.getAttribute('data-tab') === name);
      });
      panels.forEach(function (p) {
        p.classList.toggle('active', p.getAttribute('data-tab') === name);
      });
      // Обновляем URL без перезагрузки
      var url = new URL(window.location);
      if (name === 'topics') {
        url.searchParams.delete('tab');
      } else {
        url.searchParams.set('tab', name);
      }
      window.history.replaceState({}, '', url);
    }

    tabs.forEach(function (tab) {
      tab.addEventListener('click', function (e) {
        e.preventDefault();
        activateTab(tab.getAttribute('data-tab'));
      });
    });

    // Восстанавливаем таб из URL при загрузке
    var hash = new URLSearchParams(window.location.search).get('tab');
    if (hash && panels.length) {
      activateTab(hash);
    }
  });
})();
