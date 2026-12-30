#!/usr/bin/env node
// Photograph the creator's starting faces for its gallery, from the same
// values the app applies (app/src/features/creator/faceFeatures.ts).
//
//   node preview/faces.mjs --runtime /tmp/runtime.js [--glb <file>] [--textures <dir>] [--out <dir>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, '..', '..', '..', 'app');
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'selv-faces-'));
const bundle = path.join(tmp, 'faces.mjs');
execFileSync('npx', ['esbuild', path.join(app, 'src/features/creator/faceFeatures.ts'), '--format=esm', `--outfile=${bundle}`], { stdio: 'ignore' });
const { STARTING_FACES } = await import(pathToFileURL(bundle));

const config = path.join(tmp, 'shots.json');
fs.writeFileSync(config, JSON.stringify({
  size: [180, 200],
  shots: STARTING_FACES.map(({ id, face }) => ({
    name: `face-${id}`,
    // hair off the face and one mid skin tone, so the pictures differ only in the face
    wear: { character: { hairStyle: 'ponytail', skinTone: '#C68A5F', hairColor: '#2B1D16', eyebrowColor: '#2B1D16', face }, outfit: {} },
    cam: { pos: [0.16, 1.585, 0.84], target: [0, 1.555, 0.03], fov: 18 },
  })),
}));
execFileSync('node', [path.join(here, 'render.mjs'), '--jpg', '--config', config, '--runtime', arg('runtime'),
  '--glb', arg('glb', path.join(app, 'assets/avatar/selv-human.glb')),
  '--textures', arg('textures', path.join(app, 'assets/avatar')),
  '--out', arg('out', path.join(app, 'assets/faces'))], { stdio: 'inherit' });
fs.rmSync(tmp, { recursive: true });
