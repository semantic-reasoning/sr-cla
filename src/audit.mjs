import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { policy, verifyDocument, validateRecord } from './policy.mjs';
for (const a of policy.agreements) {
  verifyDocument(a, readFileSync(new URL(`../${a.path}`, import.meta.url)));
  const directory = new URL(`../signatures/${a.scope}/`, import.meta.url);
  if (!existsSync(directory)) continue;
  for (const file of readdirSync(directory)) {
    if (!/^[1-9]\d*\.json$/.test(file)) throw new Error('Unexpected registry filename.');
    validateRecord(JSON.parse(readFileSync(new URL(file, directory))), Number(file.slice(0, -5)), a.scope);
  }
}
console.log('Agreement hashes and signature records verified.');
