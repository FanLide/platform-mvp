const fs = require('fs');
const path = require('path');

const R2_ENABLED = !!(
  process.env.R2_ACCOUNT_ID &&
  process.env.R2_ACCESS_KEY_ID &&
  process.env.R2_SECRET_ACCESS_KEY &&
  process.env.R2_BUCKET &&
  process.env.R2_PUBLIC_BASE_URL
);

let s3 = null;
if (R2_ENABLED) {
  const { S3Client, PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
  s3 = {
    client: new S3Client({
      region: 'auto',
      endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      // A presigned PUT has no body yet. The SDK's default CRC32 calculation
      // would therefore sign the checksum of an empty body (AAAAAA==), which
      // R2 rejects when the browser subsequently uploads a non-empty file.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
      },
    }),
    PutObjectCommand,
    DeleteObjectCommand,
  };
}

function safeName(name) {
  return (name || 'file').replace(/[^\w.\-]/g, '_');
}

function localUrl(file) {
  return file && file.filename ? '/uploads/' + file.filename : '';
}

function shouldStoreInR2(file) {
  if (!R2_ENABLED || !file || !file.mimetype) return false;
  if (file.mimetype.startsWith('video/')) {
    return process.env.R2_STORE_VIDEO === 'true';
  }
  return file.mimetype.startsWith('image/') || file.mimetype.startsWith('audio/');
}

function publicBaseUrl() {
  return (process.env.R2_PUBLIC_BASE_URL || '').replace(/\/$/, '');
}

function publicUrlForKey(key) {
  return publicBaseUrl() + '/' + key;
}

function keyFromUrl(url) {
  const base = publicBaseUrl();
  if (!base || !url || !url.startsWith(base + '/')) return '';
  return decodeURIComponent(url.slice(base.length + 1));
}

async function persist(file, folder) {
  if (!file) return '';
  if (!shouldStoreInR2(file)) return localUrl(file);

  const key = [
    folder || 'media',
    new Date().toISOString().slice(0, 10),
    Date.now().toString(36) + '_' + safeName(file.originalname),
  ].join('/');

  const body = await fs.promises.readFile(file.path);
  await s3.client.send(new s3.PutObjectCommand({
    Bucket: process.env.R2_BUCKET,
    Key: key,
    Body: body,
    ContentType: file.mimetype,
  }));

  await fs.promises.unlink(file.path).catch(() => {});
  file.r2Key = key;
  file.url = publicUrlForKey(key);
  return file.url;
}

async function persistRequestFiles(req) {
  if (req.file) {
    await persist(req.file, req.file.fieldname || 'media');
  }
  if (req.files && typeof req.files === 'object') {
    for (const files of Object.values(req.files)) {
      for (const file of files || []) {
        await persist(file, file.fieldname || 'media');
      }
    }
  }
}

async function deleteByUrl(url) {
  const key = keyFromUrl(url);
  if (!key || !R2_ENABLED) return false;
  await s3.client.send(new s3.DeleteObjectCommand({
    Bucket: process.env.R2_BUCKET,
    Key: key,
  }));
  return true;
}

// 生成 R2 预签名 PUT URL，用于浏览器「直传」——大文件不经过 Node 进程。
// 返回 { key, uploadUrl, publicUrl, expiresIn }；R2 未配置时返回 null（调用方走 multer 兜底）。
async function presignPut({ folder, originalName, contentType, expiresIn } = {}) {
  if (!R2_ENABLED) return null;
  const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
  const key = [
    folder || 'media',
    new Date().toISOString().slice(0, 10),
    Date.now().toString(36) + '_' + safeName(originalName),
  ].join('/');
  const cmd = new s3.PutObjectCommand({
    Bucket: process.env.R2_BUCKET,
    Key: key,
    ContentType: contentType || 'application/octet-stream',
  });
  const ttl = expiresIn || 600; // 10 分钟
  const uploadUrl = await getSignedUrl(s3.client, cmd, {
    expiresIn: ttl,
    signableHeaders: new Set(['content-type']),
  });
  return { key, uploadUrl, publicUrl: publicUrlForKey(key), expiresIn: ttl };
}

module.exports = {
  R2_ENABLED,
  persist,
  persistRequestFiles,
  presignPut,
  deleteByUrl,
  localUrl,
  keyFromUrl,
};
