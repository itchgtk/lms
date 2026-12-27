/**
 * @file Системное администрирование: аудит, slow-log, сессии, бэкапы.
 * @module routes/admin/system
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const router = express.Router();
const db = require('../../database');
const settings = require('../../config/settings');
const config = require('../../config');
const { checkAdmin } = require('../shared/authz');
const { handler, renderWith, audit } = require('../shared/handlers');
const { safeJoin } = require('../../utils/helpers');
const { ROLE_TABLE, loadSessionItems } = require('./sessions');
const { toCsv } = require('../../utils/data/csv');
const {
  isExtendedAuditActive, isExtendedAllActive, getActionLabel,
} = require('../../utils/system/audit');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const PAGE_SIZE = 100;
const SERVICE_NAME = 'lms';
const BACKUP_NAME_RE = /^lms-backup-[A-Za-z0-9-]+\.tar\.gz$/;

function buildAuditFilters(req) {
  const q = String(req.query.q || '').trim().slice(0, 100);
  const actorType = ['all', 'admin', 'teacher', 'student', 'anonymous'].includes(req.query.actor_type)
    ? req.query.actor_type : 'all';
  const action = String(req.query.action || '').trim().slice(0, 100);
  const period = ['all', 'today', 'week', 'month'].includes(req.query.period) ? req.query.period : 'all';
  let where = ' WHERE 1=1';
  const params = [];
  if (q) {
    const n = params.length + 1;
    where += ` AND (action ILIKE $${n} OR actor_name_snapshot ILIKE $${n} OR details::text ILIKE $${n} OR host(ip)::text ILIKE $${n})`;
    params.push(`%${q}%`);
  }
  if (actorType !== 'all') { where += ` AND actor_type = $${params.length + 1}`; params.push(actorType); }
  if (action) { where += ` AND action = $${params.length + 1}`; params.push(action); }
  if (period === 'today') where += " AND created_at >= date_trunc('day', NOW())";
  else if (period === 'week') where += " AND created_at >= NOW() - INTERVAL '7 days'";
  else if (period === 'month') where += " AND created_at >= NOW() - INTERVAL '30 days'";
  return { q, actorType, action, period, where, params };
}

router.get(
  '/admin/audit',
  checkAdmin,
  handler(async (req, res) => {
    const { q, actorType, action, period, where, params } = buildAuditFilters(req);
    const page = Math.max(1, Number(req.query.page) || 1);
    const total = Number((await db.query(`SELECT COUNT(*) AS count FROM audit_log ${where}`, params)).rows[0].count);
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const safePage = Math.min(page, pages);
    const offset = (safePage - 1) * PAGE_SIZE;
    const raw = (await db.query(
      `SELECT id, actor_type, actor_id, actor_name_snapshot AS actor_name, action, target_type, target_id, details, ip, user_agent, created_at
       FROM audit_log ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, PAGE_SIZE, offset]
    )).rows;
    const rows = raw.map((r) => {
      let details = null;
      if (r.details) { try { details = JSON.parse(r.details); } catch { details = r.details; } }
      return { ...r, details, actionLabel: getActionLabel(r.action) };
    });
    const actionList = (await db.query('SELECT DISTINCT action FROM audit_log ORDER BY action'))
      .rows.map((r) => ({ code: r.action, label: getActionLabel(r.action) }));
    const extUntil = settings.get('audit.extendedUntil');
    return renderWith(res, 'admin/system/audit', {
      title: 'Аудит',
      rows, total, page: safePage, pages, PAGE_SIZE,
      q, actorType, action, period, actionList,
      cleaned: req.query.cleaned === '1',
      cleanupCount: req.query.deleted ? Number(req.query.deleted) : null,
      extendedAuditActive: isExtendedAuditActive(),
      extendedAllActive: isExtendedAllActive(),
      extendedAuditUntilText: extUntil ? new Date(Number(extUntil)).toLocaleString('ru-RU') : null,
      auditRetentionDays: Math.max(1, Number(settings.get('audit.retentionDays')) || 1500),
    });
  })
);

router.get(
  '/admin/audit/export',
  checkAdmin,
  handler(async (req, res) => {
    const { where, params } = buildAuditFilters(req);
    const rows = (await db.query(
      `SELECT id, created_at, actor_type, actor_id, actor_name_snapshot AS actor_name, action, target_type, target_id, details, ip, user_agent
       FROM audit_log ${where} ORDER BY created_at DESC, id DESC LIMIT 10000`,
      params
    )).rows;
    const csv = toCsv(rows, [
      'id', 'created_at', 'actor_type', 'actor_id', 'actor_name',
      'action', 'target_type', 'target_id', 'details', 'ip', 'user_agent',
    ]);
    const date = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent('audit-' + date + '.csv')}`);
    return res.send(csv);
  })
);

router.post(
  '/admin/audit/cleanup',
  checkAdmin,
  handler(async (req, res) => {
    const days = Math.max(1, Number(req.body.days) || 1500);
    const r = await db.query('DELETE FROM audit_log WHERE created_at < NOW() - make_interval(days => $1)', [days]);
    await audit(req, 'audit.cleanup', 'audit', null, { days, deleted: r.rowCount });
    return res.redirect(`/admin/audit?cleaned=1&deleted=${r.rowCount}`);
  })
);

router.get(
  '/admin/slow-log',
  checkAdmin,
  handler(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 100);
    const period = ['all', 'hour', 'day', 'week'].includes(req.query.period) ? req.query.period : 'day';
    const page = Math.max(1, Number(req.query.page) || 1);
    let where = ' WHERE 1=1';
    const params = [];
    if (q) {
      const n = params.length + 1;
      where += ` AND (path ILIKE $${n} OR role ILIKE $${n} OR host(ip)::text ILIKE $${n})`;
      params.push(`%${q}%`);
    }
    if (period === 'hour') where += " AND created_at >= NOW() - INTERVAL '1 hour'";
    else if (period === 'day') where += " AND created_at >= NOW() - INTERVAL '1 day'";
    else if (period === 'week') where += " AND created_at >= NOW() - INTERVAL '7 days'";
    const total = Number((await db.query(`SELECT COUNT(*) AS c FROM slow_log ${where}`, params)).rows[0].c);
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const safePage = Math.min(page, pages);
    const offset = (safePage - 1) * PAGE_SIZE;
    const rows = (await db.query(
      `SELECT * FROM slow_log ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, PAGE_SIZE, offset]
    )).rows;
    return renderWith(res, 'admin/system/slow-log', {
      title: 'Slow-log',
      rows, total, page: safePage, pages, PAGE_SIZE,
      q, period,
      cleaned: req.query.cleaned === '1',
      cleanupCount: req.query.deleted ? Number(req.query.deleted) : null,
    });
  })
);

router.post(
  '/admin/slow-log/cleanup',
  checkAdmin,
  handler(async (req, res) => {
    const days = Math.max(1, Number(req.body.days) || 30);
    const r = await db.query('DELETE FROM slow_log WHERE created_at < NOW() - make_interval(days => $1)', [days]);
    await audit(req, 'slow_log.cleanup', 'slow_log', null, { days, deleted: r.rowCount });
    return res.redirect(`/admin/slow-log?cleaned=1&deleted=${r.rowCount}`);
  })
);

router.get(
  '/admin/sessions',
  checkAdmin,
  handler(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 100);
    const roleFilter = ['all', 'admin', 'teacher', 'student'].includes(req.query.role) ? req.query.role : 'all';
    let items = await loadSessionItems();
    if (roleFilter !== 'all') items = items.filter((i) => i.role === roleFilter);
    if (q) {
      const needle = q.toLowerCase();
      items = items.filter((i) =>
        (i.userName || '').toLowerCase().includes(needle)
        || (i.userLogin || '').toLowerCase().includes(needle));
    }
    const groups = new Map();
    for (const it of items) {
      const key = `${it.role}:${it.userId}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(it);
    }
    const grouped = Array.from(groups.values()).map((sessions) => ({
      role: sessions[0].role, userId: sessions[0].userId,
      userName: sessions[0].userName, userLogin: sessions[0].userLogin,
      sessions,
    }));
    return renderWith(res, 'admin/system/sessions', {
      title: 'Активные сессии', grouped,
      q, roleFilter,
      totalSessions: items.length, totalUsers: grouped.length,
      justDeleted: req.query.deleted === '1',
      justLoggedOut: req.query.logged_out === '1',
    });
  })
);

router.post(
  '/admin/sessions/:sid/delete',
  checkAdmin,
  handler(async (req, res) => {
    const sid = String(req.params.sid || '');
    if (!sid) return res.redirect('/admin/sessions');
    const r = await db.query('DELETE FROM sessions WHERE sid = $1', [sid]);
    if (r.rowCount) await audit(req, 'session.delete', 'session', null, { sid: sid.slice(0, 12) });
    return res.redirect('/admin/sessions?deleted=1');
  })
);

router.post(
  '/admin/sessions/user/:role/:id/logout-all',
  checkAdmin,
  handler(async (req, res) => {
    const role = String(req.params.role || '');
    const id = Number(req.params.id);
    // Имя таблицы — только из белого списка ROLE_TABLE.
    if (!Object.prototype.hasOwnProperty.call(ROLE_TABLE, role) || !Number.isSafeInteger(id) || id < 1) {
      return res.redirect('/admin/sessions');
    }
    const r = await db.query(
      `UPDATE ${ROLE_TABLE[role]} SET session_version = session_version + 1 WHERE id = $1`,
      [id]
    );
    if (r.rowCount) await audit(req, 'session.logout_all', role, id, {});
    return res.redirect('/admin/sessions?logged_out=1');
  })
);

/* ═══════════════════════════════════════════════════════════
   Логи приложения (journalctl)
   ═══════════════════════════════════════════════════════════ */
