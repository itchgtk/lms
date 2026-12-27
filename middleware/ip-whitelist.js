/**
 * @file Защита админки по IP: whitelist с поддержкой CIDR.
 * @module middleware/ip-whitelist
 */
'use strict';
const settings = require('../config/settings');
const { audit } = require('../utils/system/audit');
/**
 * Парсит CIDR-нотацию и возвращает {network: number, mask: number}.
 * Например: '192.168.1.0/24' → {network: 0xC0A80100, mask: 0xFFFFFF00}.
 * @param {string} cidr — CIDR-запись.
 * @returns {{network: number, mask: number}|null}
 */
function parseCidr(cidr) {
  const parts = cidr.split('/');
  if (parts.length !== 2) return null;
  const [ipStr, prefixStr] = parts;
  // Префикс — целое 0..32; дробный/пустой префикс недопустим (иначе маска шире ожидаемой).
  if (!/^\d{1,2}$/.test(prefixStr)) return null;
  const prefix = Number(prefixStr);
  if (prefix > 32) return null;
  const octets = ipStr.split('.');
  if (octets.length !== 4) return null;
  let ip = 0;
  for (let i = 0; i < 4; i++) {
    if (!/^\d{1,3}$/.test(octets[i])) return null;
    const oct = Number(octets[i]);
    if (oct > 255) return null;
    ip = (ip << 8) | oct;
  }
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  const network = (ip & mask) >>> 0;
  return { network, mask };
}
/**
 * Проверяет, входит ли IP в CIDR-подсеть.
 * @param {string} ip — IP-адрес.
 * @param {{network: number, mask: number}} cidr — CIDR.
 * @returns {boolean}
 */
function ipInCidr(ip, cidr) {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  let ipNum = 0;
  for (let i = 0; i < 4; i++) {
    if (!/^\d{1,3}$/.test(parts[i])) return false;
    const oct = Number(parts[i]);
    if (oct > 255) return false;
    ipNum = (ipNum << 8) | oct;
  }
  return (((ipNum >>> 0) & cidr.mask) >>> 0) === cidr.network;
}
/**
 * Проверяет IP-адрес по whitelist.
 * Логика:
 *   Если whitelist отключён или пустой — доступ всем.
 *   Если whitelist не пустой — только IP из списка.
 * Поддерживается:
 *   Простые IP: '192.168.1.100'
 *   CIDR: '192.168.1.0/24'
 * @param {string} ip — IP-адрес для проверки.
 * @returns {boolean} true если доступ разрешён.
 */
function checkIpWhitelist(ip) {
  if (!ip) return false;
  const enabled = settings.get('security.adminIpWhitelistEnabled');
  const whitelist = settings.get('security.adminIpWhitelist');
  if (!enabled) return true;
  if (!Array.isArray(whitelist) || whitelist.length === 0) return true;
  for (const entry of whitelist) {
    const entryStr = String(entry).trim().toLowerCase();
    if (!entryStr) continue;
    if (entryStr.includes('/')) {
      const cidr = parseCidr(entryStr);
      if (cidr && ipInCidr(ip, cidr)) return true;
    } else if (ip === entryStr) {
      return true;
    }
  }
  return false;
}
/**
 * Express-middleware: проверяет IP для admin-маршрутов.
 * Если IP не в whitelist — возвращает 404 (страница не найдена).
 * Это скрывает от атакующего сам факт существования whitelist.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
async function adminIpWhitelist(req, res, next) {
  const publicPaths = new Set(['/robots.txt', '/health', '/help', '/feedback']);
  if (publicPaths.has(req.path)) return next();
  const ip = req.clientIp || req.ip || 'unknown';
  if (!checkIpWhitelist(ip)) {
    try { await audit(req, 'admin.ip_blocked', 'ip_whitelist', null, { path: req.originalUrl }); } catch { /* ignore */ }
    return res.status(404).end();
  }
  return next();
}
module.exports = {
  parseCidr,
  ipInCidr,
  checkIpWhitelist,
  adminIpWhitelist,
};