#!/usr/bin/env node
// Build a lightweight, text-only catalog of compatible ICPC-style problems.
// Usage:
//   node scripts/build-archive-catalog.mjs
//   node scripts/build-archive-catalog.mjs --archive draft/extracted --out archive-catalog.json
//
// Safety: only metadata, statements and up to two sample I/O pairs are written.
// Secret test data is never copied into the catalog.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const MAX_DATA_BYTES = 16 * 1024 * 1024;
const MAX_STATEMENT_CHARS = 12000;
const MAX_SAMPLE_CHARS = 4000;
const MIN_STATEMENT_CHARS = 40;

function parseArgs(argv) {
  const args = {
    archive: path.resolve("draft/extracted"),
    out: path.resolve("archive-catalog.json"),
    maxDataMb: 16,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--archive" || flag === "--out" || flag === "--max-data-mb") {
      const value = argv[++i];
      if (!value) throw new Error(`Missing value for ${flag}`);
      if (flag === "--archive") args.archive = path.resolve(value);
      else if (flag === "--out") args.out = path.resolve(value);
      else args.maxDataMb = Number(value);
    } else if (flag === "--help" || flag === "-h") {
      console.log("Usage: node scripts/build-archive-catalog.mjs [--archive DIR] [--out FILE] [--max-data-mb N]");
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }
  if (!Number.isFinite(args.maxDataMb) || args.maxDataMb <= 0) {
    throw new Error("--max-data-mb must be a positive number");
  }
  return args;
}

function listFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) out.push(full);
    }
  }
  return out.sort();
}

function walkDirs(root, visit) {
  if (!fs.existsSync(root)) return;
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(current, entry.name);
      visit(full);
      stack.push(full);
    }
  }
}

function findProblemDirs(archiveRoot) {
  const found = new Set();
  walkDirs(archiveRoot, (dir) => {
    if (!fs.statSync(dir).isDirectory()) return;
    if (!fs.existsSync(path.join(dir, "data"))) return;
    if (!fs.existsSync(path.join(dir, "problem.yaml")) && !fs.existsSync(path.join(dir, "submissions"))) return;
    found.add(path.resolve(dir));
  });
  return [...found].sort();
}

function unquote(value) {
  let text = String(value ?? "").trim();
  // Strip an unquoted YAML comment.
  if (text && text[0] !== '"' && text[0] !== "'") text = text.split(/\s+#/)[0].trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    text = text.slice(1, -1);
  }
  return text.trim();
}