router.get(
  '/admin/system/logs',
  checkAdmin,
  handler(async (req, res) => {
    const result = { ok: false, out: '', err: '' };
    try {
      const sinceRestart = req.query.since === 'restart';
      let output;
      if (sinceRestart) {
        const show = await execFileAsync('systemctl', ['show', SERVICE_NAME, '--property=ActiveEnterTimestamp']);
        let sinceTime = null;
        for (const line of (show.stdout || '').split('\n')) {
          const m = line.match(/^ActiveEnterTimestamp=(.*)$/);
          if (m && m[1] && m[1] !== 'Thu 01 Jan 1970 00:00:00 UTC') { sinceTime = m[1]; break; }
        }
        if (sinceTime) {
          const logs = await execFileAsync('journalctl', ['-u', SERVICE_NAME, '--no-pager', '--since', sinceTime]);
          const allLines = (logs.stdout || '').split('\n');
          output = allLines.length > 500 ? allLines.slice(allLines.length - 500).join('\n') : allLines.join('\n');
        } else {
          const logs = await execFileAsync('journalctl', ['-u', SERVICE_NAME, '--no-pager', '-n', '200']);
          output = logs.stdout || '';
        }
      } else {
        const lines = Math.max(10, Math.min(2000, Number(req.query.lines) || 50));
        const logs = await execFileAsync('journalctl', ['-u', SERVICE_NAME, '--lines', String(lines), '--no-pager']);
        output = logs.stdout || '';
        result.lines = lines;
      }
      result.out = output.replace(/\x1b\[[0-9;]*m/g, '').split('\n').filter((l) => l.trim()).join('\n');
      result.sinceRestart = sinceRestart;
      result.ok = true;
    } catch (e) {
      result.error = e.message || String(e);
    }
    return res.json(result);
  })
);

router.post(
  '/admin/system/logs/clear',
  checkAdmin,
  handler(async (req, res) => {
    const result = { ok: false, output: '', error: null };
    try {
      const clear = await execFileAsync('sudo', ['-n', 'journalctl', '--rotate', '--flush']);
      result.output = clear.stdout || '';
      result.ok = true;
      result.message = 'Логи очищены.';
      await audit(req, 'system.logs.clear', 'system', null, {});
    } catch (e) {
      result.error = e.message || String(e);
      result.output += e.stdout || '';
      result.output += e.stderr || '';
    }
    return res.json(result);
  })
);

/* ═══════════════════════════════════════════════════════════
   Обновление из Git
   ═══════════════════════════════════════════════════════════ */
/** Гарантируем наличие known_hosts для gitverse.ru (иначе git падает на проверке ключа). */
async function ensureKnownHosts(result) {
  const homeDir = process.env.HOME || '/root';
  const sshDir = path.join(homeDir, '.ssh');
  const knownHosts = path.join(sshDir, 'known_hosts');
  try {
    fs.accessSync(knownHosts, fs.constants.R_OK);
    return;
  } catch { /* нет файла — создаём */ }
  try { fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 }); } catch { /* ignore */ }
  try {
    const keyscan = await execFileAsync('ssh-keyscan', ['gitverse.ru'], { timeout: 10000 });
    const key = keyscan.stdout?.trim();
    if (key) {
      fs.appendFileSync(knownHosts, key + '\n');
      fs.chmodSync(knownHosts, 0o600);
      result.output += 'SSH-ключ gitverse.ru добавлен.\n';
    }
  } catch { /* ignore — ключ может уже быть */ }
}

