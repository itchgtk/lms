/**
 * @file Управление файлами: загрузка, аккордеон папок.
 * @module public/js/file-manager
 */
(function () {
  'use strict';

  // ── Загрузка файлов ──────────────────────────────────────
  var fileInput = document.getElementById('studentFileInput')
    || document.getElementById('docFileInput')
    || document.getElementById('teacherFileInput');
  var fileBtn = document.getElementById('studentFileBtn')
    || document.getElementById('docFileBtn')
    || document.getElementById('teacherFileBtn');
  if (fileInput && fileBtn) {
    fileBtn.addEventListener('click', function () {
      fileInput.click();
    });
    fileInput.addEventListener('change', function () {
      if (fileInput.files.length > 0) {
        fileInput.form.submit();
      }
    });
  }

  // ── Переключение папок (аккордеон) ───────────────────────
  var toggles = document.querySelectorAll('[data-folder-toggle]');
  for (var i = 0; i < toggles.length; i++) {
    toggles[i].addEventListener('click', function () {
      var id = this.dataset.folderToggle;
      var body = document.querySelector('[data-folder-body="' + id + '"]');
      var expanded = this.getAttribute('aria-expanded') === 'true';
      this.setAttribute('aria-expanded', String(!expanded));
      if (body) body.hidden = expanded;
    });
  }
})();
