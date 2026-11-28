#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifacts = path.join(root, 'artifacts');
const expected = [
  'prototype-desktop-light.png',
  'prototype-tablet-1024.png',
  'prototype-tablet-768.png',
  'prototype-markdown.png',
  'prototype-wrap-long.png',
  'prototype-conflict-diff.png',
  'prototype-authorization.png',
  'prototype-empty.png',
  'prototype-desktop-dark.png',
  'prototype-mobile-light.png',
  'prototype-mobile-files.png',
  'prototype-mobile-conflict.png',
];
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const result = [];
let failed = false;
for (const name of expected) {
  const file = path.join(artifacts, name);
  if (!fs.existsSync(file)) {
    result.push({ name, status: 'missing' });
    failed = true;
    continue;
  }
  const data = fs.readFileSync(file);
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  const valid = data.length > 1000 && data.subarray(0, 8).equals(pngSignature) && width > 0 && height > 0;
  result.push({ name, status: valid ? 'ok' : 'invalid', width, height, bytes: data.length });
  if (!valid) failed = true;
}
console.log(JSON.stringify({ checked: expected.length, result }, null, 2));
if (failed) process.exit(1);