/** Проверяем что npm доступен в PATH. */
async function checkNpm() {
  try {
    await execFileAsync('npm', ['--version'], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

/** Определяем корректный флаг npm для production-зависимостей. */
function npmInstallFlag() {
  // --omit=dev доступен с npm 7+, --production — со старых версий
  return '--omit=dev';
}

async function updateFromBranch(branch, res, req) {
  const repoDir = config.APP_DIR || process.cwd();
  const result = { ok: false, output: '', error: null };
  try {
    // 1. Проверка npm
    const npmOk = await checkNpm();
    if (!npmOk) {
      result.error = 'npm не найден в PATH. Убедитесь что Node.js установлен и доступен.';
      await audit(req, 'system.update', 'system', null, { status: 'error', error: result.error, branch });
      return res.json(result);
    }

    // 2. Git fetch
    const fetch = await execFileAsync('git', ['fetch', 'origin'], { cwd: repoDir, timeout: 60000 });
    result.output += fetch.stdout || '';

    // 3. Git reset
    await execFileAsync('git', ['reset', '--hard', `origin/${branch}`], { cwd: repoDir });
    result.output += 'Локальные изменения отброшены.\n';

    // 4. SSH known_hosts
    await ensureKnownHosts(result);

    // 5. npm install
    const flag = npmInstallFlag();
    const install = await execFileAsync('npm', ['ci', flag], { cwd: repoDir, timeout: 120000 });
    result.output += install.stdout || '';
    result.output += 'Зависимости установлены.\n';

    result.ok = true;
    result.message = 'Обновление завершено успешно. Перезапустите сервер через "Перезапустить".';
    await audit(req, 'system.update', 'system', null, { status: 'ok', branch });
  } catch (e) {
    result.error = e.message || String(e);
    result.output += e.stdout || '';
    result.output += e.stderr || '';
    await audit(req, 'system.update', 'system', null, { status: 'error', error: result.error, branch });
  }
  return res.json(result);
}

router.post(
  '/admin/system/update',
  checkAdmin,
  handler(async (req, res) => updateFromBranch('master', res, req))
);

router.post(
  '/admin/system/update-postgresql',
  checkAdmin,
  handler(async (req, res) => updateFromBranch('PostgreSQL', res, req))
);

/* Перезапуск сервиса systemctl */
/** Отправляем SIGTERM самому себе — systemd перезапустит сервис. */
async function selfRestart() {
  const result = { ok: false, output: '', error: null };
  try {
    // Graceful shutdown — сервер обработает SIGTERM и завершится.
    // systemd (Type=notify или Type=simple) перезапустит его автоматически.
    process.send?.('SIGTERM'); // для PM2
    result.ok = true;
    result.message = 'Сервер завершает работу (systemd перезапустит автоматически).';
    result.output = 'Отправлен SIGTERM себе…';
    // Запускаем перезапуск в фоне — даём время ответить клиенту
    setImmediate(() => {
      process.kill(process.pid, 'SIGTERM');
    });
  } catch (e) {
    result.error = e.message || String(e);
  }
  return result;
}

async function restartService() {
  const result = { ok: false, output: '', error: null };
  const commands = [
    // 1. Сначала пробуем без sudo (если уже root или сервис от того же пользователя)
    () => execFileAsync('systemctl', ['restart', SERVICE_NAME]),
    // 2. Затем пробуем с sudo без пароля
    () => execFileAsync('sudo', ['-n', 'systemctl', 'restart', SERVICE_NAME]),
  ];
  let lastErr = null;
  for (const cmd of commands) {
    try {
      const restart = await cmd();
      result.output = restart.stdout || restart.stderr || '';
      result.ok = true;
      result.message = 'Сервер перезапущен.';
      return result;
    } catch (e) {
      lastErr = e;
      continue;
    }
  }
  // Все команды провалились — пробуем self-restart
  const e = lastErr;
  const exitCode = typeof e.code === 'number' ? e.code
    : (typeof e.status === 'number' ? e.status : null);
  if (exitCode === 126 || exitCode === 127) {
    // Нет sudo/systemctl — пробуем self-restart
    return await selfRestart();
  }
  // Ошибка не связана с правами — возвращаем с подсказкой
  result.error = e.message || String(e);
  result.output = (e.stdout || '') + (e.stderr || '');
  if (exitCode === 1) {
    result.error += ' (сервис не найден или не запущен)';
  } else {
    result.error += '. Попробуйте настроить sudoers или используйте self-restart.';
  }
  return result;
}

router.post(
  '/admin/system/restart',
  checkAdmin,
  handler(async (req, res) => {
    const result = await restartService();
    if (result.ok) {
      await audit(req, 'system.restart', 'system', null, { serviceName: SERVICE_NAME });
    } else {
      await audit(req, 'system.restart', 'system', null, { status: 'error', error: result.error });
    }
    return res.json(result);
  })
);

/* ═══════════════════════════════════════════════════════════
   Бэкапы
   ═══════════════════════════════════════════════════════════ */
const BACKUP_DIR = path.join(config.DATA_DIR, 'backups');
const BACKUP_RETENTION = 10;

function pruneBackups() {
  try {
    if (!fs.existsSync(BACKUP_DIR)) return;
    const files = fs.readdirSync(BACKUP_DIR)
      .filter((f) => BACKUP_NAME_RE.test(f))
      .sort((a, b) => b.localeCompare(a));
    for (let i = BACKUP_RETENTION; i < files.length; i++) {
      try { fs.unlinkSync(path.join(BACKUP_DIR, files[i])); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

/** Путь бэкапа только для имени из белого списка; иначе null. */
function backupPath(filename) {
  if (!BACKUP_NAME_RE.test(String(filename || ''))) return null;
  const filepath = safeJoin(BACKUP_DIR, filename);
  return filepath || null;
}

router.post(
  '/admin/system/backup/create',
  checkAdmin,
  handler(async (req, res) => {
    const result = { ok: false, output: '', error: null };
    let tmpDir = null;
    try {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const filename = `lms-backup-${timestamp}.tar.gz`;
      const filepath = path.join(BACKUP_DIR, filename);
      tmpDir = path.join(BACKUP_DIR, '_tmp-' + timestamp);
      fs.mkdirSync(tmpDir, { recursive: true });
      const dbDir = path.join(tmpDir, 'data');
      fs.mkdirSync(dbDir, { recursive: true });
      const dumpPath = path.join(dbDir, 'app.sql');
      const dumpArgs = config.DATABASE_URL
        ? ['-Fp', '-f', dumpPath, config.DATABASE_URL]
        : ['-h', config.PGHOST, '-p', String(config.PGPORT), '-U', config.PGUSER,
          '-d', config.PGDATABASE, '-Fp', '-f', dumpPath];
      const dumpEnv = { ...process.env };
      if (config.PGPASSWORD) dumpEnv.PGPASSWORD = config.PGPASSWORD;
      await execFileAsync('pg_dump', dumpArgs, { env: dumpEnv });
      if (fs.existsSync(config.STORAGE_DIR)) {
        fs.cpSync(config.STORAGE_DIR, path.join(dbDir, 'storage'), { recursive: true });
      }
      const envPath = path.join(config.APP_DIR, '.env');
      if (fs.existsSync(envPath)) fs.copyFileSync(envPath, path.join(tmpDir, '.env'));
      await execFileAsync('tar', ['-czf', filepath, '-C', tmpDir, '.']);
      const stat = fs.statSync(filepath);
      result.ok = true;
      result.message = `Бэкап создан: ${filename} (${(stat.size / 1024 / 1024).toFixed(2)} МБ)`;
      await audit(req, 'system.backup.create', 'system', null, { filename, size: stat.size });
      pruneBackups();
    } catch (e) {
      result.error = e.message || String(e);
      await audit(req, 'system.backup.create', 'system', null, { status: 'error', error: result.error });
    } finally {
      if (tmpDir) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
    return res.json(result);
  })
);

router.get(
  '/admin/system/backup/list',
  checkAdmin,
  handler((req, res) => {
    if (!fs.existsSync(BACKUP_DIR)) return res.json({ ok: true, backups: [] });
    const backups = fs.readdirSync(BACKUP_DIR)
      .filter((f) => BACKUP_NAME_RE.test(f))
      .map((f) => {
        const stat = fs.statSync(path.join(BACKUP_DIR, f));
        return {
          filename: f,
          size: stat.size,
          sizeMb: (stat.size / 1024 / 1024).toFixed(2),
          date: stat.mtime.toISOString(),
        };
      })
      .sort((a, b) => b.date.localeCompare(a.date));
    return res.json({ ok: true, backups });
  })
);

router.get(
  '/admin/system/backup/download/:filename',
  checkAdmin,
  handler((req, res) => {
    const filename = req.params.filename;
    const filepath = backupPath(filename);
    if (!filepath) return res.status(403).json({ error: 'Доступ запрещён' });
    if (!fs.existsSync(filepath)) return res.status(404).json({ error: 'Файл не найден' });
    return res.download(filepath, filename, (err) => {
      if (!err) return;
      console.error('[backup] download:', err.code || err.message);
      if (!res.headersSent) {
        res.status(err.code === 'ENOENT' ? 404 : 500).json({
          error: err.code === 'ENOENT' ? 'Файл не найден' : 'Не удалось отдать файл',
        });
      }
    });
  })
);

router.delete(
  '/admin/system/backup/:filename',
  checkAdmin,
  handler(async (req, res) => {
    const filename = req.params.filename;
    const filepath = backupPath(filename);
    if (!filepath) return res.status(403).json({ error: 'Доступ запрещён' });
    if (!fs.existsSync(filepath)) return res.status(404).json({ error: 'Файл не найден' });
    fs.unlinkSync(filepath);
    await audit(req, 'system.backup.delete', 'system', null, { filename });
    return res.json({ ok: true });
  })
);

module.exports = router;