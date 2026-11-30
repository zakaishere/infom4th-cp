// Normalise the downloaded UKIEPC archives into the repository's example format.
// Usage: node scripts/build-ukiepc-problems.mjs
// Input:  examples/ukiepc/extracted/<year>/...
// Output: examples/ukiepc/problems/<year>-<slug>/{problem.json,README.md,statement.tex,solutions/,tests/}
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'examples', 'ukiepc');
const extracted = path.join(root, 'extracted');
const output = path.join(root, 'problems');
const ARCHIVE_BASE = 'https://archive.algo.is/icpc/nwerc/ukiepc';
const MAX_PASTE_BYTES = 4 * 1024 * 1024;

function walk(dir, predicate, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (predicate(entry, full)) results.push(full);
      walk(full, predicate, results);
    }
  }
  return results;
}

function stripComments(tex) {
  return tex.split(/\r?\n/).filter(line => !/^\s*%/.test(line)).join('\n');
}

function flattenMath(math) {
  return math
    .replace(/\\times/g, 'x').replace(/\\cdot/g, '*')
    .replace(/\\leq|\\le\b/g, '<=').replace(/\\geq|\\ge\b/g, '>=')
    .replace(/\\neq/g, '!=')
    .replace(/\\ldots|\\cdots|\\dots/g, '...')
    .replace(/\\,|\\;|\\!|\\quad|\\qquad/g, ' ')
    .replace(/\\text\{([^}]*)\}/g, '$1')
    .replace(/\\mathrm\{([^}]*)\}/g, '$1')
    .replace(/\^\{([^}]*)\}/g, '^$1').replace(/_\{([^}]*)\}/g, '_$1')
    .replace(/[{}]/g, '').replace(/\\/g, '');
}

function texToText(tex) {
  // \maxn and friends are often defined just above the body.
  const definitions = new Map();
  for (const match of tex.matchAll(/\\renewcommand\{\\(\w+)\}\{([^}]*)\}/g)) definitions.set(match[1], match[2]);
  for (const match of tex.matchAll(/\\(?:providecommand|newcommand)\{\\(\w+)\}(?:\[\d+\])?\{([^}]*)\}/g)) {
    if (!definitions.has(match[1]) && match[2]) definitions.set(match[1], match[2]);
  }
  for (const match of tex.matchAll(/\\providecommand\\(\w+)\{([^}]*)\}/g)) {
    if (!definitions.has(match[1]) && match[2]) definitions.set(match[1], match[2]);
  }
  let body = stripComments(tex);
  body = body.replace(/\\begin\{figure\*?\}[\s\S]*?\\end\{figure\*?\}/g, ' ');
  body = body.replace(/\\(?:includegraphics|label|centering|caption)(?:\[[^\]]*\])?(?:\{[^}]*\})+/g, ' ');
  body = body.replace(/\\(?:providecommand|newcommand|renewcommand)(?:\{\\[\w]+\})?(?:\[\d+\])?\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, ' ');
  body = body.replace(/\\section\*?\{Input\}/gi, '\n@@INPUT@@\n');
  body = body.replace(/\\section\*?\{Output\}/gi, '\n@@OUTPUT@@\n');
  body = body.replace(/\\section\*?\{[^{}]*\}/g, ' ');
  body = body.replace(/\\(?:begin|end)\{(?:itemize|enumerate|center|quote|description|frame|columns|column|tikzpicture)\}/g, ' ');
  body = body.replace(/\\item\b/g, '\n- ');
  body = body.replace(/\\(?:textbf|textit|emph|texttt|textsc|underline)\{([^}]*)\}/g, '$1');
  body = body.replace(/\\problemname\{([^}]*)\}/g, '$1');
  for (const [name, value] of definitions) body = body.split('\\' + name).join(value);
  body = body.replace(/\$([^$]*)\$/g, (_, math) => flattenMath(math));
  body = body.replace(/\\problemname\{([^}]*)\}/g, '$1');
  body = body.replace(/\\paragraph\*?\{[^{}]*\}/g, ' ');
  body = body.replace(/\\(?:begin|end)\{[a-zA-Z*]+\}/g, ' ');
  body = body.replace(/\{\s*\}/g, ' ');
  body = body.replace(/\\\w+\b/g, ' ');
  body = body.replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').replace(/\{\s*\}/g, ' ').trim();
  return body;
}

function splitStatement(text) {
  const input = text.indexOf('@@INPUT@@');
  const output = text.indexOf('@@OUTPUT@@');
  const statement = (input >= 0 ? text.slice(0, input) : output >= 0 ? text.slice(0, output) : text).trim();
  const inputText = input >= 0 ? text.slice(input + 9, output >= 0 ? output : undefined).trim() : '';
  const outputText = output >= 0 ? text.slice(output + 10).trim() : '';
  return { statement, inputText, outputText };
}

