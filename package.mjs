import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const versions = JSON.parse(await readFile('versions.json', 'utf8'));
// The version must agree in all three places before anything is packed.
if (pkg.version !== manifest.version || versions[manifest.version] !== manifest.minAppVersion)
  throw new Error(`Version mismatch: manifest ${manifest.version}, package.json ${pkg.version}, versions.json ${versions[manifest.version]} (minAppVersion ${manifest.minAppVersion}).`);
// Manual install: unzip into <vault>/.obsidian/plugins/, giving plugins/<id>/.
const directory = `dist/${manifest.id}`;
const zip = `loxovi-obsidian-${manifest.version}.zip`;
await rm(directory, { recursive: true, force: true });
await rm(`dist/${zip}`, { force: true });
await mkdir(directory, { recursive: true });
for (const file of ['manifest.json', 'styles.css']) await copyFile(file, `${directory}/${file}`);
await copyFile('dist/main.js', `${directory}/main.js`);
execFileSync('zip', ['-qr', zip, manifest.id], { cwd: 'dist' });
console.log(`dist/${zip}`);
