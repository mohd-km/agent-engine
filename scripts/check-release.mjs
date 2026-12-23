import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const showcase = fileURLToPath(new URL('../showcase/', import.meta.url));

export function checkShowcase(root = showcase) {
  const files = readdirSync(root);
  const localFiles = new Set(files);
  for (const required of ['index.html', 'app.js', 'styles.css', 'engine-cost.js']) {
    if (!localFiles.has(required)) throw new Error(`Missing showcase asset ${required}`);
  }
  for (const file of files.filter(name => /\.(?:html|css|js)$/.test(name))) {
    const filename = resolve(root, file);
    const text = readFileSync(filename, 'utf8');
    let refs;
    if (file.endsWith('.html')) refs = text.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi);
    else if (file.endsWith('.css')) refs = text.matchAll(/(?:url\(\s*["']?([^"')\s]+)|@import\s+["']([^"']+))/gi);
    else {
      execFileSync(process.execPath, ['--check', filename], { stdio: 'pipe' });
      refs = text.matchAll(/\b(?:import\s*(?:[^'";]*?\sfrom\s*)?|export\s+[^'";]*?\sfrom\s*|import\s*\(\s*)["'](\.{1,2}\/[^"']+|\/[^"']+)["']/g);
    }
    for (const match of refs) {
      const ref = match[1] ?? match[2];
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(ref)) continue;
      const name = ref.split(/[?#]/)[0].replace(/^\.?\//, '');
      if (name && !localFiles.has(name)) throw new Error(`${file} references missing asset: ${ref}`);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkShowcase();
  console.log('Showcase syntax and local asset imports passed.');
}
