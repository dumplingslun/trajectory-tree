import { createHash } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { OverviewDiskCache } from '../plugin/analysis-view/lib/eval/overview/persisted-cache.mjs';

export const DISCOVERY_CACHE_SCHEMA = 'trajectory-discovery/1';

export function defaultStateDir({ env = process.env, home = homedir() } = {}) {
  return env.TRAJECTORY_TREE_HOME || join(home, '.trajectory-tree');
}

export function defaultCacheDir(options = {}) {
  return join(defaultStateDir(options), 'cache', 'discovery');
}

export function discoveryCacheVersion(salt = '') {
  return createHash('sha256').update(`${DISCOVERY_CACHE_SCHEMA}:${salt}`).digest('hex').slice(0, 24);
}

// Reuses OverviewDiskCache so cross-host metadata and derived summaries inherit
// the atomic writeFile -> rename -> prune publication contract verified by CI.
export class DiscoveryCache {
  constructor(root = defaultCacheDir(), { version = discoveryCacheVersion(), maxBytes = 32 * 1024 * 1024, maxEntries = 4096, maxEntryBytes = 4 * 1024 * 1024 } = {}) {
    this.root = root;
    this.version = version;
    this.store = new OverviewDiskCache(root, version, { maxBytes, maxEntries, maxEntryBytes });
    this.hits = 0;
    this.misses = 0;
  }

  static keyFor(host, id) {
    return `${host}:${id}`;
  }

  async get(host, id, locatorKey, revision, signal) {
    const saved = await this.store.get(DiscoveryCache.keyFor(host, id), locatorKey, revision, signal);
    if (saved && Object.hasOwn(saved, 'data')) {
      this.hits++;
      return { hit: true, value: saved.data };
    }
    this.misses++;
    return { hit: false, value: null };
  }

  put(host, id, locatorKey, revision, data, signal) {
    return this.store.put(DiscoveryCache.keyFor(host, id), locatorKey, revision, data ?? null, [], signal);
  }

  resetStats() {
    this.hits = 0;
    this.misses = 0;
  }

  stats() {
    return { root: this.root, version: this.version, hits: this.hits, misses: this.misses };
  }

  async inspectDisk() {
    try {
      const names = await readdir(this.root);
      let entries = 0;
      let bytes = 0;
      for (const name of names) {
        if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
        const info = await stat(join(this.root, name)).catch(() => null);
        if (!info) continue;
        entries++;
        bytes += info.size;
      }
      return { root: this.root, exists: true, entries, bytes };
    } catch (error) {
      if (error.code === 'ENOENT') return { root: this.root, exists: false, entries: 0, bytes: 0 };
      return { root: this.root, exists: false, entries: 0, bytes: 0, error: error.message };
    }
  }
}
