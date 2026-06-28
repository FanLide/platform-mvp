#!/usr/bin/env node
// scripts/seed-story.mjs
// Seed a story (works + chapters) into the production platform-mvp via HTTP API.
//
// Usage:
//   node scripts/seed-story.mjs <manifest.json> --lang <zh|ja|en|all> [--dry-run] [--concurrency N]
//   node scripts/seed-story.mjs <manifest.json> --lang zh --illustrate [--scenes 2]
//
// Examples:
//   node scripts/seed-story.mjs scripts/manifests/honnoji.json --lang zh --offline-dry-run
//   node scripts/seed-story.mjs scripts/manifests/honnoji.json --lang zh
//   node scripts/seed-story.mjs scripts/manifests/honnoji.json --lang zh --illustrate --scenes 2
//
// --illustrate: before uploading each chapter, call DALL·E 3 to generate N scene images,
//   upload them to R2, and insert markdown image tags into the chapter body.
//   Requires OPENAI_API_KEY in .env.
//
// Dry-run behavior:
//   - Login + GET /admin + GET /admin/users are called to resolve authorId
//   - No POST writes happen
//   - To skip even the network calls, set --offline-dry-run
//
// Env (in .env):
//   SEED_BASE_URL       e.g. https://www.orderinjp.com  (falls back to BASE_URL)
//   SEED_ADMIN_EMAIL    admin/author email               (falls back to ADMIN_EMAIL)
//   SEED_ADMIN_PASSWORD admin/author password            (falls back to ADMIN_PASSWORD)
//   OPENAI_API_KEY      required only when --illustrate is set

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';

import { postForm, postMultipart } from './lib/http.mjs';
import { login, getCsrfToken, getUserIdByEmail } from './lib/auth.mjs';
import {
  parseChapterDir,
  mergeByIndex,
  projectTexts,
  validateChapters,
} from './lib/parser-md.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = resolve(__dirname, '..');

// ---------- argv ----------
function parseArgs(argv) {
  const out = { manifest: null, lang: null, dryRun: false, offline: false, concurrency: 1, illustrate: false, scenes: 2 };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--lang') out.lang = argv[++i];
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--offline') { out.dryRun = true; out.offline = true; }
    else if (a === '--offline-dry-run') { out.dryRun = true; out.offline = true; }
    else if (a === '--concurrency') out.concurrency = parseInt(argv[++i], 10) || 1;
    else if (a === '--illustrate') out.illustrate = true;
    else if (a === '--scenes') out.scenes = parseInt(argv[++i], 10) || 2;
    else if (!out.manifest) out.manifest = a;
  }
  if (!out.manifest) throw new Error('Missing <manifest.json> path');
  if (!out.lang) throw new Error('Missing --lang <zh|ja|en|all>');
  return out;
}

// ---------- .env ----------
// Reads from .env. For the seed script, set SEED_BASE_URL / SEED_ADMIN_EMAIL /
// SEED_ADMIN_PASSWORD to target production without clobbering the local BASE_URL.
// Fallback: BASE_URL / ADMIN_EMAIL / ADMIN_PASSWORD for backwards compat.
function loadEnv() {
  const envPath = join(PROJECT_ROOT, '.env');
  if (existsSync(envPath)) loadDotenv({ path: envPath });
  const baseUrl = process.env.SEED_BASE_URL || process.env.BASE_URL;
  const email = process.env.SEED_ADMIN_EMAIL || process.env.ADMIN_EMAIL;
  const password = process.env.SEED_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD;
  if (!baseUrl || !email || !password) {
    throw new Error(
      'Missing credentials. Add to .env:\n' +
      '  SEED_BASE_URL=https://www.orderinjp.com\n' +
      '  SEED_ADMIN_EMAIL=your@email.com\n' +
      '  SEED_ADMIN_PASSWORD=yourpassword'
    );
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ''), email, password };
}

// ---------- load manifest ----------
// Only strip _comment / _example etc. — preserve top-level config keys like `meta`.
function stripCommentKeys(obj) {
  if (Array.isArray(obj)) return obj.map(stripCommentKeys);
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith('_')) continue;
      out[k] = stripCommentKeys(v);
    }
    return out;
  }
  return obj;
}

async function loadManifest(path) {
  const abs = resolve(PROJECT_ROOT, path);
  const raw = await readFile(abs, 'utf-8');
  const json = JSON.parse(raw);
  return { manifest: stripCommentKeys(json), manifestDir: dirname(abs) };
}

function resolveManifestPath(manifestDir, path) {
  if (!path) return '';
  return isAbsolute(path) ? path : resolve(manifestDir, path);
}

