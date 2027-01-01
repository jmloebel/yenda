#!/usr/bin/env node
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';

const root = process.cwd();
const overlay = existsSync(join(root, 'release/community/README.md')) ? 'release/community/' : '';
const tracked = execFileSync('git', ['ls-files', '-z'], {cwd: root}).toString().split('\0').filter(Boolean);
const docs = tracked.filter(path => overlay ? path.startsWith(overlay) && path.endsWith('.md') : path.endsWith('.md') && !path.startsWith('public/'));
const errors = [];
for (const source of docs) {
    const path = source.slice(overlay.length), text = readFileSync(join(root, source), 'utf8');
    for (const match of text.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
        const target = match[1].replace(/^<|>$/g, '').split('#')[0];
        if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
        const relative = join(dirname(path), decodeURIComponent(target));
        if (!existsSync(join(root, overlay, relative)) && !(overlay && existsSync(join(root, relative)))) errors.push(`${path}: missing link ${target}`);
    }
    if (/\/(?:Users|home)\/[a-z]/.test(text)) errors.push(`${path}: workstation path requires review`);
}
if (!docs.length) errors.push('No community documentation found.');
if (errors.length) throw new Error(errors.join('\n'));
console.log(`Checked ${docs.length} community documents and their local file links.`);
