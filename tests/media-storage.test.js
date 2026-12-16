'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

describe('R2 direct upload', () => {
  it('binds the validated content type without signing an empty-body checksum', () => {
    const modulePath = path.join(__dirname, '..', 'lib', 'media-storage.js');
    const script = `
      const storage = require(${JSON.stringify(modulePath)});
      storage.presignPut({
        folder: 'audio',
        originalName: 'chapter.mp3',
        contentType: 'audio/mpeg',
      }).then((result) => process.stdout.write(result.uploadUrl));
    `;
    const uploadUrl = execFileSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
        R2_ACCESS_KEY_ID: 'test-access-key',
        R2_SECRET_ACCESS_KEY: 'test-secret-key',
        R2_BUCKET: 'test-bucket',
        R2_PUBLIC_BASE_URL: 'https://media.example.com',
      },
    });

    const params = new URL(uploadUrl).searchParams;
    assert.equal(params.has('x-amz-checksum-crc32'), false);
    assert.equal(params.get('X-Amz-Content-Sha256'), 'UNSIGNED-PAYLOAD');
    assert.ok(params.get('X-Amz-SignedHeaders').split(';').includes('content-type'));
  });
});
