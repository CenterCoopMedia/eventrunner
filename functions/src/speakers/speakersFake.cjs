'use strict';

/**
 * TEST-ONLY in-memory Firestore fake for the speakers test files (no
 * emulator, house rule). Not a deployable module: nothing under src/
 * requires it outside *.test.cjs.
 *
 * Supports exactly what the speakers modules use, and nothing more:
 *
 *   • doc get/set (with and without { merge })/create/update/delete and
 *     getAll;
 *   • `where('field','==',v)`, `where('speakerIds','array-contains',v)`,
 *     `in`, `!=`, `>=` and `<` queries with `.limit()` and `.select()`, readable both
 *     directly and through a
 *     transaction (`tx.get(query)` — the Admin SDK affordance the atomic
 *     unlink is built on);
 *   • runTransaction, which BUFFERS its writes and applies them on commit,
 *     so a test can prove that a transaction which throws part-way (the
 *     "too many references" refusal) changed nothing;
 *   • `db.writes`, an append-only audit of every applied write, so a test
 *     can assert the projection is one-way — that nothing ever writes
 *     `speakers` from `speakers_public`.
 */

const { randomBytes } = require('node:crypto');
const { requireRaisedVersions } = require('../cms/contentVersionsFake.cjs');

function clone(value) {
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = clone(v);
    return out;
  }
  return value;
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
}

function mergeDeep(base, patch) {
  const out = isPlainObject(base) ? clone(base) : {};
  for (const [k, v] of Object.entries(patch)) {
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? mergeDeep(out[k], v) : clone(v);
  }
  return out;
}

function matches(data, filter) {
  const value = filter.field.split('.').reduce((record, field) => record?.[field], data);
  if (filter.op === 'array-contains') {
    return Array.isArray(value) && value.includes(filter.value);
  }
  // The scheduled attendee reminders resolve the announcement audience
  // (announcements/audience.cjs), which reads with `in` and `!=`.
  if (filter.op === 'in') return filter.value.includes(value);
  if (filter.op === '!=') return value !== undefined && value !== null && value !== filter.value;
  // A path prefix (the photos of a deleted speaker, projection.cjs).
  if (filter.op === '>=') return typeof value === 'string' && value >= filter.value;
  if (filter.op === '<') return typeof value === 'string' && value < filter.value;
  return value === filter.value;
}

/**
 * @param {Record<string, object>} seed map of 'collection/docId' → data
 */
