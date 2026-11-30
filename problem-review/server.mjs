// Tiny standalone server for the read-only problem shortlist and team picks.
// No judge, test data, solutions or submissions are exposed here.
//
// Storage:
//   - default: a JSON file at problem-review/data/votes.json
//   - optional: PostgreSQL (Aiven works) when DATABASE_URL is set
//
// Run: node problem-review/server.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const catalogFile = path.join(here, 'catalog.json');
const publicDir = path.join(here, 'public');
const catalog = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function cleanVoterName(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value.trim().replace(/\s+/g, ' ');
  return cleaned.length > 0 && cleaned.length <= 60 ? cleaned : '';
}

export function voterKey(value) {
  return cleanVoterName(value).toLocaleLowerCase();
}

export function findCollection(collectionId) {
  return catalog.collections.find(collection => collection.id === collectionId) || null;
}

export function validatePicks(collection, picks) {
  if (!collection) return { ok: false, error: 'Unknown collection.' };
  if (!Array.isArray(picks)) return { ok: false, error: 'Picks must be a list.' };

  const valid = new Map(collection.problems.map(problem => [problem.slug, problem]));
  const unique = [...new Set(picks)];
  if (unique.some(slug => typeof slug !== 'string' || !valid.has(slug))) {
    return { ok: false, error: 'One of the picked problems does not exist in this collection.' };
  }

  const maxPicks = Number(collection.maxPicks) || 5;
  if (unique.length > maxPicks) {
    return { ok: false, error: `Choose at most ${maxPicks} problems.` };
  }

  const maxBonusPicks = Number(collection.maxBonusPicks) || 0;
  const bonusPicked = unique.filter(slug => valid.get(slug)?.bonus).length;
  if (bonusPicked > maxBonusPicks) {
    return { ok: false, error: `Choose at most ${maxBonusPicks} bonus problem${maxBonusPicks === 1 ? '' : 's'}.` };
  }

  return { ok: true, picks: unique };
}

function createJsonStore(file) {
  const dataFile = path.resolve(file);
  fs.mkdirSync(path.dirname(dataFile), { recursive: true });

  function read() {
    if (!fs.existsSync(dataFile)) return { version: 1, votes: {} };
    return JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  }

  function write(database) {
    const temp = `${dataFile}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(database, null, 2)}\n`);
    fs.renameSync(temp, dataFile);
  }

  return {
    async getVoter(collectionId, key) {
      return read().votes?.[collectionId]?.[key] || null;
    },
    async getVotes(collectionId) {
      const votes = Object.values(read().votes?.[collectionId] || {});
      return votes.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    },
    async saveVote(collectionId, key, name, picks) {
      const database = read();
      database.votes ||= {};
      database.votes[collectionId] ||= {};
      database.votes[collectionId][key] = {
        name,
        picks,
        updatedAt: new Date().toISOString()
      };
      write(database);
    }
  };
}

async function createPgStore(connectionString) {
  let pg;
  try {
    pg = await import('pg');
  } catch {
    throw new Error('DATABASE_URL is set but pg is not installed. Run: npm install --prefix problem-review');
  }
  const source = pg.default && pg.default.Pool ? pg.default : pg;
  const { Pool } = source;
  const pool = new Pool({ connectionString, max: 5 });
  await pool.query(`
    CREATE TABLE IF NOT EXISTS problem_review_votes (
      collection_id text NOT NULL,
      voter_key text NOT NULL,
      voter_name text NOT NULL,
      picks jsonb NOT NULL,
      updated_at text NOT NULL,
      PRIMARY KEY (collection_id, voter_key)
    )
  `);

  return {
    async getVoter(collectionId, key) {
      const { rows } = await pool.query(
        'SELECT voter_name, picks, updated_at FROM problem_review_votes WHERE collection_id = $1 AND voter_key = $2',
        [collectionId, key]
      );
      const row = rows[0];
      return row ? { name: row.voter_name, picks: row.picks || [], updatedAt: row.updated_at } : null;
    },
    async getVotes(collectionId) {
      const { rows } = await pool.query(
        'SELECT voter_name, picks, updated_at FROM problem_review_votes WHERE collection_id = $1 ORDER BY updated_at DESC',
        [collectionId]
      );
      return rows.map(row => ({
        name: row.voter_name,
        picks: row.picks || [],
        updatedAt: row.updated_at
      }));
    },
    async saveVote(collectionId, key, name, picks) {
      await pool.query(`
        INSERT INTO problem_review_votes (collection_id, voter_key, voter_name, picks, updated_at)
        VALUES ($1, $2, $3, $4::jsonb, $5)
        ON CONFLICT (collection_id, voter_key) DO UPDATE
        SET voter_name = EXCLUDED.voter_name,
            picks = EXCLUDED.picks,
            updated_at = EXCLUDED.updated_at
      `, [collectionId, key, name, JSON.stringify(picks), new Date().toISOString()]);
    }
  };
}

