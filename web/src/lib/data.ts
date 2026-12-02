// Astro ↔ 现有后端的数据桥（阶段 2/3，决策 1：同进程 import services/）
//
// 用 createRequire 在「运行时」按真实文件路径加载仓库根的 CommonJS 模块，
// 而不是让 Vite 把它打包进 Astro 产物——这样 services/content.js → lib/db.js
// 内部的 __dirname、fs 读取 data/db.json 等仍指向真实位置，路径不会被破坏。

import { createRequire } from 'node:module';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Work, Chapter } from '../../../lib/types';

const require = createRequire(import.meta.url);

// 解析仓库根（要 bundling-safe：生产构建后源码路径会变，不能只靠 import.meta.url）：
//   1) 显式 REPO_ROOT 环境变量（生产容器里设为 /app）；
//   2) 从 cwd 向上找含 services/content.js 的目录（dev 时 cwd=web/，prod 时 cwd=/app）；
//   3) 兜底：相对本文件上溯三级（dev 源码布局）。
function resolveRepoRoot(): string {
  if (process.env.REPO_ROOT) return process.env.REPO_ROOT;
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (existsSync(path.join(dir, 'services', 'content.js'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../');
}
const repoRoot = resolveRepoRoot();

// ---------- 当前用户（精简结构，与 Express req.user 一致） ----------
export interface CurrentUser {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'user';
  member: boolean;
  emailVerified: boolean;
  authorStatus?: string;
  authorType?: string;
}

export interface AccessResult {
  allowed: boolean;
  reason?: 'login' | 'paid';
}

export interface RatingSummary {
  count: number;
  avg: string;
  weighted: string;
  reviews: Array<{ userName: string; rating: number; body: string; createdAt: number }>;
}

export interface ProgressPositions {
  text: number;
  audio: number;
  video: number;
}

interface ContentService {
  novelWorks(): Work[];
  videoWorks(): Work[];
  audioNovels(): Work[];
  publicWorks(): Work[];
  isPublicWork(work: Work | null | undefined): boolean;
  isPublicChapter(chapter: Chapter | null | undefined): boolean;
  findWork(slugOrId: string): Work | undefined;
  chaptersOf(workId: string): Chapter[];
  findChapter(id: string): Chapter | null;
  getProgress(userId: string, chapterId: string): ProgressPositions;
  libraryItems(userId: string): Array<{ work: Work; resume: Chapter | null }>;
  inLibrary(userId: string, workId: string): boolean;
  readingHistory(userId: string): Array<{ work: Work; ch: Chapter; variant: string; position: number; updatedAt: number }>;
  ratingSummary(workId: string): RatingSummary;
  getResumeChapter(workId: string, userId: string): Chapter | null;
  canAccess(chapter: Pick<Chapter, 'access'>, user: CurrentUser | null): AccessResult;
  CONTENT_LANG_LABELS: Record<string, string>;
  resolveWorkTitle(work: Work, preferredLang?: string): string;
  resolveWorkSynopsis(work: Work, preferredLang?: string): string;
  resolveChapterText(chapter: Chapter, preferredLang?: string, requestedLang?: string): {
    text: string;
    selectedLang: string;
    preferredLang: string;
    availableLangs: string[];
  };
  resolveChapterAudio(chapter: Chapter, preferredLang?: string, requestedLang?: string): {
    url: string;
    selectedLang: string;
    preferredLang: string;
    availableLangs: string[];
  };
  availableAudioLangs(chapter: Chapter): string[];
}

interface AuthModule {
  userFromToken(db: unknown, token?: string): CurrentUser | null;
}
interface DbModule {
  read(): unknown;
}
interface MarkdownModule {
  renderSafeMarkdown(md?: string): string;
}
interface AudioTimelineModule {
  renderMarkdownWithBlocks(md: string): { html: string; blocks: Array<{ blockId: string; text: string }> };
  timelineForChapter(chapter: Chapter, lang: string): { sourceTextHash: string; audioUrl: string; cues: Array<{ blockId: string; start: number; end: number }> } | null;
  isTimelineCurrent(timeline: unknown, markdown: string, audioUrl: string): boolean;
}

const content = require(path.join(repoRoot, 'services', 'content.js')) as ContentService;
const auth = require(path.join(repoRoot, 'lib', 'auth.js')) as AuthModule;
const db = require(path.join(repoRoot, 'lib', 'db.js')) as DbModule;
const markdown = require(path.join(repoRoot, 'services', 'markdown.js')) as MarkdownModule;
const audioTimeline = require(path.join(repoRoot, 'services', 'audio-timeline.js')) as AudioTimelineModule;

// ---------- 频道 / 作品 / 章节 ----------
export function novelWorks(): Work[] {
  return content.novelWorks();
}
export function videoWorks(): Work[] {
  return content.videoWorks();
}
export function audioNovels(): Work[] {
  return content.audioNovels();
}
export function findWork(slugOrId: string): Work | undefined {
  return content.findWork(slugOrId);
}
export function chaptersOf(workId: string): Chapter[] {
  return content.chaptersOf(workId);
}
export function findChapter(id: string): Chapter | null {
  return content.findChapter(id);
}
export function isPublicWork(work: Work | null | undefined): boolean {
  return content.isPublicWork(work);
}
export function isPublicChapter(chapter: Chapter | null | undefined): boolean {
  return content.isPublicChapter(chapter);
}
export function getProgress(userId: string, chapterId: string): ProgressPositions {
  return content.getProgress(userId, chapterId);
}
export function libraryItems(userId: string) {
  return content.libraryItems(userId);
}
export function inLibrary(userId: string, workId: string): boolean {
  return content.inLibrary(userId, workId);
}
export function readingHistory(userId: string) {
  return content.readingHistory(userId);
}
export function ratingSummary(workId: string): RatingSummary {
  return content.ratingSummary(workId);
}
export function getResumeChapter(workId: string, userId: string): Chapter | null {
  return content.getResumeChapter(workId, userId);
}

// ---------- 访问控制 ----------
export function canAccess(chapter: Pick<Chapter, 'access'>, user: CurrentUser | null): AccessResult {
  return content.canAccess(chapter, user);
}

export const CONTENT_LANG_LABELS = content.CONTENT_LANG_LABELS;

export function resolveWorkTitle(work: Work, preferredLang?: string) {
  return content.resolveWorkTitle(work, preferredLang);
}

export function resolveWorkSynopsis(work: Work, preferredLang?: string) {
  return content.resolveWorkSynopsis(work, preferredLang);
}

export function resolveChapterText(chapter: Chapter, preferredLang?: string, requestedLang?: string) {
  return content.resolveChapterText(chapter, preferredLang, requestedLang);
}

export function resolveChapterAudio(chapter: Chapter, preferredLang?: string, requestedLang?: string) {
  return content.resolveChapterAudio(chapter, preferredLang, requestedLang);
}

export function availableAudioLangs(chapter: Chapter) {
  return content.availableAudioLangs(chapter);
}

// ---------- 当前用户：从 session cookie 解析 ----------
// 传入 Astro.cookies.get('session')?.value
export function getUser(sessionToken?: string): CurrentUser | null {
  return auth.userFromToken(db, sessionToken);
}

// ---------- Markdown 渲染（统一走共享消毒模块 services/markdown.js） ----------
export function renderMarkdown(md?: string): string {
  return md ? markdown.renderSafeMarkdown(md) : '';
}

export function currentAudioTimeline(chapter: Chapter, lang: string, markdown: string, audioUrl: string) {
  const timeline = audioTimeline.timelineForChapter(chapter, lang);
  return audioTimeline.isTimelineCurrent(timeline, markdown, audioUrl) ? timeline : null;
}

export function renderMarkdownWithAudioBlocks(md: string) {
  return audioTimeline.renderMarkdownWithBlocks(md);
}

export type { Work, Chapter };
