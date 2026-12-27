/**
 * @file Настройки админки: обновление, логи, бэкапы, перезапуск.
 * @module public/js/admin-settings
 */
(function () {
  'use strict';

  /* ═══════════════════════════════════════════════════════════
     Утилиты
     ═══════════════════════════════════════════════════════════ */
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showModal(title, message, okText) {
    return new Promise(function (resolve) {
      var overlay = document.createElement('div');
      overlay.style.cssText =
        'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;z-index:9999;';
      overlay.innerHTML =
        '<div style="background:#fff;border-radius:12px;padding:24px;max-width:420px;width:90%;box-shadow:0 20px 60px rgba(0,0,0,0.3);">' +
        '<h3 style="margin:0 0 12px;font-size:1.1rem;color:#111;">' + title + '</h3>' +
        '<p style="margin:0 0 20px;color:#555;line-height:1.5;white-space:pre-wrap;">' + message + '</p>' +
        '<div style="display:flex;gap:10px;justify-content:flex-end;">' +
        '<button class="btn btn-ghost" id="modalCancel" style="border:1px solid #ddd;">Отмена</button>' +
        '<button class="btn btn-primary" id="modalOk">' + (okText || 'OK') + '</button>' +
        '</div></div>';
      document.body.appendChild(overlay);
      overlay.querySelector('#modalCancel').onclick = function () {
        overlay.remove();
        resolve(false);
      };
      overlay.querySelector('#modalOk').onclick = function () {
        overlay.remove();
        resolve(true);
      };
      overlay.addEventListener('click', function (e) {
        if (e.target === overlay) {
          overlay.remove();
          resolve(false);
        }
      });
    });
  }

  function showStatus(msg, type) {
    var el = document.getElementById('systemStatus');
    if (!el) return;
    el.className = 'system-status system-' + type;
    el.textContent = msg;
    el.hidden = false;
  }

  function showServiceStatus(msg, type) {
    var el = document.getElementById('serviceStatus');
    if (!el) return;
    el.className = 'system-status system-' + type;
    el.textContent = msg;
    el.hidden = false;
  }

  function showServiceStatusHtml(html, type) {
    var el = document.getElementById('serviceStatus');
    if (!el) return;
    el.className = 'system-status system-' + type;
    el.innerHTML = html;
    el.hidden = false;
  }

  function showBackupStatus(msg, type) {
    var el = document.getElementById('backupStatus');
    if (!el) return;
    el.className = 'system-status system-' + type;
    el.textContent = msg;
    el.hidden = false;
  }

  /* ═══════════════════════════════════════════════════════════
     Аудит: мьют/форс
     ═══════════════════════════════════════════════════════════ */
  document.addEventListener('change', function (e) {
    var cb = e.target.closest('input[data-audit-row]');
    if (!cb) return;
    var row = cb.dataset.auditRow;
    var role = cb.dataset.auditRole;
    if (!cb.checked) return;
    var other = role === 'force' ? 'mute' : 'force';
    var otherEl = document.querySelector(
      'input[data-audit-row="' + CSS.escape(row) + '"][data-audit-role="' + other + '"]'
    );
    if (otherEl && otherEl.checked) otherEl.checked = false;
  });

  document.addEventListener('change', function (e) {
    var cb = e.target;
    if (!cb || cb.name !== 'auditExtended') return;
    var all = document.querySelector('input[name="auditExtendedAll"][type="checkbox"]');
    if (!all) return;
    if (!cb.checked) {
      if (all.checked) all.checked = false;
      all.disabled = true;
    } else {
      all.disabled = false;
    }
  });

  /* ═══════════════════════════════════════════════════════════
       Обновление из Git
       ═══════════════════════════════════════════════════════════ */
  var updateBtn = document.getElementById('updateBtn');
  if (updateBtn) {
    updateBtn.addEventListener('click', async function () {
      if (!await showModal('Обновление из Git', 'Выполнить git fetch + git reset --hard origin/master и npm install?\n\nВсе локальные изменения будут потеряны.', 'Обновить master')) return;
      updateBtn.disabled = true;
      updateBtn.textContent = '⏳ Обновление...';
      try {
        var res = await fetch('/admin/system/update', { method: 'POST' });
        var data = await res.json();
        var el = document.getElementById('systemStatus');
        if (data.ok) {
          el.className = 'system-status system-success';
          el.innerHTML = '✅ ' + escapeHtml(data.message) + '<pre style="margin:8px 0;font-size:12px;max-height:200px;overflow:auto;">' + escapeHtml(data.output) + '</pre>';
          el.hidden = false;
        } else {
          el.className = 'system-status system-error';
          el.innerHTML = '❌ Ошибка: ' + escapeHtml(data.error) + '<pre style="margin:8px 0;font-size:12px;max-height:200px;overflow:auto;">' + escapeHtml(data.output) + '</pre>';
          el.hidden = false;
        }
      } catch (e) {
        showStatus('❌ Ошибка сети: ' + e.message, 'error');
      }
      updateBtn.disabled = false;
      updateBtn.textContent = '🔄 Обновить (master)';
    });
  }

  /* ═══════════════════════════════════════════════════════════
     Логи
     ═══════════════════════════════════════════════════════════ */
  var logsContainer = document.getElementById('logsContainer');
  var logsAutoRefresh = null;
  var isRestarting = false;
  var currentInterval = 0;

  function loadLogs() {
    if (isRestarting) return;
    var sinceRestart = document.getElementById('sinceRestartCb').checked;
    var lines = document.getElementById('linesSelect').value;
    var url = '/admin/system/logs' + (sinceRestart ? '?since=restart' : '?lines=' + lines);

    fetch(url)
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data.ok && data.out) {
          var escaped = escapeHtml(data.out);
          var formatted = escaped
            .replace(/ERROR/g, '<span style="color: #f87171;">ERROR</span>')
            .replace(/WARN/g, '<span style="color: #fbbf24;">WARN</span>')
            .replace(/uncaught/g, '<span style="color: #f87171;">uncaught</span>')
            .replace(/SIGINT/g, '<span style="color: #60a5fa;">SIGINT</span>')
            .replace(/starting/gi, '<span style="color: #34d399;">starting</span>')
            .replace(/Server/g, '<span style="color: #34d399;">Server</span>');
          logsContainer.innerHTML = formatted;
        } else {
          logsContainer.textContent = 'Нет логов или ошибка загрузки.';
        }
      })
      .catch(function (e) {
        logsContainer.textContent = 'Ошибка загрузки логов: ' + e.message;
      });
  }

  var refreshLogsBtn = document.getElementById('refreshLogsBtn');
  if (refreshLogsBtn) {
    refreshLogsBtn.addEventListener('click', loadLogs);
  }

  var clearLogsBtn = document.getElementById('clearLogsBtn');
  if (clearLogsBtn) {
    clearLogsBtn.addEventListener('click', async function () {
      if (!await showModal('Очистка логов', 'Удалить все логи приложения? Это действие необратимо.', 'Очистить')) return;
      try {
        var res = await fetch('/admin/system/logs/clear', { method: 'POST' });
        var data = await res.json();
        if (data.ok) {
          logsContainer.textContent = '✅ Логи очищены.';
          setTimeout(loadLogs, 1000);
        } else {
          logsContainer.textContent = '❌ Ошибка: ' + (data.error || 'неизвестная ошибка');
        }
      } catch (e) {
        logsContainer.textContent = '❌ Ошибка сети: ' + e.message;
      }
    });
  }

  function setRestarting(state) {
    isRestarting = state;
    if (state) {
      logsContainer.innerHTML = '<span style="color: #fbbf24;">⏳ Сервер перезапускается... Логи обновятся через 10 сек.</span>';
      clearInterval(logsAutoRefresh);
    } else {
      startAutoRefresh();
    }
  }

  function startAutoRefresh() {
    clearInterval(logsAutoRefresh);
    if (currentInterval > 0) {
      logsAutoRefresh = setInterval(loadLogs, currentInterval);
    }
  }

  var intervalSelect = document.getElementById('intervalSelect');
  if (intervalSelect) {
    intervalSelect.addEventListener('change', function (e) {
      currentInterval = Number(e.target.value);
      startAutoRefresh();
    });
  }

  /* ═══════════════════════════════════════════════════════════
      Перезапуск сервера
      ═══════════════════════════════════════════════════════════ */
  var restartBtn = document.getElementById('restartBtn');
  if (restartBtn) {
    restartBtn.addEventListener('click', async function () {
      if (!await showModal('Перезапуск', 'Перезапустить сервер?\n\nСервер будет недоступен ~2-5 сек.\nВсе подключения клиентов прервутся.', 'Перезапустить')) return;
      setRestarting(true);
      restartBtn.disabled = true;
      restartBtn.textContent = '⏳ Перезапуск...';
      try {
        var res = await fetch('/admin/system/restart', { method: 'POST' });
        var data = await res.json();
        if (data.ok) {
          showServiceStatusHtml('✅ ' + escapeHtml(data.message), 'success');
          if (data.output && data.output.includes('SIGTERM')) {
            // Self-restart — страница скоро перезагрузится
            showServiceStatusHtml('✅ ' + escapeHtml(data.message) + '<br><em>Сервер перезапускается… Страница обновится автоматически.</em>', 'success');
            setTimeout(function () { location.reload(); }, 3000);
          } else {
            showServiceStatusHtml('✅ ' + escapeHtml(data.message), 'success');
          }
        } else {
          showServiceStatusHtml('❌ Не удалось перезапустить сервер', 'error');
        }
      } catch (e) {
        showServiceStatusHtml('❌ Ошибка сети: ' + escapeHtml(e.message), 'error');
      }
      setTimeout(function () { setRestarting(false); }, 10000);
      setTimeout(function () {
        restartBtn.disabled = false;
        restartBtn.textContent = '🔁 Перезапустить';
      }, 11000);
    });
  }

  /* ═══════════════════════════════════════════════════════════
      Бэкапы
     ═══════════════════════════════════════════════════════════ */
  function loadBackups() {
    fetch('/admin/system/backup/list')
      .then(function (r) { return r.json(); })
      .then(function (data) {
        var listEl = document.getElementById('backupList');
        if (!listEl) return;
        if (!data.ok || !data.backups.length) {
          listEl.innerHTML = '<div class="hint">Бэкапов пока нет.</div>';
          return;
        }
        var html = '<table class="data-table" style="margin-top: var(--space-2);">' +
          '<thead><tr><th>Файл</th><th>Размер</th><th>Дата</th><th>Действия</th></tr></thead><tbody>';
        data.backups.forEach(function (b) {
          var dateStr = new Date(b.date).toLocaleString('ru-RU');
          html += '<tr><td>' + escapeHtml(b.filename) + '</td><td>' + b.sizeMb + ' МБ</td><td>' + dateStr + '</td><td>';
          html += '<a href="/admin/system/backup/download/' + encodeURIComponent(b.filename) + '" class="btn btn-secondary btn-sm">⬇ Скачать</a> ';
          html += '<button class="btn btn-danger btn-sm" data-backup-filename="' + escapeHtml(b.filename) + '">🗑 Удалить</button>';
          html += '</td></tr>';
        });
        html += '</tbody></table>';
        listEl.innerHTML = html;
      })
      .catch(function (e) {
        var listEl = document.getElementById('backupList');
        if (listEl) listEl.innerHTML = '<span style="color: #f87171;">Ошибка: ' + e.message + '</span>';
      });
  }

  /* ═══════════════════════════════════════════════════════════
     Делегирование: удаление бэкапа по data-атрибуту
     ═══════════════════════════════════════════════════════════ */
  var backupListEl = document.getElementById('backupList');
  if (backupListEl) {
    backupListEl.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-backup-filename]');
      if (!btn) return;
      var filename = btn.dataset.backupFilename;
      if (!confirm('Удалить бэкап ' + filename + '?')) return;
      fetch('/admin/system/backup/' + encodeURIComponent(filename), { method: 'DELETE' })
        .then(function (r) { return r.json(); })
        .then(function (data) {
          if (data.ok) {
            loadBackups();
          } else {
            showBackupStatus('❌ ' + data.error, 'error');
          }
        })
        .catch(function (err) {
          showBackupStatus('❌ Ошибка: ' + err.message, 'error');
        });
    });
  }

  var createBackupBtn = document.getElementById('createBackupBtn');
  if (createBackupBtn) {
    createBackupBtn.addEventListener('click', async function () {
      if (!await showModal('Создать бэкап', 'Создать архив БД + хранилище + .env?\n\nЭто может занять время при большом объёме данных.', 'Создать')) return;
      createBackupBtn.disabled = true;
      createBackupBtn.textContent = '⏳ Создание...';
      showBackupStatus('⏳ Создание бэкапа...', 'success');
      try {
        var res = await fetch('/admin/system/backup/create', { method: 'POST' });
        var data = await res.json();
        if (data.ok) {
          showBackupStatus('✅ ' + data.message, 'success');
          loadBackups();
        } else {
          showBackupStatus('❌ ' + data.error, 'error');
        }
      } catch (e) {
        showBackupStatus('❌ Ошибка: ' + e.message, 'error');
      }
      createBackupBtn.disabled = false;
      createBackupBtn.textContent = '📦 Создать бэкап';
    });
  }

  /* ═══════════════════════════════════════════════════════════
      Инициализация
      ═══════════════════════════════════════════════════════════ */
  loadBackups();
  startAutoRefresh();
  loadLogs();

  /* ═══════════════════════════════════════════════════════════
      Yandex OAuth: копирование Redirect URI + автообновление
      ═══════════════════════════════════════════════════════════ */
  var copyBtn = document.getElementById('copyRedirectBtn');
  var redirectInput = document.getElementById('s-yandex-redirect-uri');
  var siteUrlInput = document.getElementById('s-yandex-site-url');

  function updateRedirectUri() {
    if (!siteUrlInput || !redirectInput) return;
    var base = siteUrlInput.value.replace(/\/+$/, '');
    var full = base ? base + '/auth/yandex/callback' : '—';
    redirectInput.value = full;
    if (copyBtn) copyBtn.dataset.redirect = full;
  }

  function copyRedirectUri() {
    if (!redirectInput) return;
    var text = redirectInput.value;
    if (!text || text === '—') return;
    navigator.clipboard.writeText(text).then(function () {
      var orig = copyBtn.textContent;
      copyBtn.textContent = '✅ Скопировано';
      setTimeout(function () { copyBtn.textContent = orig; }, 1500);
    }).catch(function () {
      /* fallback для старых браузеров */
      redirectInput.select();
      document.execCommand('copy');
      var orig = copyBtn.textContent;
      copyBtn.textContent = '✅ Скопировано';
      setTimeout(function () { copyBtn.textContent = orig; }, 1500);
    });
  }

  if (siteUrlInput) {
    siteUrlInput.addEventListener('input', updateRedirectUri);
  }
  if (copyBtn) {
    copyBtn.addEventListener('click', copyRedirectUri);
  }

  /* ═══════════════════════════════════════════════════════════
      Yandex OAuth: показать/скрыть секретные поля
      ═══════════════════════════════════════════════════════════ */
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('.secret-toggle-btn');
    if (!btn) return;
    var inputId = btn.dataset.target;
    var input = document.getElementById(inputId);
    if (!input) return;
    var isPassword = input.type === 'password';
    input.type = isPassword ? 'text' : 'password';
    btn.textContent = isPassword ? '✕' : '👁';
    btn.title = isPassword ? 'Показать' : 'Скрыть';
  });

  /* ═══════════════════════════════════════════════════════════
      Yandex OAuth: проверка конфигурации
      ═══════════════════════════════════════════════════════════ */
  var yandexCheckBtn = document.getElementById('yandexCheckBtn');
  var yandexCheckStatus = document.getElementById('yandexCheckStatus');
  var yandexBadge = document.querySelector('.yandex-oauth-status');
  var yandexStatusText = yandexBadge ? yandexBadge.querySelector('.yandex-status-text') : null;

  function setYandexBadge(ok, text) {
    if (!yandexBadge || !yandexStatusText) return;
    yandexBadge.className = 'status-badge ' + (ok ? 'status-success' : 'status-danger');
    yandexStatusText.textContent = text;
  }

  if (yandexCheckBtn) {
    yandexCheckBtn.addEventListener('click', async function () {
      var clientId = document.getElementById('s-yandex-client-id');
      var clientSecret = document.getElementById('s-yandex-client-secret');
      var siteUrl = document.getElementById('s-yandex-site-url');

      yandexCheckBtn.disabled = true;
      yandexCheckBtn.textContent = '⏳ Проверка…';

      try {
        var resp = await fetch('/admin/settings/yandex/check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            yandexClientId: clientId ? clientId.value : '',
            yandexClientSecret: clientSecret ? clientSecret.value : '',
          }),
        });

        var data = await resp.json();

        var ok = data.ok;
        var text = ok ? 'готов' : 'ошибка';

        if (ok) {
          setYandexBadge(true, 'готов');
          if (yandexCheckStatus) {
            yandexCheckStatus.hidden = false;
            yandexCheckStatus.className = 'yandex-check-status yandex-ok';
            yandexCheckStatus.textContent = '✓ OAuth подключён корректно';
          }
        } else {
          setYandexBadge(false, 'ошибка');
          if (yandexCheckStatus) {
            yandexCheckStatus.hidden = false;
            yandexCheckStatus.className = 'yandex-check-status yandex-error';
            yandexCheckStatus.textContent = '✗ ' + (data.error || 'Неизвестная ошибка');
          }
        }
      } catch (e) {
        setYandexBadge(false, 'ошибка сети');
        if (yandexCheckStatus) {
          yandexCheckStatus.hidden = false;
          yandexCheckStatus.className = 'yandex-check-status yandex-error';
          yandexCheckStatus.textContent = '✗ Ошибка сети';
        }
      } finally {
        yandexCheckBtn.disabled = false;
        yandexCheckBtn.textContent = 'Проверить OAuth';
      }
    });
  }
})();
