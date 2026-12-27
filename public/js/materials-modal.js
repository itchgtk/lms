/**
 * @file Модальное окно материалов темы.
 * @module public/js/materials-modal
 */
(function () {
  'use strict';

  // Данные читаются из JSON-блока в subject-topics.ejs (S12 fix).
  var rawData = document.getElementById('materials-data');
  var config = rawData ? JSON.parse(rawData.textContent) : { previewableExts: [], topics: [] };
  var PREVIEWABLE_EXTS = config.previewableExts || [];

  function canPreviewClient(name) {
    var m = String(name || '').match(/\.[a-z0-9]+$/i);
    if (!m) return false;
    return PREVIEWABLE_EXTS.includes(m[0].toLowerCase());
  }

  var MATERIALS = (config.topics || []).map(function (t) { return ({
    id: t.id,
    title: t.title,
    files: (t.files || []).map(function (f) { return ({
      id: f.id,
      name: f.name,
      size: f.size,
      url: f.url,
      inlineUrl: f.inlineUrl
    }); }),
    contentUrl: t.contentUrl || null
  }); });

  var i;
  for (i = 0; i < MATERIALS.length; i++) {
    var f;
    for (f = 0; f < MATERIALS[i].files.length; f++) {
      MATERIALS[i].files[f].previewable = canPreviewClient(MATERIALS[i].files[f].name);
    }
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  window.openMaterialsModal = function (topicId) {
    var m;
    for (i = 0; i < MATERIALS.length; i++) {
      if (Number(MATERIALS[i].id) === Number(topicId)) { m = MATERIALS[i]; break; }
    }
    if (!m) return;
    document.getElementById('materialsModalTitle').textContent = 'Материалы: ' + m.title;
    var body = document.getElementById('materialsModalBody');
    var html = '';
    if (m.files.length > 0) {
      html += '<div class="file-list">';
      for (i = 0; i < m.files.length; i++) {
        var file = m.files[i];
        var sizeKb = (file.size / 1024).toFixed(1);
        html += '<div class="file-row">'
          + '<div class="file-row-info">'
          + '<div class="file-row-name">' + escHtml(file.name) + '</div>'
          + '<div class="cell-secondary">' + sizeKb + ' КБ</div>'
          + '</div>';
        if (file.previewable) {
          html += '<a href="' + escHtml(file.inlineUrl) + '"'
            + ' class="btn btn-ghost btn-sm"'
            + ' data-file-preview'
            + ' data-file-name="' + escHtml(file.name) + '"'
            + ' data-view-url="' + escHtml(file.inlineUrl) + '"'
            + ' data-download-url="' + escHtml(file.url) + '"'
            + '" data-close-materials>Открыть</a>';
        }
        html += '<a href="' + escHtml(file.url) + '" class="btn btn-secondary btn-sm">Скачать</a>';
        html += '</div>';
      }
      html += '</div>';
    }
    if (m.contentUrl) {
      html += '<div class="info-box info-box-blue mt-2">'
        + '🔗 <a href="' + escHtml(m.contentUrl) + '" target="_blank" rel="noopener">'
        + escHtml(m.contentUrl) + '</a></div>';
    }
    if (!html) html = '<div class="empty-state">Нет материалов.</div>';
    body.innerHTML = html;
    document.getElementById('materialsModal').hidden = false;
    document.body.classList.add('modal-open');
  };

  window.closeMaterialsModal = function () {
    var modal = document.getElementById('materialsModal');
    if (modal) modal.hidden = true;
    document.body.classList.remove('modal-open');
  };

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      var modal = document.getElementById('materialsModal');
      if (modal && !modal.hidden) closeMaterialsModal();
    }
  });

  // Обработчик data-close-materials (замена onclick)
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-close-materials]');
    if (btn) {
      e.preventDefault();
      closeMaterialsModal();
    }
  });

  // Обработчик data-open-materials (замена onclick)
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-open-materials]');
    if (btn) {
      var topicId = btn.dataset.openMaterials;
      openMaterialsModal(topicId);
    }
  });
})();