let storePromise;
function getStore() {
  if (!storePromise) {
    storePromise = process.env.DATABASE_URL
      ? createPgStore(process.env.DATABASE_URL)
      : Promise.resolve(createJsonStore(process.env.REVIEW_DATA_FILE || path.join(here, 'data', 'votes.json')));
  }
  return storePromise;
}

function adminCode() {
  return process.env.REVIEW_ADMIN_CODE || '';
}

function isAdmin(req) {
  const expected = adminCode();
  if (!expected) return true;
  const supplied = String(req.headers['x-admin-code'] || '');
  const left = Buffer.from(expected);
  const right = Buffer.from(supplied);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'"
  });
  res.end(payload);
}

const staticFiles = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }]
]);

function sendStatic(res, pathname) {
  const asset = staticFiles.get(pathname);
  if (!asset) {
    sendJson(res, 404, { error: 'Not found.' });
    return;
  }
  const content = fs.readFileSync(path.join(publicDir, asset.file));
  res.writeHead(200, {
    'Content-Type': asset.type,
    'Content-Length': content.length,
    'Cache-Control': 'no-cache',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'"
  });
  res.end(content);
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 65536) throw new HttpError(413, 'Request too large.');
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw new HttpError(400, 'Invalid JSON.');
  }
}

function collectionFromUrl(url) {
  const collection = findCollection(url.searchParams.get('collectionId') || '');
  if (!collection) throw new HttpError(400, 'Unknown collection.');
  return collection;
}

async function handleApi(req, res, url) {
  if (url.pathname === '/api/catalog' && req.method === 'GET') {
    sendJson(res, 200, { ...catalog, adminProtected: Boolean(adminCode()) });
    return;
  }

  if (url.pathname === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      storage: process.env.DATABASE_URL ? 'postgres' : 'json',
      adminProtected: Boolean(adminCode())
    });
    return;
  }

  if (url.pathname === '/api/my-votes' && req.method === 'GET') {
    const collection = collectionFromUrl(url);
    const name = cleanVoterName(url.searchParams.get('voter') || '');
    if (!name) {
      sendJson(res, 200, { picks: [] });
      return;
    }
    const vote = await (await getStore()).getVoter(collection.id, voterKey(name));
    sendJson(res, 200, { picks: vote?.picks || [] });
    return;
  }

  if (url.pathname === '/api/my-votes' && req.method === 'PUT') {
    const body = await readJson(req);
    const collection = findCollection(String(body.collectionId || ''));
    const name = cleanVoterName(body.voter);
    if (!name) throw new HttpError(400, 'Enter your name before saving picks.');
    const result = validatePicks(collection, body.picks);
    if (!result.ok) throw new HttpError(400, result.error);
    await (await getStore()).saveVote(collection.id, voterKey(name), name, result.picks);
    sendJson(res, 200, { ok: true, picks: result.picks });
    return;
  }

  if (url.pathname === '/api/results' && req.method === 'GET') {
    if (!isAdmin(req)) throw new HttpError(401, 'Admin code required.');
    const collection = collectionFromUrl(url);
    const voters = await (await getStore()).getVotes(collection.id);
    const totals = {};
    for (const voter of voters) {
      for (const slug of voter.picks || []) totals[slug] = (totals[slug] || 0) + 1;
    }
    const updatedAt = voters.reduce((latest, voter) => String(voter.updatedAt) > latest ? voter.updatedAt : latest, '');
    sendJson(res, 200, { collectionId: collection.id, voters, totals, updatedAt });
    return;
  }

  throw new HttpError(404, 'Unknown endpoint.');
}

export async function handleRequest(req, res) {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else if (req.method === 'GET') {
      sendStatic(res, url.pathname);
    } else {
      throw new HttpError(405, 'Method not allowed.');
    }
  } catch (error) {
    if (!(error instanceof HttpError)) console.error(error);
    const status = error instanceof HttpError ? error.status : 500;
    sendJson(res, status, { error: error instanceof HttpError ? error.message : 'Server error.' });
  }
}

export function startServer(options = {}) {
  const port = options.port ?? Number(process.env.REVIEW_PORT || 4173);
  const host = options.host ?? (process.env.REVIEW_HOST || '0.0.0.0');
  const server = http.createServer(handleRequest);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer().then(server => {
    const address = server.address();
    const shown = typeof address === 'string' ? address : `${address.address}:${address.port}`;
    console.log(`Problem review app: http://${shown}`);
    console.log(`Storage: ${process.env.DATABASE_URL ? 'PostgreSQL' : `JSON file at ${process.env.REVIEW_DATA_FILE || path.join(here, 'data', 'votes.json')}`}`);
  }).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
