/**
 * @file TTL-кэш с ограничением размера и статистикой.
 * @module utils/system/cache
 */
'use strict';

const registry = new Map();

class TtlCache {
  constructor(name, { ttlMs = 5000, max = 1000 } = {}) {
    this.name = name;
    this.ttlMs = Math.max(1, Number(ttlMs) || 5000);
    this.max = Math.max(1, Number(max) || 1000);
    this.map = new Map();
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }

  get(key) {
    const e = this.map.get(key);
    if (!e) { this.misses++; return undefined; }
    if (Date.now() >= e.expires) {
      this.map.delete(key);
      this.misses++;
      this.evictions++;
      return undefined;
    }
    this.hits++;
    return e.value;
  }

  set(key, value) {
    // Ограничение размера: вытесняем самую старую запись (FIFO).
    if (!this.map.has(key) && this.map.size >= this.max) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
      this.evictions++;
    }
    this.map.set(key, { value, expires: Date.now() + this.ttlMs });
    return value;
  }

  delete(key) { return this.map.delete(key); }
  clear() { this.map.clear(); }

  stats() {
    const total = this.hits + this.misses;
    return {
      name: this.name,
      size: this.map.size,
      max: this.max,
      ttlMs: this.ttlMs,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      hitRate: total > 0 ? Number((this.hits / total).toFixed(3)) : 0,
    };
  }
}

function createCache(name, options) {
  const existing = registry.get(name);
  if (existing) return existing;
  const cache = new TtlCache(name, options);
  registry.set(name, cache);
  return cache;
}

function allStats() {
  return [...registry.values()].map((c) => c.stats());
}

module.exports = { TtlCache, createCache, allStats };