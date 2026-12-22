// First paint: supabase-js comes from the CDN and pulls in more files after it. Without hints the browser learns about them one level at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const api = readFileSync(new URL('../js/api.js', import.meta.url), 'utf8');
const version = api.match(/supabase-js@([\d.]+)\/\+esm/)[1];
const preloads = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)].map((m) => m[1]);
const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
const scriptSrc = csp.match(/script-src ([^;]+)/)[1].split(' ');

test('PL-01 the supabase-js file and the files it imports are preloaded, at the version api.js uses', () => {
  assert.ok(preloads.includes(`https://cdn.jsdelivr.net/npm/@supabase/supabase-js@${version}/+esm`));
  for (const part of ['auth-js', 'functions-js', 'postgrest-js', 'realtime-js', 'storage-js']) {
    assert.ok(preloads.includes(`https://cdn.jsdelivr.net/npm/@supabase/${part}@${version}/+esm`), part);
  }
  // shortcut: this list is supabase-js 2.120.0's import tree; re-read it (the first lines of each +esm file) on every supabase-js bump
  for (const dep of ['tslib@2.8.1', 'iceberg-js@0.8.1', '@supabase/phoenix@0.4.5']) assert.ok(preloads.includes(`https://cdn.jsdelivr.net/npm/${dep}/+esm`), dep);
});

test('PL-02 every preload is a file the Content-Security-Policy lets scripts load, and the CDN connection starts early', () => {
  for (const href of preloads) assert.ok(scriptSrc.some((s) => href.startsWith(s)), href);
  assert.match(html, /<link rel="preconnect" href="https:\/\/cdn\.jsdelivr\.net" crossorigin>/);
});
