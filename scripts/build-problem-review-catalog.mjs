// Build the read-only problem-review catalog from all downloaded archives.
// Usage: node scripts/build-problem-review-catalog.mjs
//
// Sources:
//   - examples/ukiepc/problems: already-normalized statements (highest quality)
//   - examples/contest-archives: statement PDFs and Waterloo statement HTML
//
// Only statement text and metadata are copied. Tests, solutions, slides, checker
// files, raw archives and judge data are deliberately never read into the catalog.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractPdfText, normalizeText } from '../problem-review/pdf-text.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ukiepcProblemsDir = path.join(root, 'examples', 'ukiepc', 'problems');
const archivesDir = path.join(root, 'examples', 'contest-archives');
const outputFile = path.join(root, 'problem-review', 'catalog.json');
const maxPdfs = Number(process.env.REVIEW_MAX_PDFS) || Infinity;
const pdfFilter = process.env.REVIEW_PDF_FILTER ? new RegExp(process.env.REVIEW_PDF_FILTER, 'i') : null;

const SOURCE_TITLES = {
  ukiepc: 'UKIEPC',
  'nordic-ncpc': 'NCPC',
  gcpc: 'GCPC',
  'chipcie-bapc': 'BAPC',
  waterloo: 'Waterloo',
  'algosis-icpc': 'ICPC archive'
};

const TOPIC_RULES = [
  ['Graphs', /\b(graph|node|vertex|vertices|edge|edges|path|tree|connected|cycle|shortest|bipartite|flow)\b/gi],
  ['Dynamic programming', /\b(dynamic programming|dp|subsequence|knapsack|states?)\b/gi],
  ['Greedy', /\b(greedy|greedily|optimal choose|minimize|maximize)\b/gi],
  ['Math & number theory', /\b(prime|modulo|mod |gcd|divisib|number theory|polynomial|combinatoric|probability|integer|fraction)\b/gi],
  ['Geometry', /\b(geometry|point|line|segment|polygon|circle|rectangle|coordinate|distance|angle|triangle)\b/gi],
  ['Strings', /\b(string|substring|character|alphabet|text|pattern|prefix|suffix|lexicograph)\b/gi],
  ['Data structures', /\b(queue|stack|heap|priority queue|balanced tree|interval|hash map|data structure)\b/gi],
  ['Simulation', /\b(simulat|step by step|operations?|process the|instructions?)\b/gi],
  ['Sorting & search', /\b(sort|sorted|binary search|search|ordering|rank)\b/gi],
  ['Constructive', /\b(construct|arrange|output any|build a|design a)\b/gi]
];

function asText(value) {
  return typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '';
}

