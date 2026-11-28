#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const required = ['README.md', 'LICENSE', 'NOTICE', 'CONTRIBUTING.md', 'SECURITY.md', '.github/workflows/ci.yml'];
const forbidden = [
  { label: 'private key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { label: 'credential assignment', pattern: /\b(?:access[_-]?token|refresh[_-]?token|client[_-]?secret)\s*[:=]\s*["'][^"'\n]{8,}["']/i },
  { label: 'bearer credential', pattern: /\bBearer\s+[A-Za-z0-9._-]{24,}/ },
  { label: 'local NAS address', pattern: /192\.168\.0\.154/ },
  { label: 'local workspace path', pattern: /\/vol3\/@appshare\/fn-deepseek-harness/ },
  { label: 'local user home', pattern: /\/home\/fn-deepseek-harness/ },
  { label: 'personal test path', pattern: /\/vol1\/1000\/datas\/wangyi/ },
];
const ignoredDirs = new Set(['.git', '.cache', 'node_modules', 'build', 'dist', 'artifacts']);
const textExtensions = new Set(['.go', '.ts', '.tsx', '.js', '.mjs', '.json', '.md', '.sh', '.yml', '.yaml', '.conf', '.manifest', '.example', '.gitignore']);

function trackedFiles() {
  try {
    return execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  } catch {
    const files = [];
    const walk = (directory) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory() && ignoredDirs.has(entry.name)) continue;
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) walk(full);
        else files.push(full);
      }
    };
    walk('.');
    return files;
  }
}

const errors = [];
for (const file of required) {
  if (!fs.existsSync(file)) errors.push(`missing required public file: ${file}`);
}

for (const file of trackedFiles()) {
  if (file === 'scripts/check-public.mjs') continue;
  if (!textExtensions.has(path.extname(file)) && !file.endsWith('.env.example')) continue;
  let source;
  try {
    source = fs.readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  const lines = source.split('\n');
  for (const { label, pattern } of forbidden) {
    lines.forEach((line, index) => {
      if (pattern.test(line)) errors.push(`${file}:${index + 1}: ${label}`);
    });
  }
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`Public check passed: ${trackedFiles().length} files scanned, required documents present, no forbidden local paths or credential patterns found.`);
