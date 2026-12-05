#!/usr/bin/env node
// Place listings that have no GPS point (town level first, then street level).
// --loop keeps running while a crawl is still adding details.
import { execSync } from 'node:child_process';
import { openDb } from '../src/db.js';
import { Geocoder } from '../src/geocode.js';
import { approximateMissingGeo } from '../src/crawler.js';
import { computeDealScores } from '../src/stats.js';

const loop = process.argv.includes('--loop');
const db = openDb();
const g = new Geocoder(db);
const crawling = () => { try { return execSync('pgrep -f "scripts/crawl.js"').toString().trim().length > 0; } catch { return false; } };
do {
  approximateMissingGeo(db);
  await g.run({ streetLevel: !loop || !crawling() });
  computeDealScores(db);
  if (loop && crawling()) await new Promise((r) => setTimeout(r, 60000));
} while (loop && crawling());
if (loop) await g.run({ streetLevel: true });
console.log('geocoding done');
