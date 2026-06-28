// 内容平台数据模型类型定义（改造阶段 0）
//
// 这是整个改造的「契约」：后续 Astro 页面、services、API 都围绕这些类型编写。
// 现阶段项目仍是 CommonJS + JS，本文件先作为类型来源（可被 TS 项目 import，
// 也可配合 tsconfig 的 allowJs/checkJs 给现有 JS 做类型检查）。
//
// 数据存储仍为无 schema 的 JSON 集合（lib/db.js）；本文件让这些集合「显式有型」。

// ---------- 枚举/联合 ----------

/** 顶层大分类：小说 / 视频 */
export type WorkType = 'novel' | 'video';

/** 访问级别（沿用现有 FREE / LOGIN / PAID） */
export type AccessLevel = 'FREE' | 'LOGIN' | 'PAID';

/** 作品状态（沿用现有取值） */
export type WorkStatus = 'draft' | 'serializing' | 'completed' | 'unlisted';

/** 角色 */
export type UserRole = 'admin' | 'user';

/** 作者申请状态 */
export type AuthorStatus = 'none' | 'pending' | 'approved' | 'rejected';

/** 内容/改稿审核状态 */
export type ReviewStatus = 'pending' | 'approved' | 'rejected';

// ---------- 核心实体 ----------

/** 章节的多形态内容 */
export interface ChapterVariants {
  /** 文字正文（Markdown） */
  text?: string;
  /** 多语言文字正文（Markdown） */
  texts?: Partial<Record<'zh' | 'ja' | 'en', string>>;
  /** 有声：音频 URL —— 小说的「有声」属性来源 */
  audioUrl?: string;
  /** 多语言有声音频 URL */
  audioUrls?: Partial<Record<'zh' | 'ja' | 'en', string>>;
  /** 各语言的段落音频时间轴 */
  audioCues?: Partial<Record<'zh' | 'ja' | 'en', {
    sourceTextHash: string;
    audioUrl: string;
    cues: Array<{ blockId: string; start: number; end: number }>;
    updatedAt: number;
    updatedBy: string;
  }>>;
  /** 视频 URL —— 小说的「衍生视频」属性来源；或独立视频作品的剧集内容 */
  videoUrl?: string;
  /** 章节配图 */
  imageUrls?: string[];
}

export interface Chapter {
  id: string;
  workId: string;
  /** 序号；视频独立作品复用为「集数」 */
  index: number;
  title: string;
  access: AccessLevel;
  variants: ChapterVariants;
  createdAt: number;
  updatedAt?: number;
}

export interface Work {
  id: string;
  slug: string;
  /** 新增：顶层大分类。老数据迁移时默认 'novel' */
  type: WorkType;
  title: string;
  titleTexts?: Record<string, string>;
  synopsis: string;
  synopsisTexts?: Record<string, string>;
  cover: string;
  /** 子分类/题材（历史穿越…），做二级筛选 */
  genre: string;
  lang: string;
  status: WorkStatus;
  authorId: string;
  authorName: string;
  /** 派生属性：任一章节含 audioUrl 即为 true（迁移脚本/normalize 计算写入） */
  hasAudio: boolean;
  /** 派生属性：任一章节含 videoUrl 即为 true */
  hasVideo: boolean;
  createdAt: number;
}

export interface AuthorProfile {
  status: AuthorStatus;
  authorType: string;
  genres: string[];
  ageRange: string;
}

export interface User {
  id: string;
  email: string;
  name: string;
  passHash: string;
  role: UserRole;
  member: boolean;
  emailVerified: boolean;
  emailVerifiedAt: number | null;
  inviteCode: string;
  authorProfile: AuthorProfile;
  createdAt: number;
}

// ---------- 关系/记录 ----------

/** 播放/阅读进度（续播） */
export interface Progress {
  userId: string;
  chapterId: string;
  variant: 'text' | 'audio' | 'video';
  position: number;
  updatedAt: number;
}

/** 书架 */
export interface LibraryEntry {
  userId: string;
  workId: string;
  createdAt: number;
}

/** 评分评价 */
export interface Review {
  id: string;
  userId: string;
  userName: string;
  workId: string;
  rating: number; // 1-5
  body: string;
  createdAt: number;
}

/** 后台审计日志 */
export interface AuditLog {
  id: string;
  actorId: string;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string;
  targetLabel: string;
  details: string;
  createdAt: number;
}

/** 媒体库资源 */
export interface Asset {
  id: string;
  type: string;
  url: string;
  title: string;
  originalName: string;
  mime: string;
  size: number;
  linkedType: string;
  linkedId: string;
  createdAt: number;
}

/** 通知/邮件日志 */
export interface MailLog {
  id: string;
  to: string;
  subject: string;
  body: string;
  status: string;
  createdAt: number;
}

export interface ResetToken {
  token: string;
  userId: string;
  expiresAt: number;
  usedAt: number | null;
  createdAt: number;
}

export interface EmailVerificationToken {
  token: string;
  userId: string;
  email: string;
  expiresAt: number;
  usedAt: number | null;
  createdAt: number;
}

export interface AuthorApplication {
  id: string;
  userId: string;
  status: ReviewStatus;
  createdAt: number;
  [key: string]: unknown;
}

export interface ContentRevision {
  id: string;
  status: ReviewStatus;
  createdAt: number;
  [key: string]: unknown;
}

// ---------- 整库形状 ----------

export interface Database {
  users: User[];
  works: Work[];
  chapters: Chapter[];
  progress: Progress[];
  library: LibraryEntry[];
  reviews: Review[];
  auditLogs: AuditLog[];
  assets: Asset[];
  mailLogs: MailLog[];
  resetTokens: ResetToken[];
  emailVerificationTokens: EmailVerificationToken[];
  authorApplications: AuthorApplication[];
  contentRevisions: ContentRevision[];
}

// ---------- 派生属性计算（迁移脚本与 normalize 共用的语义约定） ----------

/** 章节是否含音频 */
export function chapterHasAudio(c: Chapter): boolean {
  return !!(c && c.variants && (c.variants.audioUrl || Object.values(c.variants.audioUrls || {}).some(Boolean)));
}

/** 章节是否含视频 */
export function chapterHasVideo(c: Chapter): boolean {
  return !!(c && c.variants && c.variants.videoUrl);
}
