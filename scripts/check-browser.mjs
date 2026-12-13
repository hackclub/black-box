#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const base = process.env.BASE_URL ?? 'http://localhost:8766';
const file = (process.argv[2] ?? 'examples/tasks.c').replace(/^\.\//, '');
const steps = process.argv[3] ?? '[{"press":"select"},{"wait":80,"log":"after press"}]';

const code = `async (page) => {
  await page.goto('${base}/test/browser/index.html');
  const result = await page.evaluate(
    ([f, s]) => window.checkFile('/' + f, s),
    ['${file}', ${steps}]
  );
  return JSON.stringify(result);
}`;

const { stdout, stderr } = spawnSync('fx', ['mcp', 'call', 'mcp_playwright_browser_run_code_unsafe', JSON.stringify({ code })], {
  encoding: 'utf8',
});

const text = `${stdout}${stderr}`;
const line = text.slice(text.indexOf('### Result')).split('\n')[1]?.trim() ?? '';

let result;
try {
  result = JSON.parse(JSON.parse(line));
} catch {
  console.error(text.slice(0, 2000));
  process.exit(1);
}

if (!result.ok) {
  console.error(result.errors?.join('\n') ?? JSON.stringify(result));
  process.exit(1);
}

console.log(`display ${result.display}`);
console.log(`tones   ${JSON.stringify(result.tones)}`);
if (result.debugOutput?.length) console.log(`debug   ${JSON.stringify(result.debugOutput.slice(0, 3))}`);
for (const mark of result.marks ?? []) console.log(`${mark.label}: ${mark.display}`);
