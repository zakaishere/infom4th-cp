import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findProblemDirs, inspectProblem, tierForLines, yamlGet } from "./build-archive-catalog.mjs";

function put(root, relative, content) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "archive-catalog-"));
  const yaml = (name) => `name:\n  en: ${name}\nsource:\n  name: Test Cup\nvalidation: default\n`;

  for (const slug of ["super", "easy", "custom", "float", "nosample"]) {
    put(root, `${slug}/problem.yaml`, yaml(slug));
    fs.mkdirSync(path.join(root, slug, "data", "sample"), { recursive: true });
    fs.mkdirSync(path.join(root, slug, "submissions", "accepted"), { recursive: true });
    fs.mkdirSync(path.join(root, slug, "problem_statement"), { recursive: true });
    put(
      root,
      `${slug}/problem_statement/problem.en.tex`,
      `\\problemname{${slug}} This is a long enough statement to be readable and catalogued.\n`,
    );
  }

  put(root, "super/data/sample/1.in", "3\n1 2 3\n");
  put(root, "super/data/sample/1.ans", "6\n");
  put(root, "super/data/sample/2.in", "1\n9\n");
  put(root, "super/data/sample/2.ans", "9\n");
  put(root, "super/data/secret/99.in", "SECRET_TOKEN_MUST_NOT_APPEAR\n");
  put(root, "super/data/secret/99.ans", "42\n");
  put(root, "super/submissions/accepted/short.py", "n=int(input())\na=list(map(int,input().split()))\nprint(sum(a))\n");

  put(root, "easy/data/sample/1.in", "2\n");
  put(root, "easy/data/sample/1.ans", "4\n");
  put(root, "easy/submissions/accepted/main.py", Array.from({ length: 25 }, (_, i) => `line_${i} = ${i}`).join("\n"));

  put(root, "custom/output_validators/checker.cpp", "int main() {}\n");
  put(root, "custom/data/sample/1.in", "1\n");
  put(root, "custom/data/sample/1.ans", "1\n");
  put(root, "custom/submissions/accepted/main.py", "print(1)\n");

  put(root, "float/data/sample/1.in", "1\n");
  put(root, "float/data/sample/1.ans", "1.500000\n");
  put(root, "float/submissions/accepted/main.py", "print(1.5)\n");

  put(root, "nosample/data/sample/1.in", "1\n");
  put(root, "nosample/submissions/accepted/main.py", "print(1)\n");

  return root;
}

test("tier thresholds follow the accepted-solution line count", () => {
  assert.equal(tierForLines(0), "UNRATED");
  assert.equal(tierForLines(19), "SUPER_EASY");
  assert.equal(tierForLines(20), "EASY");
  assert.equal(tierForLines(40), "EASY");
  assert.equal(tierForLines(41), "MEDIUM");
  assert.equal(tierForLines(75), "MEDIUM");
  assert.equal(tierForLines(76), "HARD");
});

test("yamlGet reads nested name and source fields", () => {
  const yaml = "name:\n  en: Hello World\nsource:\n  name: Test Cup\nvalidation: default\n";
  assert.equal(yamlGet(yaml, "name.en"), "Hello World");
  assert.equal(yamlGet(yaml, "source.name"), "Test Cup");
  assert.equal(yamlGet(yaml, "validation"), "default");
});

test("scanner classifies compatible and excluded problems", () => {
  const root = fixture();
  try {
    const dirs = findProblemDirs(root);
    assert.equal(dirs.length, 5);
    const options = { maxDataMb: 16, statementLimit: 12000 };
    const results = new Map(dirs.map((dir) => [path.basename(dir), inspectProblem(dir, root, options)]));

    assert.equal(results.get("super").problem.estimatedTier, "SUPER_EASY");
    assert.equal(results.get("super").problem.solutionLines, 3);
    assert.equal(results.get("super").problem.sourceContest, "Test Cup");
    assert.equal(results.get("super").problem.samples.length, 2);
    assert.equal(results.get("super").problem.testCount, 3);
    assert.equal(results.get("easy").problem.estimatedTier, "EASY");

    assert.equal(results.get("custom").reason, "custom_checker");
    assert.equal(results.get("float").reason, "floating_point_output");
    assert.equal(results.get("nosample").reason, "no_samples");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("catalog entries never include secret test data and ids are stable", () => {
  const root = fixture();
  try {
    const options = { maxDataMb: 16, statementLimit: 12000 };
    const dir = path.join(root, "super");
    const first = inspectProblem(dir, root, options).problem;
    const second = inspectProblem(dir, root, options).problem;
    assert.equal(first.id, second.id);
    assert.match(first.id, /^[0-9a-f]{16}$/);
    assert.ok(!JSON.stringify(first).includes("SECRET_TOKEN_MUST_NOT_APPEAR"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
