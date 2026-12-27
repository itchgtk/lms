/**
 * @file Показ модалки ошибки при загрузке файлов.
 * @module public/js/error-modal
 */
(function () {
  'use strict';
  var modal = document.getElementById('errorModal');
  if (!modal) return;
  modal.hidden = false;
  document.body.classList.add('modal-open');

  function closeError() {
    modal.hidden = true;
    document.body.classList.remove('modal-open');
  }

  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-close-error]');
    if (btn) closeError();
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !modal.hidden) closeError();
  });
})();
