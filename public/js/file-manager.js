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
  console.log('[file-manager] fileInput:', !!fileInput, 'fileBtn:', !!fileBtn);
  if (fileInput && fileBtn) {
    fileBtn.addEventListener('click', function (e) {
      console.log('[file-manager] button clicked');
      e.preventDefault();
      e.stopPropagation();
      fileInput.click();
    });
    fileInput.addEventListener('change', function () {
      console.log('[file-manager] files selected:', fileInput.files.length);
      if (fileInput.files.length > 0) {
        console.log('[file-manager] submitting form:', fileInput.form ? 'yes' : 'no');
        if (fileInput.form) {
          fileInput.form.submit();
        }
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
