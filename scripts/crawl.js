#!/usr/bin/env node
// Usage: node scripts/crawl.js [--mode full|newest|details] [--county bratislavsky-kraj,...]
//        [--category byty,...] [--transaction predaj,prenajom] [--detail-limit N] [--concurrency N]
import { Crawler } from '../src/crawler.js';

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const list = (v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);

const geocode = !args.includes('--no-geocode');
const crawler = new Crawler({ concurrency: Number(opt('concurrency', 4)) });
const stats = await crawler.run({
  mode: opt('mode', 'full'),
  scope: { counties: list(opt('county')), categories: list(opt('category')), transactions: list(opt('transaction')) },
  geocode,
  reverse: args.includes('--reverse'),
  detailLimit: opt('detail-limit') ? Number(opt('detail-limit')) : undefined,
});
console.log('done', stats);
