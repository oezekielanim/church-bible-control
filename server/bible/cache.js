'use strict';
/**
 * Bounded LRU for resolved passages (spec section 22: cache frequently used
 * scriptures).
 *
 * Keyed by `${versionId}|${reference.key(passage)}`. Local SQLite lookups are
 * already sub-millisecond, so the cache mostly earns its keep for API-backed
 * translations and for the rapid re-reads that Presentation Mode and the
 * next/previous buttons generate.
 *
 * Implemented on Map insertion order - no dependencies, O(1) get and set.
 */

class LruCache {
  constructor(max = 500) {
    this.max = Math.max(16, max);
    this.map = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(key) {
    if (!this.map.has(key)) {
      this.misses++;
      return undefined;
    }
    // Re-insert to mark as most-recently-used.
    const value = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, value);
    this.hits++;
    return value;
  }

  set(key, value) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.max) {
      this.map.delete(this.map.keys().next().value);
    }
    return value;
  }

  /** Drop every entry for one translation - used after re-import or removal. */
  invalidateVersion(versionId) {
    const prefix = `${versionId}|`;
    for (const key of this.map.keys()) {
      if (key.startsWith(prefix)) this.map.delete(key);
    }
  }

  clear() {
    this.map.clear();
  }

  stats() {
    const total = this.hits + this.misses;
    return {
      size: this.map.size,
      max: this.max,
      hits: this.hits,
      misses: this.misses,
      hitRate: total ? Number((this.hits / total).toFixed(3)) : 0,
    };
  }
}

module.exports = { LruCache };