function imageMime(path) {
  const ext = extname(path).toLowerCase();
  const types = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif' };
  const mime = types[ext];
  if (!mime) throw new Error(`Unsupported cover type "${ext}". Use jpg, png, webp, gif, or avif.`);
  return mime;
}

async function coverPart(manifest, manifestDir) {
  if (!manifest.work.cover) return null;
  const path = resolveManifestPath(manifestDir, manifest.work.cover);
  imageMime(path);
  if (!existsSync(path)) throw new Error(`Cover file not found: ${path}`);
  const bytes = await readFile(path);
  return { blob: new Blob([bytes], { type: imageMime(path) }), name: basename(path), path };
}

// ---------- helpers ----------
function fmtBytes(n) {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${(n / 1024 / 1024).toFixed(2)}MB`;
}

function accessFor(i, rule) {
  return i < rule.n ? rule.free : rule.rest;
}

// ---------- parse step ----------
async function parseAll(manifest, langMode, manifestDir) {
  const sources = manifest.chapters?.sources;
  if (!sources || typeof sources !== 'object') {
    throw new Error('manifest.chapters.sources is required (per-language dir map)');
  }

  const parsed = {};
  for (const [lang, cfg] of Object.entries(sources)) {
    if (!cfg || !cfg.dir || !cfg.filePattern || !cfg.h1Regex) {
      console.log(`[parse] ${lang}: missing config, skip`);
      continue;
    }
    const sourceDir = resolveManifestPath(manifestDir, cfg.dir);
    console.log(`[parse] ${lang}: dir=${sourceDir}`);
    try {
      const { chapters, errors } = await parseChapterDir(sourceDir, cfg.filePattern, cfg.h1Regex);
      if (errors.length) {
        console.warn(`[parse]   ${lang} warnings:`);
        for (const e of errors) console.warn(`    - ${e}`);
      }
      console.log(`[parse]   ${lang}: ${chapters.length} chapter file(s)`);
      parsed[lang] = chapters;
    } catch (e) {
      if (e.code === 'ENOENT') {
        console.log(`[parse]   ${lang}: dir not found, skip`);
        continue;
      }
      throw e;
    }
  }

  if (Object.keys(parsed).length === 0) {
    throw new Error('No chapter files found in any source dir');
  }

  // Effective primary language for validation:
  //   --lang <single>  → use that single language (lets --lang zh work even if
  //                       work.lang=ja has no translated files yet)
  //   --lang all       → use work.lang (must have content for every chapter)
  const workLang = manifest.work.lang;
  const effectivePrimary = langMode === 'all' ? workLang : langMode;
  if (!parsed[effectivePrimary] || parsed[effectivePrimary].length === 0) {
    throw new Error(
      `Effective primary language "${effectivePrimary}" has no chapter files. ` +
        `Either provide files in that language, or change --lang / work.lang.`
    );
  }

  const merged = mergeByIndex(parsed, effectivePrimary);
  console.log(`[parse] merged: ${merged.length} chapter(s), effective primary = ${effectivePrimary} (work.lang=${workLang})`);

  const errors = validateChapters(merged, effectivePrimary);
  if (errors.length) {
    throw new Error(`Chapter validation failed:\n  - ${errors.join('\n  - ')}`);
  }

  return { merged, parsed, effectivePrimary };
}

// ---------- dry-run ----------
function printDryRun(manifest, manifestDir, authorId, projected, parsed, effectivePrimary) {
  const w = manifest.work;
  const rule = manifest.access;

  console.log('');
  console.log('[DRY-RUN] 不会写任何章节到生产');
  console.log('          默认会登录 + 查 authorId（避免需要二次跑）');
  console.log('          完全离线请加 --offline-dry-run（不读 .env、不连网）');
  console.log('');
  console.log('Work:');
  console.log(`  slug:         ${w.slug}`);
  console.log(`  title:        ${w.title}`);
  console.log(`  lang:         ${w.lang}    (manifest main language)`);
  console.log(`  effective primary: ${effectivePrimary}    (used for per-chapter validation)`);
  console.log(`  genre:        ${w.genre}`);
  console.log(`  status:       ${w.status}`);
  console.log(`  authorId:     ${authorId || '(unresolved — offline mode)'} (${w.authorEmail})`);
  console.log(`  authorName:   ${w.authorName}`);
  console.log(`  synopsis:     ${w.synopsis.slice(0, 80)}${w.synopsis.length > 80 ? '…' : ''}`);
  console.log('');
  console.log('Create mode:  new work only (existing slug will abort; no overwrite/delete)');
  console.log(`  cover:        ${w.cover ? resolveManifestPath(manifestDir, w.cover) : '(none)'}`);
  console.log('');
  console.log(`Access: first ${rule.n} = ${rule.free}, rest = ${rule.rest}`);
  console.log('');
  console.log('Per-language source coverage:');
  for (const [lang, list] of Object.entries(parsed)) {
    console.log(`  ${lang}: ${list.length} chapter file(s)${lang === effectivePrimary ? '  ← effective primary' : ''}`);
  }
  console.log('');
  console.log(`Chapters: ${projected.length} total`);

  const langs = Object.keys(parsed);
  const header = `  #   access  title`.padEnd(60) + langs.map((l) => l.padEnd(8)).join('');
  console.log(header);
  console.log('  ' + '-'.repeat(header.length - 2));
  for (const c of projected) {
    const t = c.title.length > 30 ? c.title.slice(0, 30) + '…' : c.title;
    const access = accessFor(c.index, rule);
    const cells = langs.map((l) => (c.texts[l] ? fmtBytes(c.texts[l].length) : '–'));
    console.log(`  ${String(c.index).padStart(3)}  ${access.padEnd(6)} ${t.padEnd(36)} ${cells.map((s) => s.padEnd(8)).join('')}`);
  }
  console.log('');
}

