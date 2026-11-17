// The hosted service's saved designs: each signed-in user's own library, kept by their user id (the token's sub,
// server/auth.js) so one user never reads another's. The local server's library is one SQLite file (server/db.js);
// this is its hosted counterpart, in the DynamoDB table infra/lib/data-stack.js makes:
//   pk  USER#<sub>      sk  DESIGN#<name, lower case>   (so a name is unique per user, whatever its case)
//   id, name, design and metrics (JSON text), note, createdAt, updatedAt (ms)
// The library is written against four operations on a table (query, get, put, remove), which dynamoTable gives for
// DynamoDB and memoryTable for a test or a local run of hosted mode (TABLE_NAME=:memory:, gone at a restart).
import { randomUUID } from 'node:crypto';

// what one user may keep: how many designs, and how large each (DynamoDB's own limit for an item is 400 kB)
export const LIBRARY = { designs: 100, bytes: 100_000, name: 48, note: 1000 };

const bad = (message) => Object.assign(new Error(message), { expose: true });
const key = (sub, name) => ({ pk: `USER#${sub}`, sk: `DESIGN#${name.toLowerCase()}` });
const row = (i) => i && { id: i.id, name: i.name, design: JSON.parse(i.design), metrics: i.metrics ? JSON.parse(i.metrics) : null, note: i.note || '', savedAt: new Date(i.updatedAt).toISOString() };

// A table held in this process: the four operations, as dynamoTable gives them.
export function memoryTable() {
  const items = new Map(), id = (k) => `${k.pk}\n${k.sk}`;
  return {
    query: async (pk, prefix) => [...items.values()].filter((i) => i.pk === pk && i.sk.startsWith(prefix)).map((i) => ({ ...i })),
    get: async (k) => (items.has(id(k)) ? { ...items.get(id(k)) } : null),
    // ifAbsent: only when no item has the key; false when one does
    put: async (item, { ifAbsent = false } = {}) => { if (ifAbsent && items.has(id(item))) return false; items.set(id(item), { ...item }); return true; },
    remove: async (k) => items.delete(id(k)),
  };
}

// The DynamoDB table named `name` (keys pk and sk), with the credentials and region of the environment (in Lambda,
// the function's role). The AWS SDK is loaded here, so the local server never loads it.
export async function dynamoTable(name) {
  const [{ DynamoDBClient }, { DynamoDBDocumentClient, QueryCommand, GetCommand, PutCommand, DeleteCommand }] = await Promise.all([import('@aws-sdk/client-dynamodb'), import('@aws-sdk/lib-dynamodb')]);
  const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  return {
    async query(pk, prefix) {
      const out = [];
      let from;
      // (a read returns at most 1 MB at a time)
      do {
        const r = await db.send(new QueryCommand({ TableName: name, KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)', ExpressionAttributeValues: { ':pk': pk, ':prefix': prefix }, ConsistentRead: true, ExclusiveStartKey: from }));
        out.push(...(r.Items || []));
        from = r.LastEvaluatedKey;
      } while (from);
      return out;
    },
    get: async (k) => (await db.send(new GetCommand({ TableName: name, Key: k, ConsistentRead: true }))).Item || null,
    async put(item, { ifAbsent = false } = {}) {
      try {
        await db.send(new PutCommand({ TableName: name, Item: item, ...(ifAbsent ? { ConditionExpression: 'attribute_not_exists(pk)' } : {}) }));
        return true;
      } catch (e) {
        if (e.name === 'ConditionalCheckFailedException') return false;
        throw e;
      }
    },
    remove: async (k) => !!(await db.send(new DeleteCommand({ TableName: name, Key: k, ReturnValues: 'ALL_OLD' }))).Attributes,
  };
}

// TABLE_NAME's table: ':memory:' in this process, else DynamoDB's.
export const openTable = (name) => (name === ':memory:' ? memoryTable() : dynamoTable(name));

// The libraries in a table. forUser(sub) is one user's:
//   designs()                                   [{ id, name, design, metrics, note, savedAt }], newest first
//   named(name)                                 one of them, or null
//   save({ name, design, metrics?, note? }, { replace? })   the saved design; a name already there is refused
//                                               unless replace
//   remove(name)                                whether there was one
export function openLibrary(table) {
  return {
    forUser(sub) {
      if (typeof sub !== 'string' || !sub) throw new Error('A library needs its user\'s id.');
      const all = async () => (await table.query(`USER#${sub}`, 'DESIGN#')).sort((a, b) => b.updatedAt - a.updatedAt);
      const name = (v) => {
        const nm = typeof v === 'string' ? v.trim() : '';
        if (!nm || nm.length > LIBRARY.name) throw bad(`name: 1–${LIBRARY.name} characters.`);
        return nm;
      };
      return {
        designs: async () => (await all()).map(row),
        named: async (n) => row(await table.get(key(sub, name(n)))),
        async save({ name: n, design, metrics = null, note = '' }, { replace = false } = {}) {
          const nm = name(n), k = key(sub, nm);
          if (!design || typeof design !== 'object' || Array.isArray(design)) throw bad('design: the design object.');
          const text = JSON.stringify(design);
          if (text.length > LIBRARY.bytes) throw bad(`The design is too large to save (${LIBRARY.bytes / 1000} kB at most).`);
          const now = Date.now(), old = await table.get(k);
          if (old && !replace) throw bad(`A design named "${old.name}" is already saved: pick another name, or pass replace to write over it.`);
          if (!old && (await all()).length >= LIBRARY.designs) throw bad(`The library is full (${LIBRARY.designs} designs): delete one first.`);
          const item = { ...k, id: old?.id || randomUUID().slice(0, 8), name: nm, design: text, metrics: metrics ? JSON.stringify(metrics) : null, note: String(note || '').slice(0, LIBRARY.note), createdAt: old?.createdAt || now, updatedAt: now };
          // a new name is written only if still absent, so two saves at once can't both think they are first
          if (!(await table.put(item, { ifAbsent: !old }))) throw bad(`A design named "${nm}" was saved a moment ago: pass replace to write over it.`);
          return row(item);
        },
        remove: (n) => table.remove(key(sub, name(n))),
      };
    },
  };
}

// A tool call's arguments with each "saved:<name>" design (design, and each of designs) replaced by the design
// itself from the caller's library, so the handlers (server/study.js) meet a design object.
export async function withSaved(args, lib) {
  if (!args || typeof args !== 'object') return args;
  const cache = new Map();
  const load = async (spec) => {
    if (typeof spec !== 'string' || !spec.startsWith('saved:')) return spec;
    const n = spec.slice(6).trim();
    if (!cache.has(n)) cache.set(n, lib.named(n));
    const s = await cache.get(n);
    if (!s) throw bad(`No saved design named "${n}": list_designs has their names.`);
    return s.design;
  };
  const out = { ...args };
  if ('design' in out) out.design = await load(out.design);
  if (Array.isArray(out.designs)) out.designs = await Promise.all(out.designs.map(async (d) => (d && typeof d === 'object' ? { ...d, design: await load(d.design) } : d)));
  return out;
}
