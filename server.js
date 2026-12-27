/**
 * @file Точка входа: инициализация БД, HTTP-сервер, корректное завершение.
 * @module server
 */
'use strict';

const config = require('./config');
const db = require('./database');
const { startSessionCleanup } = require('./middleware/session-store');

const SHUTDOWN_TIMEOUT_MS = 15000;
const FORCE_CLOSE_MS = 5000;

async function main() {
  // Схема, настройки, первый админ, демо-данные, ротации, LISTEN.
  await db.init();
  startSessionCleanup(db);

  // app читаем ПОСЛЕ init: cookie.secure и maxAge берутся из настроек в БД.
  const app = require('./app');
  const server = app.listen(config.PORT, config.HOST, () => {
    console.log(`[server] http://${config.HOST}:${config.PORT} (${config.IS_PRODUCTION ? 'production' : 'development'})`);
  });
  // За nginx: keep-alive сервера должен переживать таймаут прокси.
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.requestTimeout = 0;

  let shuttingDown = false;
  async function shutdown(reason) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] завершение (${reason})…`);
    const guard = setTimeout(() => {
      console.error('[server] завершение по таймауту');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    guard.unref();

    try {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeIdleConnections?.();
        // SSE-стримы держат соединение — через паузу рвём принудительно.
        setTimeout(() => server.closeAllConnections?.(), FORCE_CLOSE_MS).unref();
      });
      // Порядок из §5: сначала LISTEN-клиент, иначе pool.end() ждёт вечно.
      if (typeof db.stopCountersListener === 'function') await db.stopCountersListener();
      await db.end();
      clearTimeout(guard);
      console.log('[server] остановлен');
      process.exit(0);
    } catch (e) {
      console.error('[server] ошибка завершения:', e.message);
      process.exit(1);
    }
  }

  process.on('SIGTERM', () => { shutdown('SIGTERM'); });
  process.on('SIGINT', () => { shutdown('SIGINT'); });
  process.on('unhandledRejection', (e) => {
    console.error('[server] unhandledRejection:', e);
  });
  process.on('uncaughtException', (e) => {
    console.error('[server] uncaughtException:', e);
    shutdown('uncaughtException');
  });
}

main().catch((e) => {
  console.error('[server] не удалось запуститься:', e);
  process.exit(1);
});