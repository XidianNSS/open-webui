import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const build = resolve(process.argv[2] ?? 'build');
const entryDir = resolve(build, '_app/immutable/entry');
const shell = readFileSync(resolve(build, 'index.html'), 'utf8');
const app = readdirSync(entryDir).find(
	(file) => /^app\..*\.js$/.test(file) && shell.includes(file)
);
if (!existsSync(resolve(build, 'index.html')) || !app) throw new Error('Missing SPA build');
const manifest = readFileSync(resolve(entryDir, app), 'utf8');
for (const route of ['/(app)/bert', '/(app)/collab']) {
	if (!manifest.includes(route)) throw new Error(`Missing required page route: ${route}`);
}
const entries = readdirSync(entryDir).filter((file) => file.endsWith('.js'));
if (!entries.some((file) => readFileSync(resolve(build, 'index.html'), 'utf8').includes(file))) {
	throw new Error('SPA shell does not reference the current entry assets');
}
console.log(JSON.stringify({ build, app, routes: ['/bert', '/collab'], verified: true }));
