#!/usr/bin/env node
'use strict';

// 分类重构迁移脚本（改造阶段 0）
//
// 作用：
//   1. 给所有 works 补 type 字段（缺失则默认 'novel'）。
//   2. 由章节聚合，给每个 work 写入派生属性 hasAudio / hasVideo。
//      - hasAudio = 该作品任一章节含 variants.audioUrl
//      - hasVideo = 该作品任一章节含 variants.videoUrl
//   3. 这样「有声书区」不再是独立分类，而是 type==='novel' && hasAudio 的筛选结果。
//
// 特性：
//   - 幂等：可重复运行，结果稳定。
//   - 安全：默认先把原文件备份为 <db>.bak-<时间戳>，再写回。
//   - 干跑：传 --check / --dry-run 只报告将要发生的变化，不写文件。
//
// 用法：
//   node scripts/migrate-categories.js                 # 迁移默认 data/db.json
//   node scripts/migrate-categories.js /path/to/db.json
//   node scripts/migrate-categories.js --check         # 干跑，仅报告
//   DATA_DIR=/data node scripts/migrate-categories.js  # Fly.io 等

const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const dryRun = args.includes('--check') || args.includes('--dry-run');
const positional = args.filter((a) => !a.startsWith('--'));

const input =
  positional[0] ||
  process.env.TEST_DB_FILE ||
  path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'db.json');

if (!fs.existsSync(input)) {
  console.error(`数据文件不存在：${input}`);
  console.error('（db.json 在首次启动应用后才会生成；或用参数指定路径。）');
  process.exit(1);
}

function chapterHasAudio(c) {
  return !!(c && c.variants && c.variants.audioUrl);
}
function chapterHasVideo(c) {
  return !!(c && c.variants && c.variants.videoUrl);
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function migrate(data) {
  const works = Array.isArray(data.works) ? data.works : [];
  const chapters = Array.isArray(data.chapters) ? data.chapters : [];

  // 预先按 workId 聚合章节的音视频情况
  const audioByWork = new Map();
  const videoByWork = new Map();
  for (const c of chapters) {
    if (chapterHasAudio(c)) audioByWork.set(c.workId, true);
    if (chapterHasVideo(c)) videoByWork.set(c.workId, true);
  }

  const changes = [];
  for (const w of works) {
    const before = { type: w.type, hasAudio: w.hasAudio, hasVideo: w.hasVideo };

    if (w.type !== 'novel' && w.type !== 'video') {
      w.type = 'novel';
    }
    w.hasAudio = audioByWork.get(w.id) === true;
    w.hasVideo = videoByWork.get(w.id) === true;

    if (
      before.type !== w.type ||
      before.hasAudio !== w.hasAudio ||
      before.hasVideo !== w.hasVideo
    ) {
      changes.push({ id: w.id, slug: w.slug, before, after: { type: w.type, hasAudio: w.hasAudio, hasVideo: w.hasVideo } });
    }
  }

  return { data, changes, totals: {
    works: works.length,
    novels: works.filter((w) => w.type === 'novel').length,
    videos: works.filter((w) => w.type === 'video').length,
    withAudio: works.filter((w) => w.hasAudio).length,
    withVideo: works.filter((w) => w.hasVideo).length,
  } };
}

const raw = JSON.parse(fs.readFileSync(input, 'utf-8'));
const { data, changes, totals } = migrate(raw);

console.log(`文件：${input}`);
console.log(`作品总数：${totals.works}（小说 ${totals.novels} / 视频 ${totals.videos}）`);
console.log(`含有声：${totals.withAudio}　含视频：${totals.withVideo}`);
console.log(`本次变更：${changes.length} 个作品`);
for (const ch of changes) {
  console.log(`  - ${ch.slug || ch.id}: ${JSON.stringify(ch.before)} → ${JSON.stringify(ch.after)}`);
}

if (dryRun) {
  console.log('（--check 干跑模式，未写入任何文件。）');
  process.exit(0);
}

if (changes.length === 0) {
  console.log('无需变更，文件保持不变。');
  process.exit(0);
}

const backup = `${input}.bak-${stamp()}`;
fs.copyFileSync(input, backup);
fs.writeFileSync(input, JSON.stringify(data, null, 2));
console.log(`已写入 ${input}`);
console.log(`原文件已备份为 ${backup}`);
