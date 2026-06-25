---
name: git-deploy
description: >
  Triggered when the user asks to commit, push, or deploy code (e.g. "提交代码", "上传代码",
  "deploy", "push", "部署", "发布"). Performs a structured code review, smart batching of
  commits, and automatic deployment via fly deploy.
---

# Git Review & Deploy Skill

When triggered, follow this exact workflow — no shortcuts.

## Step 1 — Check Working Tree

```bash
git status
```

- If working tree is **clean** → tell the user there is nothing to commit and stop.
- If there are **untracked files**, check whether they should be committed (see §3).

## Step 2 — Review the Diff

```bash
git diff
git diff --cached   # if files are already staged
```

Read every changed file carefully and evaluate:

### 2a. Quality Gate
| Check | Pass Condition |
|---|---|
| No debug artifacts | No `console.log`, temporary comments like `// TODO remove`, or hardcoded secrets |
| No accidental files | No `.env`, `data/*.json`, `public/uploads/*`, `node_modules/` |
| Syntax plausibility | EJS templates have matched `<%` / `%>`, JS has no obvious syntax errors |
| CSRF preserved | All state-changing forms still have `<input type="hidden" name="_csrf">` |
| Color / style tokens | CSS changes use `var(--...)` tokens, not arbitrary hex not in the design system |

### 2b. Breaking Change Detection
Flag as ⚠️ **BREAKING** if any of the following are true:
- A database schema field is **renamed or deleted** (affects existing `data/db.json`)
- A route path is **renamed or removed** (affects existing bookmarks / links)
- A CSS class that is referenced in multiple templates is **renamed or removed**
- `SESSION_SECRET`, `JWT_SECRET`, or auth logic is changed in a way that invalidates existing sessions
- `fly.toml` machine size, region, or volume mount is changed in a way that could cause data loss

If a breaking change is detected: **summarize it clearly and ask the user to confirm before proceeding**.

## Step 3 — Decide What to Commit (Atomic Batching)

Group changed files into **logical batches** using these rules:
- Each batch should represent **one coherent concern** (feature / style / config / fix)
- `package.json` + `package-lock.json` always go together
- Config files (`fly.toml`, `.agents/`, `AGENT.md`) form their own batch
- Do **not** mix frontend-only style changes with backend route changes

For each batch, choose a commit message following this convention:
```
<type>: <short description in English>
```
Types: `feat` · `fix` · `style` · `refactor` · `config` · `docs` · `chore`

### Files that must NEVER be committed
- `.env` (real secrets)
- `data/*.json` (live database)
- `public/uploads/*` (user-uploaded media)
- `node_modules/`

If any of these appear in `git status`, **do not stage them**. Confirm they are in `.gitignore`.

## Step 4 — Stage & Commit Each Batch

For each batch:
```bash
git add <file1> <file2> ...
git commit -m "<type>: <description>"
```

After all batches are committed:
```bash
git push
```

Report a summary of all commits made (commit hash + message).

## Step 5 — Deploy

After a successful push, **automatically** run:
```bash
fly deploy
```

Run this as a background task. While waiting, report:
> "代码已推送，后台部署中，完成后通知您。"

When the deploy task finishes:
- ✅ If successful → report the live URL: `https://platform-mvp.fly.dev/`
- ❌ If failed → show the last 20 lines of the deploy log and suggest next steps

## Summary Format

After the full workflow completes, output a concise summary:

```
✅ 提交完成
  #1  feat: ...   (abc1234)
  #2  style: ...  (def5678)

🚀 部署完成 → https://platform-mvp.fly.dev/
```

If there were breaking changes that the user confirmed, add a ⚠️ note reminding them to verify the live site.
