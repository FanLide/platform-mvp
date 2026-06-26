// scripts/lib/illustrate.mjs
// Illustrate a chapter's markdown by:
//   1. Asking Claude to pick N key scenes and write DALL·E prompts for each
//   2. Calling DALL·E 3 to generate images
//   3. Uploading images to Cloudflare R2
//   4. Inserting Markdown image tags after the corresponding paragraphs
//
// Env vars required:
//   OPENAI_API_KEY
//   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_PUBLIC_BASE_URL

import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import OpenAI from 'openai';

// ---------- R2 ----------

function makeR2Client() {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET;
  const publicBase = (process.env.R2_PUBLIC_BASE_URL || '').replace(/\/$/, '');
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket || !publicBase) {
    throw new Error('Missing R2 env vars (R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET / R2_PUBLIC_BASE_URL)');
  }
  const client = new S3Client({
    region: 'auto',
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
  });
  return { client, bucket, publicBase };
}

async function uploadToR2(r2, pngBuffer, key) {
  await r2.client.send(new PutObjectCommand({
    Bucket: r2.bucket,
    Key: key,
    Body: pngBuffer,
    ContentType: 'image/png',
  }));
  return `${r2.publicBase}/${key}`;
}

// ---------- Claude scene extraction ----------
// Returns [{ paragraphHint: string, prompt: string }]
// paragraphHint is a short phrase (first ~6 words) from the paragraph to insert after.
async function extractScenes(openai, chapterTitle, bodyText, sceneCount) {
  const systemPrompt = `You are a visual director for a historical-fiction novel set in Sengoku-era Japan.
Your job: read a chapter and choose ${sceneCount} moments that would make vivid, narrative illustrations.
For each scene, return JSON with:
  - "paragraphHint": first 8 words (verbatim) of the paragraph after which the image should appear
  - "dallePrompt": an English DALL·E 3 prompt describing the illustration in detail
    Style directive: ink wash painting with subtle watercolor, Sengoku Japan aesthetic, cinematic composition, muted earth tones with gold accent, no text, no UI elements.

Return ONLY a JSON array, no prose, no code fences. Example:
[
  {
    "paragraphHint": "弥七用木棒搅动铁锅",
    "dallePrompt": "A young Japanese ashigaru stirs a clay pot over an open fire in a dimly-lit workshop, with smoke rising ..."
  }
]`;

  const userPrompt = `Chapter title: ${chapterTitle}\n\n${bodyText.slice(0, 6000)}`;

  const res = await openai.chat.completions.create({
    model: 'gpt-4o',
    temperature: 0.7,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  });

  const raw = res.choices[0].message.content;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Scene extraction returned invalid JSON: ${raw.slice(0, 200)}`);
  }
  // Accept both array-at-root and { scenes: [...] } wrapper
  const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.scenes) ? parsed.scenes : null);
  if (!arr) throw new Error(`Scene extraction JSON has no array: ${raw.slice(0, 200)}`);
  return arr.slice(0, sceneCount);
}

// ---------- DALL·E 3 generation ----------
// Returns Buffer (PNG bytes)
async function generateImage(openai, prompt) {
  const res = await openai.images.generate({
    model: 'dall-e-3',
    prompt,
    n: 1,
    size: '1792x1024',
    quality: 'standard',
    response_format: 'url',
  });
  const url = res.data[0].url;
  // Fetch the image
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Failed to fetch DALL·E image: HTTP ${resp.status}`);
  const buf = Buffer.from(await resp.arrayBuffer());
  return buf;
}

// ---------- MD insertion ----------
// Finds the paragraph starting with paragraphHint and inserts imageTag after it.
// Falls back to appending at end if no match found.
function insertImageAfterParagraph(bodyText, paragraphHint, imageTag) {
  const hint = paragraphHint.trim().slice(0, 30);
  const lines = bodyText.split('\n');
  // Find line index that contains the hint
  let insertAt = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(hint)) {
      // Find end of this paragraph (next blank line or end)
      let j = i + 1;
      while (j < lines.length && lines[j].trim() !== '') j++;
      insertAt = j;
      break;
    }
  }
  if (insertAt === -1) {
    // Fallback: append at end
    return bodyText + '\n\n' + imageTag + '\n';
  }
  lines.splice(insertAt, 0, '', imageTag, '');
  return lines.join('\n');
}

// ---------- main export ----------
// options: { sceneCount, workSlug, chapterIndex, verbose }
// Returns: { body: string (modified MD), images: [{ url, prompt }] }
export async function illustrateChapter(chapterTitle, bodyText, options = {}) {
  const {
    sceneCount = 2,
    workSlug = 'work',
    chapterIndex = 0,
    verbose = false,
  } = options;

  const openaiKey = process.env.OPENAI_API_KEY;
  if (!openaiKey) throw new Error('Missing OPENAI_API_KEY in env');

  const openai = new OpenAI({ apiKey: openaiKey });
  const r2 = makeR2Client();
  const log = verbose ? console.log : () => {};

  log(`  [illus] extracting ${sceneCount} scenes from "${chapterTitle}" …`);
  const scenes = await extractScenes(openai, chapterTitle, bodyText, sceneCount);
  log(`  [illus] got ${scenes.length} scenes`);

  let body = bodyText;
  const images = [];

  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i];
    log(`  [illus] scene ${i + 1}/${scenes.length}: generating image …`);
    log(`    hint: ${scene.paragraphHint}`);
    log(`    prompt: ${scene.dallePrompt.slice(0, 80)}…`);

    const pngBuf = await generateImage(openai, scene.dallePrompt);

    const key = `chapters/${workSlug}/ch${String(chapterIndex).padStart(3, '0')}-img${i + 1}-${Date.now().toString(36)}.png`;
    const url = await uploadToR2(r2, pngBuf, key);
    log(`  [illus] uploaded → ${url}`);

    const imageTag = `![](${url})`;
    body = insertImageAfterParagraph(body, scene.paragraphHint, imageTag);
    images.push({ url, prompt: scene.dallePrompt, hint: scene.paragraphHint });
  }

  return { body, images };
}
