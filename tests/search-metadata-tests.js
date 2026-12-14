// Validate what a crawler or share client sees before running JavaScript.
// CI builds before the Node tests. Local source-only runs use the same checks.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '..');
const origin = 'https://' + fs.readFileSync(path.join(root, 'CNAME'), 'utf8').trim();

function checkSite(dir, publicDir) {
  const read = file => fs.readFileSync(path.join(dir, file), 'utf8');
  const html = file => new JSDOM(read(file)).window.document;
  const home = html('index.html');
  const guide = html('how-to-play/index.html');
  const locations = [origin + '/', origin + '/how-to-play/'];
  const sitemap = new JSDOM(read(path.join(publicDir, 'sitemap.xml')), { contentType: 'text/xml' }).window.document;
  assert.equal(sitemap.documentElement.namespaceURI, 'http://www.sitemaps.org/schemas/sitemap/0.9');
  assert.deepEqual([...sitemap.querySelectorAll('url > loc')].map(loc => loc.textContent).sort(), locations);
  assert.ok(read(path.join(publicDir, 'robots.txt')).split(/\r?\n/).includes('Sitemap: ' + origin + '/sitemap.xml'));
  assert.ok(html('auth.html').querySelector('meta[name="robots"][content~="noindex"]'));

  for (const [i, page] of [home, guide].entries()) {
    assert.equal(page.querySelectorAll('h1').length, 1);
    assert.equal(page.querySelectorAll('link[rel="canonical"]').length, 1);
    assert.equal(page.querySelector('link[rel="canonical"]').getAttribute('href'), locations[i]);
    const meta = key => page.querySelector(`meta[property="${key}"], meta[name="${key}"]`)?.getAttribute('content');
    assert.doesNotMatch(meta('robots') ?? '', /noindex/i);
    assert.equal(meta('og:url'), locations[i]);
    assert.equal(meta('og:title'), page.title);
    assert.ok(meta('description'));
    assert.equal(meta('og:description'), meta('description'));
    assert.equal(new URL(meta('og:image')).protocol, 'https:');
    assert.ok(meta('og:image:alt'));
  }
  assert.notEqual(home.title, guide.title);
  assert.ok(home.querySelector('a[href="/how-to-play/"]'));
  assert.ok(guide.querySelector('a[href="/"]'));
  assert.equal(guide.querySelector('script[src]'), null, 'guide should work without game scripts');
  const graph = JSON.parse(home.querySelector('script[type="application/ld+json"]').textContent)['@graph'];
  const site = graph.find(node => node['@type'] === 'WebSite');
  const game = graph.find(node => node['@type'] === 'VideoGame');
  assert.equal(site.mainEntity['@id'], game['@id']);
  assert.equal(site.url, locations[0]);
  assert.equal(game.url, locations[0]);
  assert.equal(game.name, 'SnowGlider');
  assert.equal(game.isAccessibleForFree, true);
  assert.equal(game.image, home.querySelector('meta[name="twitter:image"]').getAttribute('content'));
  assert.equal(game.image, home.querySelector('meta[property="og:image"]').getAttribute('content'));
  console.log('Search and sharing metadata OK in ' + dir);
}

checkSite(root, 'public');
const dist = path.join(root, 'dist');
if (fs.existsSync(path.join(dist, 'index.html'))) checkSite(dist, '.');
