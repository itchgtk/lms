/**
 * @file Yandex OAuth 2.0 для преподавателей.
 * @module routes/auth/yandex
 */
'use strict';
const express = require('express');
const router = express.Router();
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const db = require('../../database');
const config = require('../../config');
const {
  getAuthorizeUrl,
  exchangeCode,
  getUserInfo,
  normalizeUser,
  checkOrganization,
} = require('../../services/yandex-oauth');
const { generateRandomPassword } = require('../../utils/security/random-password');
const { encryptToken } = require('../../utils/security/token-crypto');
const { audit } = require('../../utils/system/audit');
const { regenerateSession, saveSession } = require('./index');
const { cacheAllSessionData } = require('../../utils/system/session-counters');

const LOG = '[yandex-auth-route]';

const TEACHER_FIELDS = 'u.id, u.full_name AS name, u.login, u.status, u.deleted_at, u.session_version, u.must_change_password, tp.yandex_id';

/* ═══════════════════════════════════════════════════════════
   Проверка: включён ли Yandex OAuth
   ═══════════════════════════════════════════════════════════ */
function requireYandexOAuth(req, res, next) {
  if (!config.YANDEX_OAUTH_ENABLED) {
    return res.status(403).json({
      error: 'oauth_disabled',
      message: 'Авторизация через Яндекс не настроена.',
    });
  }
  if (!config.YANDEX_OAUTH_CLIENT_ID
    || !config.YANDEX_OAUTH_CLIENT_SECRET
    || !config.YANDEX_OAUTH_REDIRECT_URI) {
    return res.status(500).json({
      error: 'oauth_config_error',
      message: 'Авторизация через Яндекс включена, но не настроена. '
        + 'Укажите YANDEX_OAUTH_CLIENT_ID, YANDEX_OAUTH_CLIENT_SECRET и '
        + 'YANDEX_OAUTH_REDIRECT_URI в .env либо в настройках админки '
        + '(/admin/settings → Yandex OAuth 2.0) и перезапустите сервер.',
    });
  }
  next();
}

/* ═══════════════════════════════════════════════════════════
   GET /auth/yandex/start
   Генерирует state, сохраняет в сессию, редиректит на Yandex.
   ═══════════════════════════════════════════════════════════ */
router.get(
  '/auth/yandex/start',
  requireYandexOAuth,
  (req, res, next) => {
    const state = crypto.randomBytes(32).toString('hex');
    req.session.yandexState = state;
    req.session.yandexStateExpiry = Date.now() + 30 * 60 * 1000; // 30 минут
    const url = getAuthorizeUrl({
      clientId: config.YANDEX_OAUTH_CLIENT_ID,
      redirectUri: config.YANDEX_OAUTH_REDIRECT_URI,
    });
    const parsed = new URL(url);
    parsed.searchParams.set('state', state);
    // Явный save перед редиректом — state должен быть в БД до ухода на Яндекс.
    return req.session.save((err) => {
      if (err) return next(err);
      return res.redirect(parsed.toString());
    });
  }
);

/* ═══════════════════════════════════════════════════════════
   GET /auth/yandex/callback
   Яндекс делает GET-редирект с code и state в query params.
   ═══════════════════════════════════════════════════════════ */
