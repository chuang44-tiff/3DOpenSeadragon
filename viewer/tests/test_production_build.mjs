/**
 * test_production_build.mjs — Integration tests for production build
 *
 * Verifies:
 * 1. dist/ directory exists after build
 * 2. index.html exists and contains a <script> tag
 * 3. JS files exist and are non-empty
 * 4. Bundle sizes are within budget (IMPL-DECISION 16)
 * 5. Production build serves correctly (HTTP 200)
 */

import { execSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const viewerDir = join(__dirname, '..');
const distDir = join(viewerDir, 'dist');
const assetsDir = join(distDir, 'assets');

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  PASS: ${message}`);
    passed++;
  } else {
    console.error(`  FAIL: ${message}`);
    failed++;
  }
}

// ---------- Step 1: Build ----------
console.log('Building production bundle...');
try {
  execSync('npx vite build', { cwd: viewerDir, stdio: 'pipe' });
  console.log('Build completed.');
} catch (err) {
  console.error('Build failed:', err.stderr?.toString());
  process.exit(1);
}

// ---------- Step 2: dist/ exists ----------
console.log('\n--- Structure checks ---');
assert(existsSync(distDir), 'dist/ directory exists');
assert(existsSync(assetsDir), 'dist/assets/ directory exists');

// ---------- Step 3: index.html ----------
const indexPath = join(distDir, 'index.html');
assert(existsSync(indexPath), 'dist/index.html exists');

const indexContent = readFileSync(indexPath, 'utf-8');
assert(indexContent.includes('<script'), 'index.html contains <script> tag');
assert(indexContent.includes('type="module"'), 'index.html has module script');

// ---------- Step 4: JS files ----------
console.log('\n--- Asset checks ---');
const jsFiles = readdirSync(assetsDir).filter(f => f.endsWith('.js'));
assert(jsFiles.length >= 2, `Found ${jsFiles.length} JS files (expected >= 2)`);

for (const jsFile of jsFiles) {
  const filePath = join(assetsDir, jsFile);
  const size = statSync(filePath).size;
  assert(size > 0, `${jsFile} is non-empty (${size} bytes)`);
}

// ---------- Step 5: Bundle size budget ----------
console.log('\n--- Bundle size checks (IMPL-DECISION 16) ---');

function gzipSize(filePath) {
  const result = execSync(`gzip -c "${filePath}" | wc -c`, { encoding: 'utf-8' });
  return parseInt(result.trim(), 10);
}

let initialPaint = 0;
let totalTransfer = 0;

// index.html
const htmlGzip = gzipSize(indexPath);
initialPaint += htmlGzip;
totalTransfer += htmlGzip;

for (const jsFile of jsFiles) {
  const filePath = join(assetsDir, jsFile);
  const gz = gzipSize(filePath);
  totalTransfer += gz;

  // Blosc chunk is lazy-loaded, not part of initial paint
  if (!jsFile.toLowerCase().includes('blosc')) {
    initialPaint += gz;
  }
}

// Also check for CSS files
const cssFiles = readdirSync(assetsDir).filter(f => f.endsWith('.css'));
for (const cssFile of cssFiles) {
  const filePath = join(assetsDir, cssFile);
  const gz = gzipSize(filePath);
  initialPaint += gz;
  totalTransfer += gz;
}

const initialKB = Math.round(initialPaint / 1024);
const totalKB = Math.round(totalTransfer / 1024);
console.log(`  Initial paint: ${initialPaint} bytes (${initialKB} KB gzip)`);
console.log(`  Total transfer: ${totalTransfer} bytes (${totalKB} KB gzip)`);

assert(initialPaint < 153600, `Initial paint ${initialKB} KB < 150 KB budget`);
assert(totalTransfer < 307200, `Total transfer ${totalKB} KB < 300 KB budget`);

// ---------- Step 6: Serve and fetch ----------
console.log('\n--- HTTP serve check ---');

await new Promise((resolve) => {
  const handler = (req, res) => {
    const urlPath = req.url === '/' ? '/index.html' : req.url;
    const filePath = join(distDir, urlPath);
    try {
      const content = readFileSync(filePath);
      res.writeHead(200);
      res.end(content);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  };

  const server = createServer(handler);
  server.listen(0, '127.0.0.1', async () => {
    const port = server.address().port;
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/`);
      assert(resp.status === 200, `GET / returns 200 (got ${resp.status})`);

      const body = await resp.text();
      assert(body.includes('<script'), 'Served index.html contains <script> tag');
    } catch (err) {
      assert(false, `Fetch failed: ${err.message}`);
    } finally {
      server.close();
      resolve();
    }
  });
});

// ---------- Summary ----------
console.log(`\n=== ${passed} passed, ${failed} failed ===`);
process.exit(failed > 0 ? 1 : 0);
