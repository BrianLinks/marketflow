// Fails if documentation points at something that does not exist: a broken link or image, a design note missing from
// the index, or an `npm run` command that no package defines. Run with: npm run docs:check
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (["node_modules", ".git", "dist", "test-results", "playwright-report"].includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const all = walk(root);
const markdown = all.filter((f) => f.endsWith(".md") && !f.includes("node_modules"));

// 1. Every relative link and image resolves to a file or folder.
for (const file of markdown) {
  const text = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, ""); // ignore code blocks
  for (const m of text.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const target = m[1];
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const path = resolve(dirname(file), decodeURIComponent(target.split("#")[0]));
    if (!existsSync(path)) problems.push(`${relative(root, file)}: broken link to ${target}`);
  }
}

// 2. Every design note is listed in the index.
const index = readFileSync(join(root, "docs/adr/README.md"), "utf8");
for (const f of readdirSync(join(root, "docs/adr")).filter((n) => /^\d{4}-.*\.md$/.test(n))) {
  if (!index.includes(`(${f})`)) problems.push(`docs/adr/README.md does not list ${f}`);
}

// 3. Every `npm run <script>` mentioned in the documentation exists in some package.
const scripts = new Set();
for (const f of all.filter((p) => p.endsWith("package.json") && !p.includes("node_modules"))) {
  for (const name of Object.keys(JSON.parse(readFileSync(f, "utf8")).scripts ?? {})) scripts.add(name);
}
for (const file of markdown) {
  for (const m of readFileSync(file, "utf8").matchAll(/npm run ([a-z0-9:_-]+)/g)) {
    if (!scripts.has(m[1])) problems.push(`${relative(root, file)}: "npm run ${m[1]}" is not defined by any package`);
  }
}

// 4. Every screenshot in docs/screenshots is used, so stale pictures do not pile up.
for (const f of readdirSync(join(root, "docs/screenshots")).filter((n) => n.endsWith(".png"))) {
  if (!markdown.some((m) => readFileSync(m, "utf8").includes(f))) problems.push(`docs/screenshots/${f} is not used by any document`);
}

if (problems.length) {
  console.error(`Documentation problems (${problems.length}):\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`Documentation OK: ${markdown.length} files checked.`);