function deriveTopics(text) {
  const scored = TOPIC_RULES
    .map(([name, pattern]) => ({ name, score: [...String(text).matchAll(pattern)].length }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map(item => item.name);
  return scored;
}

function readingLength(text) {
  const size = String(text).length;
  if (size < 900) return 'Short';
  if (size < 1800) return 'Medium';
  return 'Long';
}

function stripRepeatedTitle(statement, title) {
  if (!statement || !title) return statement;
  if (statement === title) return '';
  const lines = statement.split('\n');
  if (lines[0].trim() !== title) return statement;
  const rest = lines.slice(1);
  while (rest.length && !rest[0].trim()) rest.shift();
  return rest.join('\n').trim();
}

function sourceUrl(source) {
  const match = asText(source).match(/https?:\/\/[^\s)>,]+/);
  return match ? match[0].replace(/[.;,]+$/, '') : '';
}

function reviewTags(rawTags, year) {
  const tags = Array.isArray(rawTags) ? rawTags.filter(tag => typeof tag === 'string') : [];
  const useful = tags.filter(tag => tag && tag !== 'ukiepc' && tag !== year);
  return ['ukiepc', ...new Set(useful)];
}

function makeProblem({ slug, title, sourceKey, year, difficulty = 'UNRATED', tags = [], statement, inputFormat = '', outputFormat = '', source = '', url = '' }) {
  const cleanStatement = normalizeText(statement);
  if (!slug || !title || !cleanStatement) return null;
  return {
    slug,
    title,
    sourceKey,
    sourceTitle: SOURCE_TITLES[sourceKey] || sourceKey,
    year,
    difficulty,
    tags,
    topics: deriveTopics(`${title} ${cleanStatement}`),
    readingLength: readingLength(cleanStatement),
    statement: cleanStatement,
    inputFormat: normalizeText(inputFormat),
    outputFormat: normalizeText(outputFormat),
    source: asText(source) || `${SOURCE_TITLES[sourceKey] || sourceKey} ${year} archive`,
    sourceUrl: url,
    timeLimitMs: 0,
    memoryLimitMb: 0,
    bonus: false
  };
}

function readUkiepcProblems() {
  if (!fs.existsSync(ukiepcProblemsDir)) return [];
  const problems = [];
  for (const entry of fs.readdirSync(ukiepcProblemsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifest = path.join(ukiepcProblemsDir, entry.name, 'problem.json');
    if (!fs.existsSync(manifest)) continue;
    const raw = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    const year = String(raw.slug || entry.name).match(/^(\d{4})-/) ?.[1] || '';
    if (!year) continue;
    const title = asText(raw.title) || entry.name;
    const inputFormat = asText(raw.inputFormat);
    const problem = makeProblem({
      slug: asText(raw.slug) || entry.name,
      title,
      sourceKey: 'ukiepc',
      year,
      difficulty: asText(raw.difficulty) || 'UNRATED',
      tags: reviewTags(raw.tags, year),
      statement: stripRepeatedTitle(asText(raw.statement), title),
      inputFormat,
      outputFormat: asText(raw.outputFormat),
      source: asText(raw.source),
      url: sourceUrl(raw.source)
    });
    if (problem) problems.push(problem);
  }
  return problems;
}

function walkFiles(dir, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, results);
    else if (entry.isFile()) results.push(full);
  }
  return results;
}

function relativeArchivePath(file) {
  return path.relative(archivesDir, file).replace(/\\/g, '/');
}

function parseYear(rel, sourceKey) {
  const parts = rel.split('/');
  if (sourceKey === 'waterloo') {
    const short = parts.find(part => /^\d{6}$/.test(part))?.slice(0, 2)
      || parts.find(part => /^\d{2}(fall|spring|winter|summer|oct|sep|jan|mar|jun)/i.test(part))?.slice(0, 2)
      || parts.find(part => /\d{2}/.test(part))?.match(/\d{2}/)?.[0];
    if (short) return `${Number(short) >= 70 ? 19 : 20}${short}`;
  }
  for (const part of parts) {
    if (/^(19|20)\d{2}$/.test(part)) return part;
    const four = part.match(/(19|20)\d{2}/)?.[0];
    if (four) return four;
  }
  const two = rel.match(/\/(\d{2})(?:\/|$)/)?.[1];
  if (two) return `20${two}`;
  return '';
}

function archiveLabel(rel, sourceKey, year) {
  if (sourceKey === 'nordic-ncpc') return `NCPC ${year}`;
  if (sourceKey === 'gcpc') return `GCPC ${year}`;
  if (sourceKey === 'chipcie-bapc') return `BAPC ${year}`;
  if (sourceKey === 'waterloo') return `Waterloo ${year}`;
  const file = path.basename(rel);
  if (/worldfinal|^icpc\d{4}|dress.?rehearsal/i.test(file)) {
    return `World Finals ${year}${/dress/i.test(file) ? ' rehearsal' : ''}`;
  }
  const parts = rel.split('/').slice(1).filter(part => part && !/^\d{4}$/.test(part));
  const meaningful = parts.filter(part => !/^(problems?|problem-set|problemset|statements?|data|latex|main_problemset)$/i.test(part));
  const known = /^(cerc|nwerc|swerc|naipc|naq|asia_east|icpc)/i;
  const contest = (meaningful.find(part => known.test(part)) || file.match(known)?.[0] || 'ICPC').toUpperCase();
  return `${contest} ${year}`;
}

