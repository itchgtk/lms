/**
 * @file Установка res.locals для всех EJS-шаблонов.
 * @module middleware/view-locals
 * Архитектура:
 * Счётчики, встречи, telemost хранятся в сессии (req.session).
 * Вычисляются при входе и при действиях пользователя.
 * Middleware читает из сессии; при отсутствии счётчиков — fallback через stored function.
 */
'use strict';
const { WORK_STATUSES } = require('../utils/data/statuses');
const { renderText } = require('../utils/data/linkify');
const { getPasswordRequirements } = require('../utils/security/password-policy');
const MENUS = require('../config/nav');
const filesPolicy = require('../config/files');
const settings = require('../config/settings');
const db = require('../database');
const path = require('path');
const fs = require('fs');
let _howData = null;
try {
  const jsonPath = path.join(__dirname, '..', 'views', 'shared', 'how-to-work.json');
  _howData = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
} catch { /* ignore */ }

async function viewLocals(req, res, next) {
  res.locals.req = req;
  res.locals.WORK_STATUSES = WORK_STATUSES;
  res.locals.college = req.app.locals.college;
  res.locals.session = req.session;
  res.locals.demoMode = req.app.locals.demoMode;
  res.locals.demoUsers = req.app.locals.demoUsers;
  res.locals.demoTeacherLogin = req.app.locals.demoTeacherLogin;
  res.locals.demoStudentLogin = req.app.locals.demoStudentLogin;
  res.locals.registrationEnabled = req.app.locals.registrationEnabled;
  res.locals.yandexOAuthEnabled = req.app.locals.yandexOAuthEnabled;
  res.locals.renderText = renderText;
  res.locals.passwordRequirements = getPasswordRequirements();
  res.locals.adminPasswordRequirements = getPasswordRequirements({ level: req.app.locals.adminPasswordLevel });
  res.locals.passwordMinLength = res.locals.passwordRequirements[0]?.text || '';
  res.locals.filesPolicy = filesPolicy;
  res.locals.ACCEPT_UPLOAD = filesPolicy.ACCEPT_UPLOAD;
  res.locals.ACCEPT_IMAGE = filesPolicy.ACCEPT_IMAGE;
  res.locals.MAX_FILE_SIZE_MB = filesPolicy.MAX_FILE_SIZE_MB;
  res.locals.MAX_FILES_PER_UPLOAD = filesPolicy.MAX_FILES_PER_UPLOAD;
  res.locals.HINT_UPLOAD =
    `До ${filesPolicy.MAX_FILES_PER_UPLOAD} файлов, каждый до ${filesPolicy.MAX_FILE_SIZE_MB} МБ. ` +
    `Форматы: ${filesPolicy.formatExtList(filesPolicy.UPLOAD_EXTENSIONS)}.`;
  res.locals.HINT_IMAGE =
    `Один файл до ${filesPolicy.MAX_FILE_SIZE_MB} МБ. ` +
    `Форматы: ${filesPolicy.formatExtList(filesPolicy.IMAGE_EXTENSIONS)}.`;
  res.locals.filesClient = {
    maxFileSizeMb: filesPolicy.MAX_FILE_SIZE_MB,
    maxFilesPerUpload: filesPolicy.MAX_FILES_PER_UPLOAD,
    acceptUpload: filesPolicy.ACCEPT_UPLOAD,
    acceptImage: filesPolicy.ACCEPT_IMAGE,
    previewableExts: filesPolicy.PREVIEWABLE_EXTENSIONS.map((e) => e.slice(1)),
  };
  res.locals.quillConfig = {
    toolbarGroups: settings.get('quill.toolbarGroups') || [],
    tableEnabled: settings.get('quill.tableEnabled') !== false,
  };
  const role = req.session?.adminId ? 'admin'
    : req.session?.teacherId ? 'teacher'
    : req.session?.studentId ? 'student'
    : 'guest';
  let counters = req.session._counters;
  if (!counters) {
    if (req.session?.studentId || req.session?.teacherId || req.session?.adminId) {
      const userId = req.session.studentId || req.session.teacherId || req.session.adminId;
      const userRole = req.session.studentId ? 'student' : req.session.teacherId ? 'teacher' : 'admin';
      try {
        const { rows } = await db.query('SELECT * FROM get_user_counters($1, $2)', [userId, userRole]);
        const r = rows?.[0];
        if (r) {
          counters = {
            inboxCount: Number(r.inbox_count || 0),
            supportUnreadCount: Number(r.support_unread_count || 0),
            groupChatUnread: Number(r.group_chat_unread || 0),
            announcementsUnread: Number(r.announcements_unread || 0),
            pendingApprovals: Number(r.pending_approvals || 0),
          };
        }
      } catch (e) {
        console.error('[view-locals] fallback query error:', e.message);
      }
    }
    if (!counters) {
      counters = { inboxCount: 0, supportUnreadCount: 0, groupChatUnread: 0, announcementsUnread: 0, pendingApprovals: 0 };
    }
  }
  const meetingsCount = req.session._meetingsCount || 0;
  const telemostVisible = req.session._telemostVisible ?? false;
  res.locals.inboxCount = counters.inboxCount;
  res.locals.supportUnreadCount = counters.supportUnreadCount;
  res.locals.groupChatUnread = counters.groupChatUnread;
  res.locals.announcementsUnread = counters.announcementsUnread;
  res.locals.pendingApprovals = counters.pendingApprovals;
  res.locals._counters = counters;
  res.locals.meetingsCount = meetingsCount;
  res.locals.telemostVisible = telemostVisible;
  res.locals.currentPath = req.path;
  res.locals._howData = _howData;
  res.locals.clientIp = req.clientIp || req.ip || 'unknown';
  res.locals.seoHost = req.get('host') || '';
  res.locals.seoProtocol = req.protocol || 'http';
  res.locals.seoCanonical = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
  res.locals.seoOgUrl = res.locals.seoCanonical;
  res.locals.seoOgImage = `${req.protocol}://${req.get('host')}/img/college-logo.svg`;
  const menuDef = (MENUS[role] || MENUS.guest).filter((item) => {
    if (item.adminOnly && req.app.locals.isProduction) return false;
    if (item.registrationOnly && !req.app.locals.registrationEnabled) return false;
    if (item.href === '/meetings' && !settings.get('telemost.enabled')) return false;
    if (item.href === '/my-meetings' && !settings.get('telemost.enabled')) return false;
    return true;
  });
  res.locals.navItems = menuDef.map((item) => {
    if (!item.badge) return item;
    return { ...item, badgeValue: counters[item.badge] || 0 };
  });
  const activeMenuItem = menuDef.find((item) => {
    if (!item || !item.href) return false;
    if (item.exact) return req.path === item.href;
    if (item.href === '/') return req.path === '/';
    return req.path === item.href || req.path.startsWith(item.href + '/');
  });
  res.locals.defaultTopBarTitle = (activeMenuItem && activeMenuItem.label) || '';
  next();
}
module.exports = viewLocals;