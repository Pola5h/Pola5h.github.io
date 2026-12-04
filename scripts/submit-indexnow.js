#!/usr/bin/env node
/**
 * scripts/submit-indexnow.js
 * Submits site URLs to the IndexNow API (Bing, Yandex, Seznam, Naver, etc.).
 *
 * Usage:
 *   node scripts/submit-indexnow.js                  # Submit all URLs from sitemap.xml
 *   node scripts/submit-indexnow.js --all            # Submit all URLs from sitemap.xml
 *   node scripts/submit-indexnow.js --changed [ref]  # Submit only HTML URLs changed since ref (default: HEAD~1)
 *   node scripts/submit-indexnow.js <url1> [url2...] # Submit specific URLs
 *   Add --dry-run to preview payload without sending.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const INDEXNOW_KEY = 'f7adddcbdbfe4ed9a40bdb081e127875';
const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';

function getHost() {
  const cnamePath = path.join(ROOT_DIR, 'CNAME');
  if (fs.existsSync(cnamePath)) {
    const host = fs.readFileSync(cnamePath, 'utf8').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
    if (host) return host;
  }

  const sitemapPath = path.join(ROOT_DIR, 'sitemap.xml');
  if (fs.existsSync(sitemapPath)) {
    const xml = fs.readFileSync(sitemapPath, 'utf8');
    const match = xml.match(/<loc>https?:\/\/([^/<]+)/i);
    if (match && match[1]) return match[1].trim();
  }

  return 'polash.link';
}

function getUrlsFromSitemap() {
  const sitemapPath = path.join(ROOT_DIR, 'sitemap.xml');
  if (!fs.existsSync(sitemapPath)) {
    throw new Error('sitemap.xml not found. Run `npm run build:sitemap` first.');
  }

  const xml = fs.readFileSync(sitemapPath, 'utf8');
  const urls = [];
  const regex = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let match;
  while ((match = regex.exec(xml)) !== null) {
    urls.push(match[1].trim());
  }
  return [...new Set(urls)];
}

function filePathToUrl(relPath, host) {
  const normalized = relPath.replace(/\\/g, '/');
  const fullPath = path.join(ROOT_DIR, normalized);

  // Skip non-public folders and 404
  if (
    normalized === '404.html' ||
    normalized.startsWith('partials/') ||
    normalized.startsWith('scripts/') ||
    normalized.startsWith('node_modules/') ||
    normalized.startsWith('.')
  ) {
    return null;
  }

  // If file still exists, read canonical and respect noindex
  if (fs.existsSync(fullPath)) {
    const content = fs.readFileSync(fullPath, 'utf8');
    if (/<meta\s+[^>]*name=["']robots["'][^>]*content=["'][^"']*noindex/i.test(content)) {
      return null;
    }
    const canonicalMatch =
      content.match(/<link\s+[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/i) ||
      content.match(/<link\s+[^>]*href=["']([^"']+)["'][^>]*rel=["']canonical["']/i);
    if (canonicalMatch && canonicalMatch[1]) {
      return canonicalMatch[1].trim();
    }
  }

  // Fallback for deleted files or pages without canonical
  if (normalized === 'index.html') {
    return `https://${host}/`;
  }
  if (normalized.endsWith('/index.html')) {
    return `https://${host}/${normalized.slice(0, -'index.html'.length)}`;
  }
  return `https://${host}/${normalized}`;
}

function getChangedUrls(baseRef, host) {
  const ref = baseRef && !/^0+$/.test(baseRef) ? baseRef : 'HEAD~1';
  let output = '';
  try {
    output = execSync(`git diff --name-only ${ref} HEAD`, {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    });
  } catch (err) {
    console.warn(`Could not diff against ${ref}; falling back to sitemap.xml.`);
    return getUrlsFromSitemap();
  }

  const files = output
    .split('\n')
    .map((f) => f.trim())
    .filter((f) => f.endsWith('.html'));

  const urls = files
    .map((f) => filePathToUrl(f, host))
    .filter(Boolean);

  return [...new Set(urls)];
}

function submitToIndexNow(payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const url = new URL(INDEXNOW_ENDPOINT);

    const req = https.request(
      {
        hostname: url.hostname,
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body)
        }
      },
      (res) => {
        let responseBody = '';
        res.on('data', (chunk) => {
          responseBody += chunk;
        });
        res.on('end', () => {
          resolve({ statusCode: res.statusCode, body: responseBody });
        });
      }
    );

    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function main() {
  const rawArgs = process.argv.slice(2);
  const dryRun = rawArgs.includes('--dry-run');
  const args = rawArgs.filter((a) => a !== '--dry-run');

  const host = getHost();
  const keyFile = path.join(ROOT_DIR, `${INDEXNOW_KEY}.txt`);
  if (!fs.existsSync(keyFile)) {
    throw new Error(`Key file ${INDEXNOW_KEY}.txt is missing in project root.`);
  }

  let urlList = [];
  if (args[0] === '--changed') {
    urlList = getChangedUrls(args[1], host);
  } else if (args.length === 0 || args[0] === '--all') {
    urlList = getUrlsFromSitemap();
  } else {
    urlList = args.filter((a) => a.startsWith('http://') || a.startsWith('https://'));
  }

  // Keep only URLs belonging to this host
  urlList = urlList.filter((u) => {
    try {
      return new URL(u).hostname === host;
    } catch {
      return false;
    }
  });

  if (urlList.length === 0) {
    console.log('No eligible URLs to submit to IndexNow.');
    return;
  }

  const payload = {
    host,
    key: INDEXNOW_KEY,
    keyLocation: `https://${host}/${INDEXNOW_KEY}.txt`,
    urlList
  };

  console.log(`IndexNow host : ${payload.host}`);
  console.log(`Key location  : ${payload.keyLocation}`);
  console.log(`URLs (${urlList.length}):`);
  for (const u of urlList) {
    console.log(`  - ${u}`);
  }

  if (dryRun) {
    console.log('\n[Dry Run] Request not sent.');
    return;
  }

  const { statusCode, body } = await submitToIndexNow(payload);
  console.log(`\nIndexNow response: HTTP ${statusCode}${body ? ` — ${body}` : ''}`);

  if (statusCode !== 200 && statusCode !== 202) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`IndexNow error: ${err.message}`);
  process.exit(1);
});