function isExcludedPdf(file) {
  const rel = relativeArchivePath(file);
  const name = path.basename(file);
  if (/(solution|solutie|uitwerking|slides?|presentation|editorial|analysis|answers?|outline)/i.test(name)) return true;
  // These are mirrored by dedicated, cleaner sources or by the normalized UKIEPC set.
  if (/\/nwerc\/(ncpc|gcpc|bapc|ukiepc)\//i.test(rel)) return true;
  if (/\/ukiepc\//i.test(rel)) return true;
  return false;
}

function cleanHeaderTitle(value) {
  return value
    .replace(/[\"\u201c\u201d]/g, '')
    .replace(/\s+\d{1,3}$/, '')
    .replace(/[.:;\-–—]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function slugifyId(value, max = 80) {
  return String(value)
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max) || 'collection';
}

function splitHeaderTitle(rest, offset) {
  const words = [...rest.matchAll(/\S+/g)];
  const taken = [];
  for (const word of words) {
    const value = word[0].replace(/^["“]+|["”.,:;\-–—]+$/g, '');
    if (!value) break;
    const isSection = /^(input|output|sample|note|technical|constraints?)$/i.test(value);
    const isNextHeading = taken.length >= 2 && /^[A-Z][a-z]/.test(value);
    const isNumber = /^\d{1,3}$/.test(value);
    if (isSection || isNextHeading || isNumber || taken.length >= 7) break;
    taken.push(word);
  }
  if (!taken.length) return { title: '', consumed: 0 };
  const last = taken[taken.length - 1];
  const title = cleanHeaderTitle(taken.map(item => item[0]).join(' '));
  return { title, consumed: last.index + last[0].length + (rest[last.index + last[0].length] === ' ' ? 1 : 0) };
}

function extractHeaders(text) {
  const headers = [];
  const pattern = /(?:^|[ \t\n])(?:problem[ \t]*)?["“]?([A-Z])["”]?[ \t]*[.:\-–—\s]+([^\n]{2,})(?=\n|$)/gi;
  for (const match of text.matchAll(pattern)) {
    const letter = match[1].toUpperCase();
    const wanted = String.fromCharCode(65 + headers.length);
    if (letter !== wanted) continue;
    const rest = match[2];
    const restOffset = match.index + match[0].lastIndexOf(rest);
    const { title, consumed } = splitHeaderTitle(rest, restOffset);
    if (title.length < 3 || /^(the )?(input|output|sample|note|constraints?)\b/i.test(title)) continue;
    headers.push({ letter, title, start: match.index + match[0].indexOf(match[1]), bodyStart: restOffset + consumed });
  }
  return headers;
}

function splitSections(body) {
  const inputMatch = body.search(/(?:^|\n)[ \t]*(?:input|input specification|input format)\b[ \t]*(?:\n|$)/i);
  const outputMatch = body.search(/(?:^|\n)[ \t]*(?:output|output specification|output format)\b[ \t]*(?:\n|$)/i);
  if (inputMatch < 0 && outputMatch < 0) return { statement: body, inputFormat: '', outputFormat: '' };
  if (inputMatch >= 0 && outputMatch > inputMatch) {
    return {
      statement: body.slice(0, inputMatch),
      inputFormat: body.slice(inputMatch, outputMatch),
      outputFormat: body.slice(outputMatch)
    };
  }
  if (outputMatch >= 0) {
    return { statement: body.slice(0, outputMatch), inputFormat: '', outputFormat: body.slice(outputMatch) };
  }
  return { statement: body.slice(0, inputMatch), inputFormat: body.slice(inputMatch), outputFormat: '' };
}

function tidyProblemSetText(text) {
  return text
    .split(/\n/)
    .map(line => line.trim())
    .filter(line => !/^this page is intentionally left/i.test(line))
    .filter(line => !/^\d{1,3}$/.test(line))
    .join('\n');
}

function problemsFromContestText(text, { sourceKey, year, label, rel }) {
  const clean = tidyProblemSetText(text);
  const headers = extractHeaders(clean);
  const problems = [];
  for (let i = 0; i < headers.length; i += 1) {
    const header = headers[i];
    const end = i + 1 < headers.length ? headers[i + 1].start : clean.length;
    const raw = clean.slice(header.bodyStart, end);
    if (raw.trim().length < 200) continue;
    const sections = splitSections(raw);
    const slug = `${sourceKey}-${year}-${header.letter.toLowerCase()}-${header.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28)}`;
    const problem = makeProblem({
      slug,
      title: header.title,
      sourceKey,
      year,
      ...sections,
      source: `${SOURCE_TITLES[sourceKey] || sourceKey} archive: ${rel}`
    });
    if (problem) problems.push(problem);
  }
  return problems;
}

function problemsFromSinglePdf(text, file, sourceKey, year, label, rel) {
  const clean = tidyProblemSetText(text);
  const headers = extractHeaders(clean);
  const title = headers[0]?.title || cleanHeaderTitle(path.basename(file, path.extname(file)));
  const body = headers.length ? clean.slice(headers[0].bodyStart) : clean;
  if (body.trim().length < 200) return [];
  const sections = splitSections(body);
  const slug = `${sourceKey}-${year}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50)}`;
  const problem = makeProblem({
    slug,
    title,
    sourceKey,
    year,
    ...sections,
    source: `${SOURCE_TITLES[sourceKey] || sourceKey} archive: ${rel}`
  });
  return problem ? [problem] : [];
}

function collectPdfCandidates() {
  if (!fs.existsSync(archivesDir)) return [];
  let files = walkFiles(archivesDir).filter(file => path.extname(file).toLowerCase() === '.pdf' && !isExcludedPdf(file));
  if (pdfFilter) files = files.filter(file => pdfFilter.test(relativeArchivePath(file)));
  const selected = maxPdfs === Infinity ? files : files.slice(0, maxPdfs);
  const groups = new Map();

  for (const file of selected) {
    const rel = relativeArchivePath(file);
    const sourceKey = rel.split('/')[0];
    const year = parseYear(rel, sourceKey);
    if (!year) continue;
    let text;
    try {
      if (fs.statSync(file).size > 50 * 1024 * 1024) continue;
      text = extractPdfText(file);
    } catch {
      continue;
    }
    if (text.trim().length < 250) continue;
    const label = archiveLabel(rel, sourceKey, year);
    const key = `${sourceKey}|${year}|${label}`;
    let problems = problemsFromContestText(text, { sourceKey, year, label, rel });
    if (problems.length < 4) problems = problemsFromSinglePdf(text, file, sourceKey, year, label, rel);
    if (!problems.length) continue;
    const existing = groups.get(key);
    if (!existing || problems.length > existing.problems.length) {
      groups.set(key, { id: `${sourceKey}-${year}-${slugifyId(label)}`, sourceKey, year, label, problems });
    }
  }
  return [...groups.values()];
}

function htmlToText(html) {
  let text = html
    .replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, ' ')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|table)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
  return normalizeText(text);
}

function collectWaterlooHtml() {
  const rootDir = path.join(archivesDir, 'waterloo');
  if (!fs.existsSync(rootDir)) return [];
  const files = walkFiles(rootDir).filter(file => /\.html?$/i.test(path.extname(file)));
  const groups = new Map();

  for (const file of files) {
    const rel = relativeArchivePath(file);
    if (/\/data\/html\//i.test(rel) || /contest-kit/i.test(rel)) continue;
    const year = parseYear(rel, 'waterloo');
    if (!year) continue;
    const contestDir = path.basename(path.dirname(file));
    const key = `waterloo|${year}|Waterloo ${year} (${contestDir})`;
    let text;
    try {
      text = htmlToText(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (text.length < 250) continue;
    const match = text.split('\n')[0].match(/^(?:problem\s*)?([a-z])[.:\-]?\s+(.{3,120})$/i);
    const letter = match?.[1]?.toUpperCase() || '';
    const title = cleanHeaderTitle(match?.[2] || path.basename(file, path.extname(file)));
    if (!title || /^(input|output|sample)\b/i.test(title)) continue;
    const body = match ? text.slice(match[0].length) : text;
    if (body.trim().length < 200) continue;
    const sections = splitSections(body);
    sections.inputFormat = sections.inputFormat.replace(/^(input specification|input format|input)\s*\n*/i, '').trim();
    sections.outputFormat = sections.outputFormat.replace(/^(output specification|output format|output)\s*\n*/i, '').trim();
    const problem = makeProblem({
      slug: `waterloo-${contestDir.toLowerCase()}-${(letter || title).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      title,
      sourceKey: 'waterloo',
      year,
      ...sections,
      source: `Waterloo archive: ${rel}`
    });
    if (!problem) continue;
    if (!groups.has(key)) groups.set(key, {
      id: `waterloo-${slugifyId(contestDir)}`,
      sourceKey: 'waterloo',
      year,
      label: `Waterloo ${year} (${contestDir})`,
      problems: []
    });
    const group = groups.get(key);
    if (!group.problems.some(item => item.slug === problem.slug)) group.problems.push(problem);
  }
  return [...groups.values()];
}

function buildCollections(groups) {
  const collections = [];
  const usedIds = new Set();
  for (const group of groups) {
    const problems = [...new Map(group.problems.map(problem => [problem.slug, problem])).values()]
      .sort((a, b) => a.slug.localeCompare(b.slug));
    if (problems.length < 4) continue;
    const bonusCount = problems.length >= 13 ? 2 : problems.length >= 10 ? 1 : 0;
    const regularCount = problems.length - bonusCount;
    const bonusSlugs = new Set(problems.slice(regularCount).map(problem => problem.slug));
    for (const problem of problems) problem.bonus = bonusSlugs.has(problem.slug);
    const baseId = group.id || `${group.sourceKey}-${group.year}-${problems.length}`;
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) id = `${baseId}-${suffix++}`;
    usedIds.add(id);
    collections.push({
      id,
      title: group.label,
      subtitle: bonusCount ? `${regularCount} regular + ${bonusCount} bonus` : `${problems.length} problems`,
      source: group.sourceKey,
      sourceTitle: SOURCE_TITLES[group.sourceKey] || group.sourceKey,
      year: group.year,
      regularCount,
      bonusCount,
      maxPicks: Math.min(13, problems.length),
      maxBonusPicks: bonusCount,
      problems
    });
  }
  const rank = { ukiepc: 0, 'nordic-ncpc': 1, gcpc: 2, 'chipcie-bapc': 3, waterloo: 4, 'algosis-icpc': 5 };
  collections.sort((a, b) => (rank[a.source] ?? 9) - (rank[b.source] ?? 9) || a.year.localeCompare(b.year) || a.title.localeCompare(b.title));
  return collections;
}

const ukiepc = readUkiepcProblems();
const byYear = new Map();
for (const problem of ukiepc) {
  if (!byYear.has(problem.year)) byYear.set(problem.year, []);
  byYear.get(problem.year).push(problem);
}
const groups = [...byYear.entries()].map(([year, problems]) => ({
  id: `ukiepc-${year}`,
  sourceKey: 'ukiepc',
  year,
  label: `UKIEPC ${year}`,
  problems
}));
groups.push(...collectPdfCandidates());
groups.push(...collectWaterlooHtml());

const collections = buildCollections(groups);
const catalog = {
  version: 2,
  title: 'InfoM4th problem shortlist',
  description: 'Read and filter statements, then choose the problems to discuss.',
  generatedAt: new Date().toISOString(),
  sourceArchive: 'examples/contest-archives',
  note: 'Topics are estimated from statement keywords. Difficulty is source-provided where available; other problems are UNRATED.',
  collections
};

fs.mkdirSync(path.dirname(outputFile), { recursive: true });
fs.writeFileSync(outputFile, `${JSON.stringify(catalog, null, 2)}\n`);
const total = collections.reduce((sum, collection) => sum + collection.problems.length, 0);
console.log(`Wrote ${outputFile}: ${collections.length} collections, ${total} problems`);
const bySource = new Map();
for (const collection of collections) bySource.set(collection.sourceTitle, (bySource.get(collection.sourceTitle) || 0) + collection.problems.length);
for (const [source, count] of bySource) console.log(`${source}: ${count} problems`);
