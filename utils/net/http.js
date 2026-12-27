/**
 * @file HTTP-утилиты: postForm (x-www-form-urlencoded), getJson.
 * @module utils/net/http
 */
'use strict';

const http = require('node:http');
const https = require('node:https');
const { URL } = require('node:url');

/**
 * Отправляет POST-запрос с body в формате x-www-form-urlencoded.
 * @param {string} host — хост (без протокола).
 * @param {string} path — путь запроса.
 * @param {Record<string, string>} body — объект тела.
 * @param {object} [opts] — дополнительные опции.
 * @param {string} [opts.protocol] — 'https' | 'http'.
 * @param {number} [opts.timeout] — таймаут в мс.
 * @returns {Promise<object>} распарсенный JSON-ответ.
 */
function postForm(host, path, body, opts = {}) {
  return new Promise((resolve, reject) => {
    const protocol = opts.protocol || 'https';
    const Transport = protocol === 'http' ? http : https;
    const timeout = opts.timeout || 15000;

    const postData = new URLSearchParams(body).toString();

    const req = Transport.request(
      {
        hostname: host,
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(postData),
        },
        timeout,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(new Error(`Не удалось распарсить ответ от ${host}${path}: ${e.message}`));
          }
        });
      }
    );

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Таймаут запроса к ${host}${path} (${timeout}ms)`));
    });

    req.write(postData);
    req.end();
  });
}

/**
 * Отправляет GET-запрос и ожидает JSON-ответ.
 * @param {string} host — хост (без протокола).
 * @param {string} path — путь запроса.
 * @param {string} accessToken — Bearer-токен в заголовке Authorization.
 * @param {object} [opts] — дополнительные опции.
 * @param {string} [opts.protocol] — 'https' | 'http'.
 * @param {number} [opts.timeout] — таймаут в мс.
 * @returns {Promise<object>} распарсенный JSON-ответ.
 */
function getJson(host, path, accessToken, opts = {}) {
  return new Promise((resolve, reject) => {
    const protocol = opts.protocol || 'https';
    const Transport = protocol === 'http' ? http : https;
    const timeout = opts.timeout || 15000;

    const req = Transport.request(
      {
        hostname: host,
        path,
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        timeout,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(new Error(`Не удалось распарсить ответ от ${host}${path}: ${e.message}`));
          }
        });
      }
    );

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Таймаут запроса к ${host}${path} (${timeout}ms)`));
    });

    req.end();
  });
}

module.exports = { postForm, getJson };