function readYamlName(file) {
  if (!fs.existsSync(file)) return '';
  const line = fs.readFileSync(file, 'utf8').split(/\r?\n/).find(l => /^name:\s*/.test(l));
  return line ? line.replace(/^name:\s*/, '').trim().replace(/^["']|["']$/g, '') : '';
}

function languageFor(file) {
  const ext = path.extname(file).toLowerCase();
  if (['.cc', '.cpp', '.cxx', '.c++', '.hpp'].includes(ext)) return 'CPP';
  if (ext === '.c') return 'C';
  if (['.py', '.py2', '.py3'].includes(ext)) return 'PYTHON';
  if (ext === '.java') return 'JAVA';
  if (['.js', '.mjs'].includes(ext)) return 'JAVASCRIPT';
  if (ext === '.go') return 'GO';
  return '';
}

const languageRank = { CPP: 0, C: 1, PYTHON: 2, JAVA: 3, JAVASCRIPT: 4, GO: 5 };

function collectTests(problemDir) {
  const dataDir = path.join(problemDir, 'data');
  const tests = [];
  if (!fs.existsSync(dataDir)) return tests;
  for (const group of fs.readdirSync(dataDir, { withFileTypes: true })) {
    if (!group.isDirectory() || group.name === 'bad') continue; // bad inputs are validator tests
    const dir = path.join(dataDir, group.name);
    const sample = group.name === 'sample';
    for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.in')).sort()) {
      const ans = ['ans', 'out'].map(ext => path.join(dir, name.replace(/\.in$/, '.' + ext))).find(fs.existsSync);
      if (!ans) continue; // custom-output problems have no fixed answer
      tests.push({ input: path.join(dir, name), expected: ans, sample });
    }
  }
  tests.sort((a, b) => Number(b.sample) - Number(a.sample) || a.input.localeCompare(b.input));
  return tests;
}

function copyFile(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

function build() {
  if (!fs.existsSync(extracted)) throw new Error('No extracted archive at ' + extracted);
  const problemDirs = walk(extracted, (entry, full) => entry.name === 'submissions' && fs.existsSync(path.join(full, 'accepted')))
    .map(submissions => path.dirname(submissions));
  fs.mkdirSync(output, { recursive: true });
  const index = [];

  for (const problemDir of problemDirs.sort()) {
    const relative = path.relative(extracted, problemDir).split(path.sep);
    const year = relative.find(p => /^20\d\d$/.test(p));
    if (!year) continue;
    const slug = `${year}-${path.basename(problemDir).toLowerCase()}`;
    const yamlName = readYamlName(path.join(problemDir, 'problem.yaml'));
    const statementDir = path.join(problemDir, 'problem_statement');
    const texFiles = fs.existsSync(statementDir)
      ? fs.readdirSync(statementDir).filter(n => /^problem\..*\.tex$/.test(n)).sort()
      : [];
    const texFile = texFiles.find(n => n === 'problem.en.tex') ?? texFiles[0];
    const tex = texFile ? fs.readFileSync(path.join(statementDir, texFile), 'utf8') : '';
    const texName = (tex.match(/\\problemname\{([^}]*)\}/) || [])[1] ?? '';
    const title = yamlName || texName || path.basename(problemDir);
    const { statement, inputText, outputText } = splitStatement(texToText(tex));

    const solutionFiles = fs.readdirSync(path.join(problemDir, 'submissions', 'accepted'))
      .filter(n => languageFor(n) && fs.statSync(path.join(problemDir, 'submissions', 'accepted', n)).isFile())
      .sort();
    const referenceFile = [...solutionFiles].sort((a, b) =>
      (languageRank[languageFor(a)] ?? 99) - (languageRank[languageFor(b)] ?? 99) || a.localeCompare(b))[0];
    if (!referenceFile) throw new Error('No accepted solution for ' + problemDir);

    const editorialFile = ['solution.tex', 'editorial.tex', 'explanation.tex']
      .map(n => path.join(statementDir, n)).find(fs.existsSync);
    const explanation = editorialFile ? texToText(fs.readFileSync(editorialFile, 'utf8')) : '';
    const yaml = fs.existsSync(path.join(problemDir, 'problem.yaml')) ? fs.readFileSync(path.join(problemDir, 'problem.yaml'), 'utf8') : '';
    const floatFlag = /float_(?:absolute_|relative_)?tolerance/.test(yaml);
    const customValidation = /validation:\s*custom/.test(yaml);
    const source = `UKIEPC ${year} archive: ${ARCHIVE_BASE}/${year}/ (original data: ${path.relative(extracted, problemDir).replaceAll(path.sep, '/')})`;

    const target = path.join(output, slug);
    fs.mkdirSync(path.join(target, 'tests'), { recursive: true });
    fs.mkdirSync(path.join(target, 'solutions'), { recursive: true });
    const sources = [];
    if (texFile) copyFile(path.join(statementDir, texFile), path.join(target, 'statement.tex'));
    for (const name of solutionFiles) copyFile(path.join(problemDir, 'submissions', 'accepted', name), path.join(target, 'solutions', name));
    if (editorialFile) copyFile(editorialFile, path.join(target, 'editorial.tex'));

    const tests = [];
    let paste = '';
    let pasteBytes = 0;
    for (const [i, test] of collectTests(problemDir).entries()) {
      const num = String(i + 1).padStart(2, '0');
      const inputFile = `tests/${num}.in`, outputFile = `tests/${num}.out`;
      copyFile(test.input, path.join(target, inputFile));
      copyFile(test.expected, path.join(target, outputFile));
      tests.push({ input: inputFile, expected: outputFile, sample: test.sample });
      const input = fs.readFileSync(test.input, 'utf8'), expected = fs.readFileSync(test.expected, 'utf8');
      const bytes = Buffer.byteLength(input) + Buffer.byteLength(expected) + 10;
      if (pasteBytes + bytes <= MAX_PASTE_BYTES) {
        paste += input.trimEnd() + '\n---\n' + expected.trimEnd() + '\n===\n';
        pasteBytes += bytes;
      }
    }
    if (paste) fs.writeFileSync(path.join(target, 'tests-paste.txt'), paste);

    const notes = [source, floatFlag ? 'Original checker uses floating-point tolerance; TOKENS is only an approximation. Review before judging.' : '',
      customValidation ? 'Original problem uses a custom output validator; fixed answers here may be incomplete. Review before judging.' : '',
      explanation ? 'Editorial: see editorial.tex.' : ''].filter(Boolean).join('\n\n');
    const manifest = {
      slug, title, difficulty: 'MEDIUM', tags: ['ukiepc', String(year)],
      timeLimitMs: 2000, memoryLimitMb: 256, checker: 'TOKENS',
      languages: [...new Set(['CPP', 'C', 'PYTHON', 'JAVA', languageFor(referenceFile)].filter(Boolean))],
      statement: statement || `See statement.tex (UKIEPC ${year} problem ${path.basename(problemDir)}).`,
      inputFormat: inputText || 'See statement.tex.', outputFormat: outputText || 'See statement.tex.',
      constraints: inputText.slice(0, 1200) || 'See statement.tex.',
      explanation: explanation.slice(0, 4000),
      source, tests,
      referenceLanguage: languageFor(referenceFile), referenceFile: 'solutions/' + referenceFile,
      license: 'CC BY-SA 3.0 (see the original archive)'
    };
    fs.writeFileSync(path.join(target, 'problem.json'), JSON.stringify(manifest, null, 2) + '\n');
    fs.writeFileSync(path.join(target, 'README.md'), [
      `# ${title}`,
      '',
      `- Source: ${source}`,
      `- Original statement: [statement.tex](./statement.tex)`,
      `- Accepted solutions: ${solutionFiles.length} file(s) in [solutions/](./solutions/); reference: \`${referenceFile}\` (${languageFor(referenceFile)}).`,
      `- Tests: ${tests.length} (${tests.filter(t => t.sample).length} samples), in [tests/](./tests/) as \`NN.in\` / \`NN.out\`.`,
      `- Manifest: [problem.json](./problem.json) for \`scripts/package-problem-bank.mjs\`.`,
      '',
      ...(floatFlag ? ['> The original checker accepts floating-point answers with tolerance. The manifest uses TOKENS; use custom checking or review manually.', ''] : []),
      ...(customValidation ? ['> The original problem uses a custom output validator. Some valid answers may differ from the stored outputs.', ''] : [])
    ].join('\n'));
    index.push({ slug, title, year, tests: tests.length, samples: tests.filter(t => t.sample).length, solutions: solutionFiles.length });
    console.log(`${slug.padEnd(28)} ${String(tests.length).padStart(3)} tests  ${solutionFiles.length} accepted solutions`);
  }

  fs.writeFileSync(path.join(output, 'index.json'), JSON.stringify(index.sort((a, b) => a.slug.localeCompare(b.slug)), null, 2) + '\n');
  console.log(`\n${index.length} problems, ${index.reduce((n, p) => n + p.tests, 0)} tests -> ${output}`);
}

build();