router.get(
  '/auth/yandex/callback',
  requireYandexOAuth,
  async (req, res) => {
    // ─── Rate limit (вручную, JSON-ответы — синхронные) ─────
    const MAX = 10;
        const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
    const key = `act:yandex_oauth:${ip}`;
    const now = Date.now();
    let row = (await db.query(
      'SELECT counter, blocked_until FROM rate_limits WHERE key = $1', [key]
    )).rows[0];
    if (row && row.blocked_until && new Date(row.blocked_until).getTime() > now) {
      const wait = Math.ceil((new Date(row.blocked_until).getTime() - now) / 1000);
      return res.status(429).json({
        error: 'rate_limited',
        message: `Too many requests. Retry in ${wait} seconds.`,
      });
    }
    row = (await db.query(
      `INSERT INTO rate_limits (key, counter, window_started_at, last_attempt_at, blocked_until)
       VALUES ($1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, NULL)
       ON CONFLICT (key) DO UPDATE SET
         counter = CASE WHEN rate_limits.window_started_at <= CURRENT_TIMESTAMP - INTERVAL '1 minute'
                        THEN 1 ELSE rate_limits.counter + 1 END,
         window_started_at = CASE WHEN rate_limits.window_started_at <= CURRENT_TIMESTAMP - INTERVAL '1 minute'
                                  THEN CURRENT_TIMESTAMP ELSE rate_limits.window_started_at END,
         last_attempt_at = CURRENT_TIMESTAMP,
         blocked_until = CASE WHEN
           (CASE WHEN rate_limits.window_started_at <= CURRENT_TIMESTAMP - INTERVAL '1 minute'
                 THEN 1 ELSE rate_limits.counter + 1 END) >= $2
           THEN CURRENT_TIMESTAMP + INTERVAL '5 minutes' ELSE NULL END
       RETURNING counter, blocked_until`, [key, MAX]
    )).rows[0];
    if (row.blocked_until) {
      return res.status(429).json({
        error: 'rate_limited',
        message: 'Too many requests. Retry in five minutes.',
      });
    }

    const code = String(req.query.code || '').trim();
    const state = String(req.query.state || '').trim();
    if (!code) {
      return res.status(400).json({
        error: 'missing_code',
        message: 'Отсутствует код авторизации.',
      });
    }

    // ─── Верификация state ───────────────────────────────────
    const savedState = req.session?.yandexState;
    const stateExpiry = req.session?.yandexStateExpiry;
    if (!savedState || !stateExpiry) {
      return res.status(400).json({
        error: 'session_expired',
        message: 'Сессия истекла. Попробуйте войти через Яндекс снова.',
      });
    }
    if (Date.now() > stateExpiry) {
      req.session.yandexState = null;
      req.session.yandexStateExpiry = null;
      return res.status(400).json({
        error: 'state_expired',
        message: 'Сессия истекла. Попробуйте войти через Яндекс снова.',
      });
    }
    if (state !== savedState) {
      return res.status(400).json({
        error: 'invalid_state',
        message: 'Неверный параметр state. Попробуйте войти снова.',
      });
    }
    // Очищаем state
    req.session.yandexState = null;
    req.session.yandexStateExpiry = null;

    // ─── Обмен кода на токен ─────────────────────────────────
    let token;
    try {
      token = await exchangeCode(
        {
          clientId: config.YANDEX_OAUTH_CLIENT_ID,
          clientSecret: config.YANDEX_OAUTH_CLIENT_SECRET,
        },
        code
      );
    } catch (e) {
      console.error(`${LOG} callback: ОШИБКА обмена кода:`, e.message);
      return res.status(400).json({
        error: 'token_exchange_failed',
        message: 'Не удалось получить токен от Яндекс. Попробуйте снова.',
      });
    }

    // ─── Получение данных пользователя ───────────────────────
    let yandexUser;
    try {
      yandexUser = await getUserInfo(token.access_token);
    const user = normalizeUser(yandexUser);
    // Яндекс не передаёт middleName — извлекаем из displayName: "Имя Отчество Фамилия"
    if (!user.middleName) {
      const dnParts = String(user.displayName || '').split(/\s+/).filter(Boolean);
      if (dnParts.length >= 3) {
        user.middleName = dnParts[1]; // второе слово — отчество
      }
    }
    } catch (e) {
      console.error(`${LOG} callback: ОШИБКА получения данных пользователя:`, e.message);
      return res.status(500).json({
        error: 'user_info_failed',
        message: 'Не удалось получить данные пользователя.',
      });
    }
    const user = normalizeUser(yandexUser);

    // ─── Проверка: email обязателен для логина ──────────────
    if (!user.email) {
      console.warn(LOG, 'Email не получен');
      return res.status(400).json({
        error: 'no_email',
        message: 'Яндекс не предоставил email. Разрешите доступ к email в настройках Яндекс ID и попробуйте снова.',
      });
    }
    const email = String(user.email).toLowerCase();

    // ─── Ограничение по домену ──────────────────────────────
    const ALLOWED_DOMAIN = String(config.YANDEX_OAUTH_ALLOWED_DOMAIN || '').toLowerCase();
    if (ALLOWED_DOMAIN && email.split('@').pop() !== ALLOWED_DOMAIN) {
      console.warn(LOG, 'ОТКАЗ: домен не разрешён, email:', email);
      return res.status(403).json({
        error: 'domain_restricted',
        message: `Авторизация через Яндекс доступна только для email на домене @${ALLOWED_DOMAIN}.`,
      });
    }

    // ─── Проверка принадлежности к организации Yandex 360 ────
    const ORG_ID = String(config.YANDEX_OAUTH_ORG_ID || '').trim();
    if (ORG_ID) {
      const isInOrg = await checkOrganization(token.access_token, ORG_ID);
      if (!isInOrg) {
        console.warn(LOG, 'ОТКАЗ: пользователь не состоит в организации Yandex 360');
        return res.status(403).json({
          error: 'org_required',
          message: 'Для доступа к системе необходимо состоять в организации Yandex 360.',
        });
      }
    }

    // ─── Поиск или создание преподавателя ────────────────────
    // Асимметричная проверка id ↔ email:
    //   id найден, email совпал      → Вход
    //   id найден, email изменился   → Вход + запрос на подтверждение
    //   id не найден, email совпал   → ОТКАЗ (чужой аккаунт)
    //   id не найден, email новый    → Регистрация
    let teacher;
    let emailMismatch = false;
    try {
      // 1. Ищем по yandex_id (уникальный, стабилен навсегда)
      teacher = (await db.query(
        `SELECT ${TEACHER_FIELDS} FROM users u
         JOIN teachers t ON t.user_id = u.id
         JOIN teacher_profiles tp ON tp.teacher_id = t.user_id
         WHERE tp.yandex_id = $1 AND u.role = 'teacher' AND u.deleted_at IS NULL`,
        [user.yandexId]
      )).rows[0];

      if (teacher) {
        // Всегда обновляем ФИО — вдруг пользователь поменял в Яндекс ID.
        const dnParts = String(user.displayName || '').split(/\s+/).filter(Boolean);
        const lastName = user.lastName || dnParts[dnParts.length - 1] || '';
        const firstName = user.firstName || dnParts[0] || '';
        const middleName = user.middleName || (dnParts.length >= 3 ? dnParts[1] : '');
        if (lastName || firstName || middleName) {
          await db.query(
            `UPDATE users SET last_name = $1, first_name = $2, middle_name = $3
             WHERE id = $4`,
            [lastName, firstName, middleName, teacher.id]
          );
        }
        if (String(teacher.login || '').toLowerCase() !== email) {
          // Email изменился — легитимная смена почты в Яндекс ID.
          emailMismatch = true;
        }
      } else {
        // 2. Ищем по email (login)
        teacher = (await db.query(
          `SELECT ${TEACHER_FIELDS} FROM users u
           JOIN teachers t ON t.user_id = u.id
           JOIN teacher_profiles tp ON tp.teacher_id = t.user_id
           WHERE lower(u.login) = lower($1) AND u.role = 'teacher' AND u.deleted_at IS NULL`,
          [email]
        )).rows[0];
        if (teacher) {
          if (teacher.yandex_id) {
            // Аккаунт уже привязан к другому Яндекс ID — возможная попытка перехвата.
            console.warn(LOG, 'ОТКАЗ: email совпадает с чужим аккаунтом, yandex_id:', teacher.yandex_id);
            return res.status(403).json({
              error: 'email_conflict',
              message: 'Этот email уже привязан к другому Яндекс-аккаунту. '
                + 'Войдите через правильный аккаунт или обратитесь к администратору.',
            });
          }
          // Аккаунт без yandex_id — легитимная привязка нового Яндекс-аккаунта
          await db.query(
            'UPDATE teacher_profiles SET yandex_id = $1, yandex_login = $2 WHERE teacher_id = $3',
            [user.yandexId, user.authHost || null, teacher.id]
          );
          // Обновляем full_name из displayName/realName, если они есть.
          const displayName = String(user.displayName || '').trim();
          const realName = String(user.realName || '').trim();
          const fullName = realName || displayName || '';
          if (fullName) {
            await db.query('UPDATE users SET full_name = $1 WHERE id = $2', [fullName, teacher.id]);
          }
          teacher = { ...teacher, yandex_id: user.yandexId };
        }
      }

      // 3. Если всё ещё не найден — создаём нового (токены пишем сразу, одним INSERT)
      if (!teacher) {
        const passwordHash = await bcrypt.hash(generateRandomPassword(20), 12);
        // displayName: "Имя Отчество Фамилия" или "Имя Фамилия"
        const dnParts = String(user.displayName || '').split(/\s+/).filter(Boolean);
        const lastName = user.lastName || dnParts[dnParts.length - 1] || '';
        const firstName = user.firstName || dnParts[0] || '';
        const middleName = user.middleName || (dnParts.length >= 3 ? dnParts[1] : '');
        console.log(LOG, 'ФИО распарсено: lastName=', lastName, 'firstName=', firstName, 'middleName=', middleName, 'displayName=', user.displayName);
        const teacherId = await db.transaction(async (client) => {
          const userRow = await client.query(
            `INSERT INTO users (role, login, password_hash, last_name, first_name, middle_name, status)
             VALUES ('teacher', $1, $2, $3, $4, $5, 'active') RETURNING id`,
            [email, passwordHash, lastName, firstName, middleName]
          );
          const id = Number(userRow.rows[0].id);
          await client.query('INSERT INTO teachers (user_id) VALUES ($1)', [id]);
          await client.query(
            `INSERT INTO teacher_profiles
               (teacher_id, yandex_id, yandex_login, yandex_access_token_encrypted, yandex_refresh_token_encrypted)
             VALUES ($1, $2, $3, $4, $5)`,
            [id, user.yandexId, user.authHost || null, encryptToken(token.access_token), encryptToken(token.refresh_token || '')]
          );
          return id;
        });
        teacher = (await db.query(
          `SELECT ${TEACHER_FIELDS} FROM users u
           JOIN teachers t ON t.user_id = u.id
           JOIN teacher_profiles tp ON tp.teacher_id = t.user_id WHERE u.id = $1`, [teacherId]
        )).rows[0];
      } else if (emailMismatch) {
        // Email изменился — обновляем и требуем подтверждение.
        // session_version берём из RETURNING: иначе сессия сразу развалится на проверке версии.
        const upd = await db.query(
          `UPDATE users SET login = $1, must_change_password = true, session_version = session_version + 1
           WHERE id = $2 RETURNING session_version`, [email, teacher.id]
        );
        await db.query(
          'UPDATE teacher_profiles SET yandex_access_token_encrypted = $1, yandex_refresh_token_encrypted = $2 WHERE teacher_id = $3',
          [encryptToken(token.access_token), encryptToken(token.refresh_token || ''), teacher.id]
        );
        teacher = {
          ...teacher, login: email, must_change_password: true,
          session_version: upd.rows[0].session_version,
        };
      } else {
        // Обновляем токены при каждом входе
        await db.query(
          'UPDATE teacher_profiles SET yandex_access_token_encrypted = $1, yandex_refresh_token_encrypted = $2 WHERE teacher_id = $3',
          [encryptToken(token.access_token), encryptToken(token.refresh_token || ''), teacher.id]
        );
      }
    } catch (e) {
      console.error(LOG, 'Ошибка работы с БД:', e.message);
      return res.status(500).json({
        error: 'db_error',
        message: 'Внутренняя ошибка сервера.',
      });
    }

    // ─── Проверка статуса преподавателя ──────────────────────
    if (teacher.deleted_at) {
      console.warn(LOG, 'преподаватель заблокирован: teacher_id:', teacher.id);
      return res.status(403).json({
        error: 'account_blocked',
        message: 'Учётная запись заблокирована. Обратитесь к администратору.',
      });
    }
    if (teacher.status !== 'active') {
      console.warn(LOG, 'преподаватель завершён: teacher_id:', teacher.id, 'status:', teacher.status);
      return res.status(403).json({
        error: 'account_finished',
        message: 'Учётная запись завершена. Обратитесь к администратору.',
      });
    }

    // ─── Вход в систему ──────────────────────────────────────
    // Регенерируем сессию — предотвращение session fixation.
    await regenerateSession(req);
    req.session.teacherId = teacher.id;
    req.session.teacherName = teacher.name;
    req.session.sessionVersion = teacher.session_version;
    // Кэшируем данные ДО save, чтобы они сохранились в сессию.
    await cacheAllSessionData(req.session);
    await saveSession(req);
    await audit(req, 'auth.login', 'teacher', teacher.id, { yandex_id: user.yandexId });
    return res.redirect('/my-groups');
  }
);

module.exports = router;