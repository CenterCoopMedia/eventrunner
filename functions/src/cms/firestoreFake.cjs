'use strict';

/**
 * TEST-ONLY in-memory Firestore fake for the cms test files (no emulator,
 * house rule). Not a deployable module: nothing under src/ requires it
 * outside *.test.cjs, and the test glob (`src/(asterisks)/*.test.cjs`) does
 * not execute it directly.
 *
 * Supports exactly what the cms modules use — doc get/set/update/delete,
 * create (fails ALREADY_EXISTS like the Admin SDK), `==` and `<` queries with
 * orderBy/limit/startAfter, `count()` aggregates on a query or a whole
 * collection (admin/eventStats.cjs), top-level field projections for
 * queries and getAll, batches with per-update
 * { lastUpdateTime } preconditions (snapshots expose a monotonically
 * bumped `updateTime`; a stale precondition fails the whole batch with
 * FAILED_PRECONDITION, applying nothing, like real Firestore) — plus
 * two affordances the publish tests need:
 *
 *   db.writes      — an append-only audit of every applied write
 *                    ({ type, path }), so a test can assert that editing
 *                    NEVER touched a live collection.
 *   db.failAtCommit — 1-indexed batch-commit counter; that commit throws
 *                    (applying nothing — batches are atomic) and the
 *                    trigger clears, so a re-run succeeds. Doc-level
 *                    set/update/delete do not count.
 */

const { randomBytes } = require('node:crypto');
const { requireRaisedVersions } = require('./contentVersionsFake.cjs');
const { Filter } = require('firebase-admin/firestore');
const { indexes: declaredIndexes } = require('../../../firestore.indexes.json');

/** Structured clone that keeps Date instances as Dates. */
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

/** Firestore-style deep merge: maps merge, everything else replaces. */
function mergeDeep(base, patch) {
  const out = isPlainObject(base) ? clone(base) : {};
  for (const [k, v] of Object.entries(patch)) {
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? mergeDeep(out[k], v) : clone(v);
  }
  return out;
}

/**
 * Resolve a Firestore field path against a document's data. Dotted paths
 * are how real queries address a nested map field (`publisher.status`),
 * and the maintenance sweep's queries use them, so the fake must too.
 */
function readPath(data, field) {
  if (!field.includes('.')) return data?.[field];
  return field.split('.').reduce((value, key) => (
    value && typeof value === 'object' ? value[key] : undefined
  ), data);
}

function orderValue(v) {
  if (v instanceof Date) return v.getTime();
  return v;
}

function requireQueryIndex(indexes, collection, filters, order) {
  const sorted = new Map((order || []).filter(({ field }) => field !== '__name__')
    .map(({ field, direction }) => [field, direction === 'desc' ? 'DESCENDING' : 'ASCENDING']));
  const exact = new Map();
  for (const { field, op } of filters) {
    if (field === '__name__' || sorted.has(field)) continue;
    if (op === '==' || op === 'in') exact.set(field, 'order');
    else if (op === 'array-contains') exact.set(field, 'arrayConfig');
    else sorted.set(field, 'ASCENDING');
  }
  // Firestore can merge simple equality filters. A sort on an additional
  // field needs a composite index, even when the collection is empty.
  if (exact.size + sorted.size < 2 || (sorted.size === 0 && ![...exact.values()].includes('arrayConfig'))) return;
  const sortFields = [...sorted];
  const matching = indexes.some(({ collectionGroup, queryScope, fields }) => {
    if (collectionGroup !== collection.split('/').at(-1) || queryScope !== 'COLLECTION') return false;
    const indexed = fields.filter(({ fieldPath }) => fieldPath !== '__name__');
    if (indexed.length !== exact.size + sorted.size) return false;
    const prefix = indexed.slice(0, exact.size);
    return prefix.every((field) => exact.has(field.fieldPath) && Object.hasOwn(field, exact.get(field.fieldPath))) &&
      indexed.slice(exact.size).every(({ fieldPath, order }, i) => fieldPath === sortFields[i][0] && order === sortFields[i][1]);
  });
  if (!matching) throw Object.assign(new Error(`Missing Firestore composite index for ${collection} (${[...exact.keys(), ...sorted.keys()].join(', ')})`), { code: 9 });
}

/**
 * @param {Record<string, object>} seed map of 'collection/docId' → data
 */
