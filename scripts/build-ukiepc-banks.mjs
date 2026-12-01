// Package the normalised UKIEPC problems into per-year import banks.
// The full archive has ~436 MiB of tests, so each problem keeps its samples and
// as many hidden tests as fit in a 4 MiB budget (the platform allows 16 MiB).
// Usage: node scripts/build-ukiepc-banks.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProblemBank, writeProblemBank } from './package-problem-bank.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'examples', 'ukiepc');
const problemsDir = path.join(root, 'problems');
const banksDir = path.join(root, 'banks');
const stagingRoot = path.join(banksDir, 'staging');

const PER_PROBLEM_BUDGET = 3 * 1024 * 1024;
const MAX_SINGLE_TEST = 1024 * 1024;

const copy = (source, target) => {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
};

function build() {
  const index = JSON.parse(fs.readFileSync(path.join(problemsDir, 'index.json'), 'utf8'));
  fs.rmSync(stagingRoot, { recursive: true, force: true });
  fs.mkdirSync(banksDir, { recursive: true });

  const years = [...new Set(index.map(p => p.year))].sort();
  for (const year of years) {
    const staging = path.join(stagingRoot, year);
    let skipped = 0;
    for (const item of index.filter(p => p.year === year)) {
      const source = path.join(problemsDir, item.slug);
      const meta = JSON.parse(fs.readFileSync(path.join(source, 'problem.json'), 'utf8'));
      let bytes = 0;
      const tests = [];
      for (const test of meta.tests) {
        const size = fs.statSync(path.join(source, test.input)).size + fs.statSync(path.join(source, test.expected)).size;
        if (size > MAX_SINGLE_TEST) { skipped++; continue; }
        if (!test.sample && bytes + size > PER_PROBLEM_BUDGET) { skipped++; continue; }
        bytes += size;
        copy(path.join(source, test.input), path.join(staging, item.slug, test.input));
        copy(path.join(source, test.expected), path.join(staging, item.slug, test.expected));
        tests.push({ input: test.input, expected: test.expected, sample: test.sample });
      }
      copy(path.join(source, meta.referenceFile), path.join(staging, item.slug, meta.referenceFile));
      fs.writeFileSync(path.join(staging, item.slug, 'problem.json'), JSON.stringify({ ...meta, tests,
        source: meta.source + `\n\nIncluded tests: ${tests.length} of ${meta.tests.length} (large tests omitted to fit the 64 MiB bank limit).`
      }, null, 2) + '\n');
    }
    const bank = buildProblemBank(staging);
    const output = path.join(banksDir, `ukiepc-${year}.import.json`);
    const sizes = writeProblemBank(bank, output);
    console.log(`${year}: ${bank.problems.length} problems, ${bank.problems.reduce((n, p) => n + p.tests.length, 0)} tests, ${skipped} omitted - ${(sizes.bytes / 1048576).toFixed(1)} MiB JSON / ${(sizes.compressedBytes / 1048576).toFixed(1)} MiB gzip`);
  }
  fs.rmSync(stagingRoot, { recursive: true, force: true });
}

build();