function makeSpeakersDb(seed = {}) {
  /** @type {Map<string, Map<string, object>>} */
  const store = new Map();
  const writes = [];
  const reads = [];

  function colMap(name) {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name);
  }

  for (const [path, data] of Object.entries(seed)) {
    const slash = path.indexOf('/');
    colMap(path.slice(0, slash)).set(path.slice(slash + 1), clone(data));
  }

  // Per-document write count, so a transaction can tell that a document it
  // read was written before it committed, as Firestore's optimistic
  // transactions do.
  const versions = new Map();
  const versionOf = (col, id) => versions.get(`${col}/${id}`) ?? 0;

  function applyWrite(op) {
    const docs = colMap(op.col);
    versions.set(`${op.col}/${op.id}`, versionOf(op.col, op.id) + 1);
    if (op.type === 'delete') {
      docs.delete(op.id);
    } else if (op.type === 'create') {
      if (docs.has(op.id)) throw new Error(`ALREADY_EXISTS: document ${op.col}/${op.id} already exists`);
      docs.set(op.id, clone(op.data));
    } else if (op.type === 'update') {
      if (!docs.has(op.id)) throw new Error(`NOT_FOUND: no document to update: ${op.col}/${op.id}`);
      docs.set(op.id, { ...docs.get(op.id), ...clone(op.data) });
    } else if (op.merge) {
      docs.set(op.id, mergeDeep(docs.get(op.id) || {}, op.data));
    } else {
      docs.set(op.id, clone(op.data));
    }
    writes.push({ type: op.type, path: `${op.col}/${op.id}` });
  }

  function snapshot(col, id) {
    const data = colMap(col).get(id);
    const exists = data !== undefined;
    return {
      id,
      exists,
      data: () => (exists ? clone(data) : undefined),
      ref: docRef(col, id),
    };
  }

  function docRef(col, id) {
    return {
      id,
      path: `${col}/${id}`,
      _col: col,
      _kind: 'doc',
      async get() {
        reads.push(`${col}/${id}`);
        return snapshot(col, id);
      },
      async set(data, opts = {}) {
        applyWrite({ type: 'set', col, id, data, merge: opts.merge === true });
      },
      async create(data) {
        applyWrite({ type: 'create', col, id, data });
      },
      async update(data) {
        applyWrite({ type: 'update', col, id, data });
      },
      async delete() {
        applyWrite({ type: 'delete', col, id });
      },
    };
  }

  /** Comparable value for orderBy: Dates by time, everything else as-is. */
  function sortValue(v) {
    return v instanceof Date ? v.getTime() : v;
  }

  function runQuery(col, filters, limitN, order) {
    let rows = [...colMap(col).entries()]
      .filter(([, data]) => filters.every((f) => matches(data, f)));
    if (order) {
      // Rows missing the ordered field are DROPPED, as Firestore drops
      // documents without the field an orderBy names — a listing test must
      // not pass against a fake that is more forgiving than the store.
      rows = rows
        .filter(([, data]) => data?.[order.field] !== undefined && data?.[order.field] !== null)
        .sort(([, a], [, b]) => {
          const left = sortValue(a[order.field]);
          const right = sortValue(b[order.field]);
          if (left === right) return 0;
          const ascending = left < right ? -1 : 1;
          return order.direction === 'desc' ? -ascending : ascending;
        });
    }
    const snaps = rows.map(([id]) => snapshot(col, id));
    const docs = typeof limitN === 'number' ? snaps.slice(0, limitN) : snaps;
    return { docs, size: docs.length, empty: docs.length === 0 };
  }

  function query(col, filters, limitN, order = null) {
    return {
      _kind: 'query',
      _col: col,
      _filters: filters,
      _limit: limitN,
      _order: order,
      where(field, op, value) {
        return query(col, [...filters, { field, op, value }], limitN, order);
      },
      limit(n) {
        return query(col, filters, n, order);
      },
      orderBy(field, direction = 'asc') {
        return query(col, filters, limitN, { field, direction });
      },
      // A field projection returns whole documents, as `select` below.
      select() {
        return query(col, filters, limitN, order);
      },
      async get() {
        reads.push(`${col}?${filters.map((f) => `${f.field}${f.op}${f.value}`).join('&')}`);
        return runQuery(col, filters, limitN, order);
      },
    };
  }

  const db = {
    writes,
    reads,
    /** Test hook: when set, the Nth transaction attempt throws on commit. */
    failAtCommit: null,
    collection(name) {
      return {
        _kind: 'query',
        // An omitted id mirrors the Admin SDK's auto-id (admin_logs rows).
        doc: (id) => docRef(name, id === undefined ? randomBytes(10).toString('hex') : id),
        // The email core's log row (sent_emails).
        async add(data) {
          const ref = docRef(name, randomBytes(10).toString('hex'));
          await ref.set(data);
          return ref;
        },
        where: (field, op, value) => query(name, [{ field, op, value }], undefined),
        // Unfiltered collection reads — listSpeakerInvites with no speakerId
        // filter (functions/src/speakers/invites.cjs) orders and limits at
        // the collection level.
        orderBy: (field, direction) => query(name, [], undefined).orderBy(field, direction),
        get: () => query(name, [], undefined).get(),
        // A field projection (`select('sessionId', ...)`, reminderCore's
        // readiness read) returns whole documents here: the readers only
        // look at the fields they named.
        select: () => query(name, [], undefined),
      };
    },
    async getAll(...refs) {
      for (const ref of refs) reads.push(ref.path);
      return refs.map((ref) => snapshot(ref._col, ref.id));
    },
    async runTransaction(fn) {
      // A transaction whose read documents were written by another commit
      // runs again from the start, as Firestore retries a contended one.
      for (let attempt = 1; ; attempt += 1) {
        const outcome = await db._attempt(fn);
        if (outcome.committed) return outcome.result;
        if (attempt >= 5) throw new Error('ABORTED: too much contention on these documents');
      }
    },
    async _attempt(fn) {
      const ops = [];
      const seen = new Map();
      const tx = {
        async get(target) {
          if (target?._kind === 'query') return target.get();
          reads.push(target.path);
          const key = `${target._col}/${target.id}`;
          if (!seen.has(key)) seen.set(key, versionOf(target._col, target.id));
          return snapshot(target._col, target.id);
        },
        create(ref, data) {
          ops.push({ type: 'create', col: ref._col, id: ref.id, data: clone(data) });
        },
        set(ref, data, opts = {}) {
          ops.push({ type: 'set', col: ref._col, id: ref.id, data: clone(data), merge: opts.merge === true });
        },
        update(ref, data) {
          ops.push({ type: 'update', col: ref._col, id: ref.id, data: clone(data) });
        },
        delete(ref) {
          ops.push({ type: 'delete', col: ref._col, id: ref.id });
        },
      };
      // The body may throw; buffered writes are then discarded, which is
      // what makes "nothing was changed" testable.
      const result = await fn(tx);
      if (db.failAtCommit) {
        db.failAtCommit = null;
        throw new Error('injected transaction commit failure');
      }
      for (const [key, version] of seen) {
        if ((versions.get(key) ?? 0) !== version) return { committed: false };
      }
      requireRaisedVersions(ops, (col, id) => colMap(col).has(id));
      for (const op of ops) applyWrite(op);
      return { committed: true, result };
    },
    /** Test helper: raw data for one doc, or undefined. */
    read(col, id) {
      const data = colMap(col).get(id);
      return data === undefined ? undefined : clone(data);
    },
    /** Test helper: all ids in a collection. */
    ids(col) {
      return [...colMap(col).keys()];
    },
  };
  return db;
}

module.exports = { makeSpeakersDb };
