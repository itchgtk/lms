/**
 * @file Обновление счётчиков в навигации.
 * @module public/js/counters
 *
 * SSE (Server-Sent Events) — основной канал push-обновлений.
 * Fallback — polling при focus/visibilitychange/pageshow.
 */
(() => {
  'use strict';
  if (!document.querySelector('[data-nav-badge-value]')) return;

  function updateBadge(name, value) {
    const el = document.querySelector(`[data-nav-badge-value="${name}"]`);
    if (!el) {
      console.warn('[counters] badge not found:', name);
      return;
    }
    const n = Number(value) || 0;
    el.textContent = String(n);
    el.style.display = n > 0 ? '' : 'none';
    console.log('[counters] updated badge:', name, '=', n);
  }

  function applyCounters(data) {
    if (!data || data.ok === false) return;
    for (const [key, value] of Object.entries(data)) {
      if (key === 'ok') continue;
      updateBadge(key, value);
    }
  }

  // ─── SSE (основной канал) ────────────────────────────────────
  // Один SSE-стрим на сессию — переиспользуется между страницами.
  // Это предотвращает исчерпание лимита сокетов браузера (6 сокетов/origin в HTTP/1.1).
  let sse = null;
  let sseConnected = false;

  function connectSse() {
    // SSE отключён: держит сокет на страницу, а HTTP/1.1 даёт только 6 на домен.
    const SSE_ENABLED = false;
    if (!SSE_ENABLED) return false;
    if (typeof EventSource === 'undefined') return false;
    // Уже есть активный SSE — переиспользуем
    if (sse) return sseConnected;

    sse = new EventSource('/api/counters/stream');

    sse.addEventListener('open', () => { sseConnected = true; });

    sse.onmessage = (e) => {
      try { applyCounters(JSON.parse(e.data)); } catch { /* ignore */ }
    };

    sse.onerror = () => {
      sseConnected = false;
      sse.close();
      sse = null;
    };

    return true;
  }

  // Подключаем SSE только на первой загрузке страницы.
  // При навигации SSE остаётся открытым и переиспользуется.
  if (!sse) {
    if (connectSse()) {
      // SSE подключился — ждём push-уведомления.
      // Если пользователь переключил вкладку и вернулся — SSE
      // автоматически переподключится (EventSource reconnect).
    } else {
      // Браузер не поддерживает EventSource — fallback
      startFallback();
    }
  }

  // ─── Fallback polling ────────────────────────────────────────
  let isFetching = false;
  let pendingRefresh = false;

  async function doFetch() {
    isFetching = true;
    try {
      const res = await fetch('/api/counters', {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!res.ok) {
        if (res.status !== 401) console.warn('[counters] HTTP', res.status);
        return;
      }
      const data = await res.json();
      console.log('[counters] fetched:', data);
      applyCounters(data);
    } catch (e) {
      console.warn('[counters] fetch failed:', e.message);
    } finally {
      isFetching = false;
      if (pendingRefresh) {
        pendingRefresh = false;
        doFetch();
      }
    }
  }

  function refresh() {
    if (isFetching) { pendingRefresh = true; return; }
    doFetch();
  }

  window.refreshCounters = refresh;

  function startFallback() {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => setTimeout(refresh, 50), { once: true });
    } else {
      setTimeout(refresh, 50);
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refresh();
    });
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) refresh();
    });
    // SPA-навигация: при переходах назад/вперёд.
    window.addEventListener('popstate', () => setTimeout(refresh, 100));
  }
})();