function makeFakeDb(seed = {}, { indexes = declaredIndexes } = {}) {
  /** @type {Map<string, Map<string, object>>} */
  const store = new Map();
  /** 'col/id' → monotonically increasing write counter (fake updateTime). */
  const updateTimes = new Map();
  const writes = [];
  let commitCount = 0;
  let writeClock = 0;

  function colMap(name) {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name);
  }

  for (const [path, data] of Object.entries(seed)) {
    const slash = path.indexOf('/');
    colMap(path.slice(0, slash)).set(path.slice(slash + 1), clone(data));
    writeClock += 1;
    updateTimes.set(path, writeClock);
  }

  function applyWrite(op) {
    const docs = colMap(op.col);
    const key = `${op.col}/${op.id}`;
    if (op.type === 'delete') {
      docs.delete(op.id);
      updateTimes.delete(key);
    } else if (op.type === 'create') {
      if (docs.has(op.id)) throw new Error(`ALREADY_EXISTS: document ${key} already exists`);
      docs.set(op.id, clone(op.data));
    } else if (op.type === 'update') {
      if (!docs.has(op.id)) throw new Error(`NOT_FOUND: no document ${key}`);
      docs.set(op.id, mergeDeep(docs.get(op.id), op.data));
    } else if (op.merge) {
      docs.set(op.id, mergeDeep(docs.get(op.id) || {}, op.data));
    } else {
      docs.set(op.id, clone(op.data));
    }
    if (op.type !== 'delete') {
      writeClock += 1;
      updateTimes.set(key, writeClock);
    }
    writes.push({ type: op.type, path: key });
  }

  function snapshot(col, id, fields) {
    const data = colMap(col).get(id);
    const exists = data !== undefined;
    return {
      id,
      exists,
      updateTime: exists ? updateTimes.get(`${col}/${id}`) : undefined,
      data: () => {
        if (!exists) return undefined;
        if (!fields) return clone(data);
        // A dotted path returns only that part of its map, as the real mask does.
        const masked = {};
        for (const field of fields) {
          const value = readPath(data, field);
          if (value === undefined) continue;
          const keys = field.split('.');
          const last = keys.pop();
          let at = masked;
          for (const key of keys) at = at[key] ??= {};
          at[last] = clone(value);
        }
        return masked;
      },
      ref: docRef(col, id),
    };
  }

  function docRef(col, id) {
    return {
      id,
      path: `${col}/${id}`,
      _col: col,
      async get() {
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

  function query(col, filters, order, limitN, startAfterValue, fields) {
    const built = {
      // Marks this object as a Query for `tx.get()`, which accepts either a
      // DocumentReference or a Query in the Admin SDK (the ticketing
      // entitlement recomputation reads its ticket set inside the
      // transaction that writes the account).
      _kind: 'query',
      where(field, op, value) {
        // Filter.or(...) of equality filters, the one composite the server code uses.
        if (field instanceof Filter) return query(col, [...filters, { any: field._getFilters() }], order, limitN, startAfterValue, fields);
        if (!['==', '!=', '<', '>', '>=', '<=', 'in', 'array-contains'].includes(op)) {
          throw new Error(`fake supports only '==', '!=', '<', '>', '>=', '<=', 'in' and 'array-contains', got ${op}`);
        }
        if (op === 'in' && (!Array.isArray(value) || value.length < 1 || value.length > 30)) {
          throw new Error(`fake 'in' wants 1 to 30 values, got ${Array.isArray(value) ? value.length : typeof value}`);
        }
        return query(col, [...filters, { field, op, value }], order, limitN, startAfterValue, fields);
      },
      orderBy(field, direction = 'asc') {
        return query(col, filters, [...(order || []), { field, direction }], limitN, startAfterValue, fields);
      },
      limit(n) {
        return query(col, filters, order, n, startAfterValue, fields);
      },
      startAfter(...values) {
        return query(col, filters, order, limitN, values, fields);
      },
      select(...fieldNames) {
        return query(col, filters, order, limitN, startAfterValue, fieldNames);
      },
      async get() {
        const filterSets = filters.reduce((sets, filter) => filter.any
          ? sets.flatMap((set) => filter.any.map((member) => [...set, { field: member._getField(), op: '==' }]))
          : sets.map((set) => [...set, filter]), [[]]);
        for (const fields of filterSets) requireQueryIndex(indexes, col, fields, order);
        let rows = [...colMap(col).entries()]
          .map(([id, data]) => ({ id, data }))
          .filter(({ data }) => filters.every((f) => {
            if (f.any) return f.any.some((one) => data[one._getField()] === one._getValue());
            const actual = readPath(data, f.field);
            if (f.op === '!=') return actual !== undefined && actual !== null && actual !== f.value;
            if (f.op === '<') return orderValue(actual) < orderValue(f.value);
            if (f.op === '>') return actual !== undefined && orderValue(actual) > orderValue(f.value);
            if (f.op === '>=') return actual !== undefined && orderValue(actual) >= orderValue(f.value);
            if (f.op === '<=') return actual !== undefined && orderValue(actual) <= orderValue(f.value);
            if (f.op === 'in') return f.value.includes(actual);
            if (f.op === 'array-contains') return Array.isArray(actual) && actual.includes(f.value);
            return actual === f.value;
          }));
        if (order) {
          // As in the Admin SDK: '__name__' is the document id, ties break on
          // the id in the last field's direction, and startAfter takes one
          // value per orderBy field.
          const last = order[order.length - 1];
          const keys = last.field === '__name__' ? order : [...order, { field: '__name__', direction: last.direction }];
          const valuesOf = (row) => keys.map(({ field }) => (field === '__name__' ? row.id : row.data[field]));
          const compare = (a, b) => {
            for (let i = 0; i < a.length; i += 1) {
              const av = orderValue(a[i]);
              const bv = orderValue(b[i]);
              const dir = keys[i].direction === 'desc' ? -1 : 1;
              if (av < bv) return -dir;
              if (av > bv) return dir;
            }
            return 0;
          };
          rows.sort((a, b) => compare(valuesOf(a), valuesOf(b)));
          if (startAfterValue !== undefined) {
            rows = rows.filter((row) => compare(valuesOf(row).slice(0, startAfterValue.length), startAfterValue) > 0);
          }
        }
        if (typeof limitN === 'number') rows = rows.slice(0, limitN);
        const docs = rows.map(({ id }) => snapshot(col, id, fields));
        return { docs, size: docs.length, empty: docs.length === 0 };
      },
      // The Admin SDK's aggregate: `query.count().get()` answers a snapshot
      // whose data() is `{ count }`, and no document body is read.
      count() {
        return {
          _kind: 'aggregate',
          _query: built,
          async get() {
            const { size } = await built.get();
            return { data: () => ({ count: size }) };
          },
        };
      },
    };
    return built;
  }

  function readAll(refs, read) {
    const fields = refs.at(-1)?.fieldMask;
    if (fields) refs.pop();
    return refs.map((ref) => read(ref._col, ref.id, fields));
  }

  const db = {
    writes,
    /** 1-indexed batch commit that throws once, then clears. */
    failAtCommit: null,
    get commitCount() {
      return commitCount;
    },
    collection(name) {
      return {
        _kind: 'query',
        async add(data) {
          const ref = docRef(name, randomBytes(10).toString('hex'));
          await ref.create(data);
          return ref;
        },
        doc(id) {
          return docRef(name, id === undefined ? randomBytes(10).toString('hex') : id);
        },
        where(field, op, value) {
          return query(name, [], null, undefined, undefined).where(field, op, value);
        },
        orderBy(field, direction) {
          return query(name, [], null, undefined, undefined).orderBy(field, direction);
        },
        limit(n) {
          return query(name, [], null, undefined, undefined).limit(n);
        },
        select(...fieldNames) {
          return query(name, [], null, undefined, undefined).select(...fieldNames);
        },
        // Unfiltered read of the whole collection — real Firestore's
        // CollectionReference supports `.get()` directly (it IS an
        // unfiltered Query), so the fake must too. Used by the speaker
        // seam and by media/usage.cjs, which walks the content corpus.
        get() {
          return query(name, [], null, undefined, undefined).get();
        },
        count() {
          return query(name, [], null, undefined, undefined).count();
        },
      };
    },
    async getAll(...refs) {
      return readAll(refs, snapshot);
    },
    /**
     * Optimistic transaction with a real READ SET, because that is the
     * property the session-save seam depends on: reading `speakers/{id}`
     * inside the transaction that writes the draft is what makes a
     * concurrent deleteSpeaker abort and retry us instead of leaving a
     * dangling reference.
     *
     * Writes are buffered and applied on commit, so a body that throws
     * changes nothing. Every document read records the version it saw
     * (undefined for an absent document — Firestore tracks non-existence
     * too, which is what makes a deterministic reservation doc a lock);
     * at commit, any version that moved aborts and re-runs the body.
     *
     * `db.beforeCommit` is a one-shot test hook fired after the body and
     * before the conflict check, so a test can interleave a competing
     * write at exactly the moment that matters.
     *
     * Query and aggregate reads retain the matched ids and update times. A
     * changed result retries the body, including a document that newly starts
     * or stops matching. This is the count-bootstrap lock used by issue #287.
     */
    async runTransaction(fn, { maxAttempts = 5 } = {}) {
      for (let attempt = 1; ; attempt += 1) {
        const readVersions = new Map();
        const queryReads = [];
        const ops = [];
        const trackRead = (col, id, fields) => {
          readVersions.set(`${col}/${id}`, updateTimes.get(`${col}/${id}`));
          return snapshot(col, id, fields);
        };
        const tx = {
          async get(target) {
            if (target?._kind === 'query' || target?._kind === 'aggregate') {
              const trackedQuery = target._kind === 'aggregate' ? target._query : target;
              // Read sequentially so a rejected aggregate cannot leave an
              // unobserved query promise running after the transaction fails.
              const answer = await target.get();
              const matched = target._kind === 'aggregate' ? await trackedQuery.get() : answer;
              queryReads.push({
                query: trackedQuery,
                versions: matched.docs.map((doc) => [`${doc.ref._col}/${doc.id}`, doc.updateTime]),
              });
              return answer;
            }
            return trackRead(target._col, target.id);
          },
          async getAll(...refs) {
            return readAll(refs, trackRead);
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

        const result = await fn(tx);

        if (typeof db.beforeCommit === 'function') {
          const hook = db.beforeCommit;
          db.beforeCommit = null;
          await hook();
        }

        let conflicted = false;
        // A query check awaits, and another transaction may commit during
        // that wait. Check the queries again until no write lands while
        // they run; the document check and the writes below then run with
        // no await between them, so the commit is atomic like Firestore's.
        let writesSeen;
        do {
          writesSeen = writes.length;
          for (const { query: readQuery, versions } of queryReads) {
            const current = await readQuery.get();
            const currentVersions = current.docs.map((doc) => [`${doc.ref._col}/${doc.id}`, doc.updateTime]);
            if (JSON.stringify(currentVersions) !== JSON.stringify(versions)) {
              conflicted = true;
              break;
            }
          }
        } while (!conflicted && writes.length !== writesSeen);
        for (const [key, version] of readVersions) {
          if (updateTimes.get(key) !== version) {
            conflicted = true;
            break;
          }
        }
        if (conflicted) {
          if (attempt >= maxAttempts) throw new Error('ABORTED: too much contention');
          continue;
        }
        requireRaisedVersions(ops, (col, id) => colMap(col).has(id));
        for (const op of ops) applyWrite(op);
        return result;
      }
    },
    /** One-shot hook fired between a transaction body and its commit. */
    beforeCommit: null,
    batch() {
      const ops = [];
      return {
        set(ref, data, opts = {}) {
          ops.push({ type: 'set', col: ref._col, id: ref.id, data: clone(data), merge: opts.merge === true });
        },
        update(ref, data, precondition) {
          ops.push({ type: 'update', col: ref._col, id: ref.id, data: clone(data), precondition });
        },
        delete(ref) {
          ops.push({ type: 'delete', col: ref._col, id: ref.id });
        },
        async commit() {
          commitCount += 1;
          if (db.failAtCommit === commitCount) {
            db.failAtCommit = null;
            throw new Error('injected batch commit failure');
          }
          // Atomicity: validate updates and preconditions before applying
          // anything — a stale precondition fails the WHOLE batch.
          for (const op of ops) {
            if (op.type === 'update' && !colMap(op.col).has(op.id)) {
              throw new Error(`NOT_FOUND: no document ${op.col}/${op.id}`);
            }
            if (op.type === 'update' && op.precondition?.lastUpdateTime !== undefined) {
              const current = updateTimes.get(`${op.col}/${op.id}`);
              if (current !== op.precondition.lastUpdateTime) {
                throw new Error(`FAILED_PRECONDITION: document ${op.col}/${op.id} changed since it was read`);
              }
            }
          }
          requireRaisedVersions(ops, (col, id) => colMap(col).has(id));
          for (const op of ops) applyWrite(op);
        },
      };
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

module.exports = { makeFakeDb };