function yamlGet(text, dottedKey) {
  const rawLines = String(text || "").split(/\r?\n/);
  const lines = rawLines.map((line) => {
    const stripped = line.replace(/\s+#.*$/, "");
    const match = stripped.match(/^(\s*)(.*)$/);
    return { indent: match[1].replace(/\t/g, "  ").length, content: match[2].trim() };
  });
  let scopes = [{ indent: -1, start: 0, end: lines.length }];
  for (const key of dottedKey.split(".")) {
    const next = [];
    for (const scope of scopes) {
      for (let i = scope.start; i < scope.end; i++) {
        const line = lines[i];
        if (!line.content || line.indent <= scope.indent) continue;
        const match = line.content.match(/^([\w.-]+):\s*(.*)$/);
        if (!match || match[1] !== key) continue;
        if (match[2]) {
          next.push({ value: unquote(match[2]) });
        } else {
          let j = i + 1;
          while (j < scope.end && (lines[j].indent > line.indent || !lines[j].content)) j++;
          next.push({ indent: line.indent, start: i + 1, end: j });
        }
      }
    }
    scopes = next;
    if (!scopes.length) return "";
  }
  return scopes.find((scope) => scope.value !== undefined)?.value ?? "";
}

function prettyName(folder) {
  return String(folder || "")
    .replace(/[-_]+/g, " ")
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function htmlToText(source) {
  let text = String(source);
  text = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  text = text.replace(/<\s*br\s*\/?>/gi, "\n");
  text = text.replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n");
  text = text.replace(/<[^>]+>/g, " ");
  text = text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
  return normalizeText(text);
}

function markdownToText(source) {
  let text = String(source)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/^\s{0,3}[>*+]\s?/gm, "")
    .replace(/[*_~]{1,3}/g, "");
  return normalizeText(text);
}

function skipBraces(source, open) {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{" && source[i - 1] !== "\\") depth++;
    else if (source[i] === "}" && source[i - 1] !== "\\") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return source.length;
}

function stripCommands(source, specs) {
  let text = source;
  for (const [name, groups] of specs) {
    const token = "\\" + name;
    let from = 0;
    while (true) {
      const at = text.indexOf(token, from);
      if (at < 0) break;
      if (/[A-Za-z]/.test(text[at + token.length] || "")) {
        from = at + token.length;
        continue;
      }
      let end = at + token.length;
      for (let g = 0; g < groups; g++) {
        const open = text.indexOf("{", end);
        if (open < 0 || open > at + 2000) {
          end = Math.min(text.length, at + token.length);
          break;
        }
        end = skipBraces(text, open);
      }
      text = text.slice(0, at) + " " + text.slice(end);
      from = at + 1;
    }
  }
  return text;
}

function texToText(source) {
  let text = String(source)
    .replace(/(?<!\\)%.*$/gm, "")
    .replace(/\\(?:documentclass|usepackage)[^\n]*/g, " ");
  text = stripCommands(text, [
    ["newcommand", 3],
    ["renewcommand", 3],
    ["providecommand", 3],
    ["def", 2],
    ["illustration", 3],
    ["includegraphics", 2],
  ]);
  text = text
    .replace(/\\problemname\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\href\s*\{[^{}]*\}\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\(?:textbf|textit|emph|texttt|mathrm|mathbf|operatorname|underline)\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\(?:section|subsection|subsubsection|paragraph)\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\(?:begin|end)\s*\{[^{}]*\}/g, " ")
    .replace(/\\(?:item|hline|newpage|clearpage|noindent)\b/g, " ")
    .replace(/\\[A-Za-z@]+\*?\s*/g, " ")
    .replace(/[{}$]/g, " ");
  return normalizeText(text);
}

function normalizeText(value) {
  return String(value ?? "")
    .replace(/\u0000/g, " ")
    .replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function unescapePdfString(value) {
  return value
    .replace(/\\([nrtbf()\\])/g, (_, c) => ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" }[c] ?? c))
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
    .replace(/\\\r?\n/g, "");
}

function pdfChunks(source) {
  const chunks = [];
  const regex = /\[((?:[^\]\\]|\\.)*)\]\s*TJ|\(((?:\\.|[^\\()])*)\)\s*Tj|<([0-9A-Fa-f\s]+)>\s*Tj/g;
  let match;
  while ((match = regex.exec(source))) {
    if (match[1] !== undefined) {
      const inner = /(((?:\\.|[^\\()])*))/g;
      let item;
      while ((item = inner.exec(match[1]))) chunks.push(unescapePdfString(item[1]));
    } else if (match[2] !== undefined) {
      chunks.push(unescapePdfString(match[2]));
    } else if (match[3] !== undefined) {
      const hex = match[3].replace(/\s+/g, "");
      for (let i = 0; i + 1 < hex.length; i += 2) {
        chunks.push(String.fromCharCode(parseInt(hex.slice(i, i + 2), 16)));
      }
    }
  }
  return chunks;
}

function inflateBuffer(buffer) {
  const attempts = [buffer, buffer.subarray(0, Math.max(0, buffer.length - 2))];
  for (const candidate of attempts) {
    for (const inflate of [zlib.inflateSync, zlib.inflateRawSync]) {
      try {
        return inflate(candidate);
      } catch {
        // Try the next decoder.
      }
    }
  }
  return buffer;
}

function pdfToText(buffer) {
  const latin = buffer.toString("latin1");
  const parts = [];
  let cursor = 0;
  while (true) {
    const streamAt = latin.indexOf("stream", cursor);
    if (streamAt < 0) break;
    if (/[A-Za-z]/.test(latin[streamAt + 6] || "")) {
      cursor = streamAt + 6;
      continue;
    }
    let start = streamAt + 6;
    if (latin[start] === "\r") start++;
    if (latin[start] === "\n") start++;
    const end = latin.indexOf("endstream", start);
    if (end < 0) break;
    const raw = Buffer.from(latin.slice(start, end), "latin1");
    const decoded = inflateBuffer(raw).toString("latin1");
    const chunks = pdfChunks(decoded);
    if (chunks.length) parts.push(chunks.join(" "));
    cursor = end + 9;
  }
  return normalizeText(parts.join(" "));
}

function statementCandidates(problemDir) {
  const candidates = [];
  const files = listFiles(problemDir);
  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    if (![".tex", ".md", ".html", ".pdf"].includes(ext)) continue;
    const rel = path.relative(problemDir, file).split(path.sep);
    if (rel.some((part) => ["data", "submissions", "output_validators", "solutions", "editorial"].includes(part.toLowerCase()))) continue;
    const name = path.basename(file);
    if (/solution|editorial|slides|talk/i.test(name)) continue;
    const language = /\.(en|english)(\.|$)/i.test(name) ? 1 : 0;
    const preferredName = /^(problem|statement|problem-statement)(\.|$)/i.test(name) ? 2 : 0;
    const inStatementDir = rel.includes("problem_statement") ? 2 : 0;
    const extScore = { ".tex": 3, ".md": 2, ".html": 2, ".pdf": 1 }[ext];
    candidates.push({ file, ext, score: language + preferredName + inStatementDir + extScore });
  }
  return candidates.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
}

function readStatement(candidates, limit) {
  for (const candidate of candidates) {
    let text = "";
    try {
      const buffer = fs.readFileSync(candidate.file);
      if (candidate.ext === ".tex") text = texToText(buffer.toString("utf8"));
      else if (candidate.ext === ".md") text = markdownToText(buffer.toString("utf8"));
      else if (candidate.ext === ".html") text = htmlToText(buffer.toString("utf8"));
      else text = pdfToText(buffer);
    } catch {
      text = "";
    }
    if (text.length >= MIN_STATEMENT_CHARS) return { file: candidate.file, text: text.slice(0, limit) };
  }
  return null;
}

function dirSize(dir) {
  let total = 0;
  for (const file of listFiles(dir)) {
    try {
      total += fs.statSync(file).size;
    } catch {
      // Ignore files that disappear mid-scan.
    }
  }
  return total;
}

function hasFloatingPointOutput(dataDir) {
  for (const file of listFiles(dataDir)) {
    if (!/\.(ans|out)$/i.test(path.basename(file))) continue;
    let content;
    try {
      content = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (/\d+\.\d+(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+/.test(content)) return true;
  }
  return false;
}

function readSampleText(file) {
  try {
    return normalizeText(fs.readFileSync(file, "utf8")).slice(0, MAX_SAMPLE_CHARS);
  } catch {
    return "";
  }
}

function readSamples(dataDir) {
  const sampleRoots = [path.join(dataDir, "sample"), path.join(dataDir, "samples")].filter((dir) =>
    fs.existsSync(dir),
  );
  const groups = new Map();
  for (const root of sampleRoots) {
    for (const file of listFiles(root)) {
      const ext = path.extname(file).toLowerCase();
      if (ext === ".in") {
        const key = path.join(root, path.basename(file, ext));
        groups.set(key, { ...(groups.get(key) || {}), input: file });
      } else if ([".ans", ".out"].includes(ext)) {
        const key = path.join(root, path.basename(file, ext));
        groups.set(key, { ...(groups.get(key) || {}), output: file });
      }
    }
  }
  const samples = [];
  for (const [key, pair] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!pair.input || !pair.output) continue;
    const input = readSampleText(pair.input);
    const output = readSampleText(pair.output);
    if (input && output) samples.push({ input, output });
    if (samples.length >= 2) break;
  }
  return samples;
}

function countTests(dataDir) {
  const inputs = listFiles(dataDir).filter((file) => /\.in$/i.test(path.basename(file)));
  if (inputs.length) return inputs.length;
  return readSamples(dataDir).length;
}

function shortestAcceptedLines(problemDir) {
  const accepted = path.join(problemDir, "submissions", "accepted");
  let best = Number.POSITIVE_INFINITY;
  for (const file of listFiles(accepted)) {
    let lines;
    try {
      lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter((line) => line.trim().length).length;
    } catch {
      continue;
    }
    if (lines > 0 && lines < best) best = lines;
  }
  return Number.isFinite(best) ? best : 0;
}

function tierForLines(lines) {
  if (!lines) return "UNRATED";
  if (lines < 20) return "SUPER_EASY";
  if (lines <= 40) return "EASY";
  if (lines <= 75) return "MEDIUM";
  return "HARD";
}

function titleFromTex(raw) {
  const match = String(raw || "").match(/\\problemname\s*\{([^{}]*)\}/);
  return match ? normalizeText(match[1]) : "";
}

function sourceContest(problemDir, archiveRoot, yaml) {
  const fromYaml = yamlGet(yaml, "source.name") || yamlGet(yaml, "source");
  if (fromYaml && fromYaml !== "default") return fromYaml;
  let dir = path.dirname(problemDir);
  while (dir.startsWith(archiveRoot) && dir !== archiveRoot) {
    const contestYaml = path.join(dir, "contest.yaml");
    if (fs.existsSync(contestYaml)) {
      const name = yamlGet(fs.readFileSync(contestYaml, "utf8"), "name");
      if (name) return name;
    }
    dir = path.dirname(dir);
  }
  return prettyName(path.relative(archiveRoot, problemDir).split(path.sep)[0]);
}

function inspectProblem(problemDir, archiveRoot, options) {
  const rel = path.relative(archiveRoot, problemDir).split(path.sep).join("/");
  const id = crypto.createHash("sha256").update(rel).digest("hex").slice(0, 16);
  const yamlFile = path.join(problemDir, "problem.yaml");
  const yaml = fs.existsSync(yamlFile) ? fs.readFileSync(yamlFile, "utf8") : "";
  const dataDir = path.join(problemDir, "data");
  const validation = yamlGet(yaml, "validation").toLowerCase();
  const type = yamlGet(yaml, "type").toLowerCase();

  if (fs.existsSync(path.join(problemDir, "output_validators"))) return { reason: "custom_checker", id, rel };
  if (validation && !["default", "standard", "none", "pass-fail"].includes(validation)) {
    return { reason: "custom_checker", id, rel };
  }
  if (type.includes("interactive")) return { reason: "interactive", id, rel };
  if (hasFloatingPointOutput(dataDir)) return { reason: "floating_point_output", id, rel };

  const bytes = dirSize(dataDir);
  if (bytes > options.maxDataMb * 1024 * 1024) return { reason: "data_too_large", id, rel };

  const candidates = statementCandidates(problemDir);
  const statement = readStatement(candidates, options.statementLimit);
  if (!statement) return { reason: "no_readable_statement", id, rel };

  const samples = readSamples(dataDir);
  if (!samples.length) return { reason: "no_samples", id, rel };

  const solutionLines = shortestAcceptedLines(problemDir);
  const title =
    yamlGet(yaml, "name.en") ||
    titleFromTex(fs.existsSync(statement.file) ? fs.readFileSync(statement.file, "utf8") : "") ||
    prettyName(path.basename(problemDir));

  return {
    problem: {
      id,
      title,
      sourceContest: sourceContest(problemDir, archiveRoot, yaml),
      localPath: rel,
      estimatedTier: tierForLines(solutionLines),
      solutionLines,
      testCount: countTests(dataDir),
      testSizeKb: Math.round((bytes / 1024) * 10) / 10,
      statementText: statement.text,
      samples,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(args.archive)) throw new Error(`Archive not found: ${args.archive}`);
  const options = { maxDataMb: args.maxDataMb, statementLimit: MAX_STATEMENT_CHARS };
  const dirs = findProblemDirs(args.archive);
  const problems = [];
  const excluded = {};
  for (const dir of dirs) {
    const result = inspectProblem(dir, args.archive, options);
    if (result.reason) excluded[result.reason] = (excluded[result.reason] || 0) + 1;
    else problems.push(result.problem);
  }
  problems.sort((a, b) => a.localPath.localeCompare(b.localPath));
  const byTier = { SUPER_EASY: 0, EASY: 0, MEDIUM: 0, HARD: 0, UNRATED: 0 };
  for (const problem of problems) byTier[problem.estimatedTier]++;
  const catalog = {
    version: 1,
    archiveRoot: args.archive,
    generatedAt: new Date().toISOString(),
    filters: {
      maxDataMb: args.maxDataMb,
      requireStatement: true,
      requireSamples: true,
      excludeCustomCheckers: true,
      excludeFloatingPointOutputs: true,
    },
    counts: { scanned: dirs.length, compatible: problems.length, byTier, excluded },
    problems,
  };
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(catalog, null, 2) + "\n");

  console.log(`Wrote ${args.out}`);
  console.log(`Scanned ${dirs.length} problems; ${problems.length} compatible.`);
  console.log("By tier: " + Object.entries(byTier).map(([k, v]) => `${k}=${v}`).join(", "));
  console.log("Excluded: " + (Object.entries(excluded).map(([k, v]) => `${k}=${v}`).join(", ") || "none"));
}

export { findProblemDirs, inspectProblem, tierForLines, yamlGet };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
