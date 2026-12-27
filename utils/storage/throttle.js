/**
 * @file Ограничение скорости загрузки (files.uploadRateLimitMbps).
 * @module utils/storage/throttle
 */
'use strict';
const { Transform, PassThrough } = require('node:stream');

const MBPS_TO_BPS = (1024 * 1024) / 8;

/**
 * Token bucket: копим «разрешение» до 1 секунды трафика, при нехватке ждём.
 * Разрешение может уходить в минус — иначе чанк больше секундного лимита
 * не прошёл бы никогда.
 */
class ThrottleStream extends Transform {
  constructor(bytesPerSecond) {
    super();
    this.bps = bytesPerSecond;
    this.allowance = bytesPerSecond;
    this.last = Date.now();
    this.timer = null;
    this.pendingChunk = null;
    this.pendingCb = null;
  }

  _transform(chunk, enc, cb) {
    this.pendingChunk = chunk;
    this.pendingCb = cb;
    this._tryFlush();
  }

  _refill() {
    const now = Date.now();
    this.allowance += ((now - this.last) / 1000) * this.bps;
    this.last = now;
    if (this.allowance > this.bps) this.allowance = this.bps;
  }

  _tryFlush() {
    if (!this.pendingChunk) return;
    this._refill();
    const need = this.pendingChunk.length;
    if (this.allowance >= need) {
      this.allowance -= need;
      this._emitPending();
      return;
    }
    const waitMs = Math.max(1, Math.ceil(((need - this.allowance) / this.bps) * 1000));
    this.timer = setTimeout(() => {
      this.timer = null;
      this._refill();
      this.allowance -= need;
      this._emitPending();
    }, waitMs);
    // Таймер не должен удерживать процесс при остановке приложения.
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  _emitPending() {
    const chunk = this.pendingChunk;
    const cb = this.pendingCb;
    this.pendingChunk = null;
    this.pendingCb = null;
    if (cb) cb(null, chunk);
  }

  _destroy(err, cb) {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.pendingChunk = null;
    this.pendingCb = null;
    cb(err);
  }
}

/**
 * @param {number} mbps 0 или невалидное — без ограничения.
 * @returns {import('node:stream').Duplex}
 */
function createThrottle(mbps) {
  const n = Number(mbps);
  if (!Number.isFinite(n) || n <= 0) return new PassThrough();
  return new ThrottleStream(n * MBPS_TO_BPS);
}

module.exports = { createThrottle, ThrottleStream };