// ---------- run ----------
async function run() {
  const args = parseArgs(process.argv);

  // offline-dry-run: skip .env / network entirely
  const offline = args.dryRun && args.offline;

  // ---- 1. Load manifest first (no env needed) ----
  console.log('[init] loading manifest …');
  const { manifest, manifestDir } = await loadManifest(args.manifest);
  console.log(`[init] new work slug = ${manifest.work.slug}`);

  const supported = manifest.meta?.supportedLangs;
  if (Array.isArray(supported) && args.lang !== 'all' && !supported.includes(args.lang)) {
    throw new Error(`--lang ${args.lang} not in manifest.meta.supportedLangs: ${supported.join(',')}`);
  }

  // ---- 2. Parse all sources ----
  const { merged, parsed, effectivePrimary } = await parseAll(manifest, args.lang, manifestDir);

  // ---- 3. Project to --lang subset ----
  const projected = projectTexts(merged, args.lang);
  if (manifest.work.cover) {
    const coverPath = resolveManifestPath(manifestDir, manifest.work.cover);
    imageMime(coverPath);
    if (!existsSync(coverPath)) throw new Error(`Cover file not found: ${coverPath}`);
  }

  // ---- 4. Network phase (skipped if --offline-dry-run) ----
  let env = null, jar = null, authorId = null;

  if (offline) {
    console.log('[init] --offline-dry-run: skipping .env / login / network');
  } else {
    console.log('[init] loading .env …');
    env = loadEnv();
    console.log(`[init] BASE_URL = ${env.baseUrl}`);

    console.log('[auth] login …');
    jar = await login(env.baseUrl, env.email, env.password);
    console.log('[auth]   ✓ logged in');

    console.log(`[auth] resolving authorId for ${manifest.work.authorEmail} …`);
    authorId = await getUserIdByEmail(env.baseUrl, jar, manifest.work.authorEmail);
    console.log(`[auth]   ✓ authorId = ${authorId}`);
  }

  // ---- 5. Dry-run prints and exits ----
  if (args.dryRun) {
    printDryRun(manifest, manifestDir, authorId, projected, parsed, effectivePrimary);
    return;
  }

  // ---- 6. Real run: create a brand-new work, then POST chapters ----
  console.log('[run] creating new work (duplicate slug will abort) …');
  const csrfWork = await getCsrfToken(env.baseUrl, jar, '/admin/work/new');
  const cover = await coverPart(manifest, manifestDir);
  if (cover) console.log(`[run] cover = ${cover.path}`);
  const workRes = await postMultipart(
    `${env.baseUrl}/admin/work`,
    {
      _csrf: csrfWork,
      title: manifest.work.title,
      slug: manifest.work.slug,
      type: manifest.work.type,
      lang: manifest.work.lang,
      genre: manifest.work.genre,
      synopsis: manifest.work.synopsis,
      status: manifest.work.status,
      authorId: authorId || '',
      authorName: manifest.work.authorName,
      returnTo: 'edit',
    },
    cover ? { cover } : {},
    { jar },
  );
  const workOk = workRes.status === 302 || workRes.status === 303;
  const workIdMatch = workRes.location.match(/^\/admin\/work\/([^/]+)\/edit$/);
  console.log(`[run]   ${workOk && workIdMatch ? '✓' : '✗'} work created (HTTP ${workRes.status}${workRes.location ? ' → ' + workRes.location : ''})`);
  if (!workOk || !workIdMatch) {
    console.error(workRes.text.slice(0, 500));
    throw new Error('Work creation failed. The slug may already exist; existing works are never overwritten.');
  }
  const workId = workIdMatch[1];

  // ---- create chapters (sequential; concurrency=1 by default) ----
  const illustrateMode = args.illustrate;
  let illustrateChapter = null;
  if (illustrateMode) {
    ({ illustrateChapter } = await import('./lib/illustrate.mjs'));
    console.log(`[run] --illustrate enabled: ${args.scenes} scene(s) per chapter via DALL·E 3 → R2`);
    if (!process.env.OPENAI_API_KEY) throw new Error('Missing OPENAI_API_KEY in .env (required for --illustrate)');
  }
  console.log(`[run] creating ${projected.length} chapters (concurrency=${args.concurrency}) …`);
  let success = 0, failed = 0;
  const start = Date.now();

  const queue = projected.slice();
  async function worker() {
    while (queue.length) {
      const ch = queue.shift();
      const idx = success + failed + 1;
      try {
        // Resolve chapter texts, optionally inserting illustrations
        const chTexts = { ...(ch.texts || {}) };
        if (illustrateMode) {
          // Illustrate the effective primary language text
          const primaryLang = effectivePrimary;
          const primaryBody = chTexts[primaryLang];
          if (primaryBody && primaryBody.trim().length > 200) {
            console.log(`  [illus] ch #${ch.index} "${ch.title}" — generating ${args.scenes} image(s) …`);
            try {
              const result = await illustrateChapter(ch.title, primaryBody, {
                sceneCount: args.scenes,
                workSlug: manifest.work.slug,
                chapterIndex: ch.index,
                verbose: true,
              });
              chTexts[primaryLang] = result.body;
              for (const img of result.images) {
                console.log(`    ✓ image inserted after "${img.hint.slice(0, 30)}…" → ${img.url}`);
              }
            } catch (e) {
              console.warn(`    ⚠ illustrate failed for ch #${ch.index}: ${e.message} — uploading without images`);
            }
          } else {
            console.log(`  [illus] ch #${ch.index} too short, skipping illustration`);
          }
        }

        const chCsrf = await getCsrfToken(env.baseUrl, jar, `/admin/work/${workId}/chapter/new`);
        const access = accessFor(ch.index, manifest.access);
        const fields = {
          _csrf: chCsrf,
          title: ch.title,
          index: String(ch.index),
          access,
          audioUrl: '',
          videoUrl: '',
        };
        for (const [lang, body] of Object.entries(chTexts)) {
          if (body) fields[`text_${lang}`] = body;
        }
        const res = await postForm(
          `${env.baseUrl}/admin/work/${workId}/chapter`,
          fields,
          { jar },
        );
        const ok = res.status === 302 || res.status === 303;
        console.log(`  [${String(idx).padStart(2)}/${projected.length}] ${ok ? '✓' : '✗'} #${ch.index} ${ch.title} HTTP ${res.status}`);
        if (ok) success++; else { failed++; console.error('    body:', res.text.slice(0, 200)); }
      } catch (e) {
        failed++;
        console.log(`  [${String(idx).padStart(2)}/${projected.length}] ✗ #${ch.index} ${ch.title} ERR ${e.message}`);
      }
    }
  }

  const workers = [];
  for (let i = 0; i < args.concurrency; i++) workers.push(worker());
  await Promise.all(workers);
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);

  console.log('');
  console.log(`[DONE] work=${workId} created=${success} failed=${failed} elapsed=${elapsed}s`);
  console.log(`验证: 打开 ${env.baseUrl}/work/${manifest.work.slug}`);

  const report = {
    timestamp: new Date().toISOString(),
    manifest: args.manifest,
    lang: args.lang,
    baseUrl: env.baseUrl,
    work: manifest.work,
    authorId,
    workId,
    counts: { created: success, failed },
    elapsedSeconds: parseFloat(elapsed),
  };
  const reportDir = join(PROJECT_ROOT, 'scripts', 'reports');
  await mkdir(reportDir, { recursive: true });
  const reportPath = join(reportDir, `${manifest.work.slug}-${report.timestamp.replace(/[:.]/g, '-')}.json`);
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(`报告: ${reportPath}`);
}

run().catch((e) => {
  console.error('\n[FATAL]', e.message);
  if (process.env.DEBUG) console.error(e.stack);
  process.exit(1);
});
