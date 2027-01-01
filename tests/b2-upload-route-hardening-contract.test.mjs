import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const b2 = read('src/lib/b2.ts');
const validator = read('src/lib/trade-attachment-validation.ts');
const avatarUpload = read('src/app/api/user/profile/avatar/route.ts');
const avatarProxy = read('src/app/api/media/avatar/[userId]/route.ts');
const legacyUpload = read('src/app/api/upload/trade-media/route.ts');
const tradeUpload = read('src/app/api/trades/[tradeId]/files/upload/route.ts');
const mediaProxy = read('src/app/api/trade/media/route.ts');
const genericSigner = read('src/app/api/media/signed-url/route.ts');
const chatUploader = read('src/components/TradeChatFileUploader.tsx');

test('avatar upload bounds multipart before parsing and fails closed on invalid or unprocessed images', () => {
  const bodyGate = avatarUpload.indexOf('readBoundedAvatarBody(req)');
  const formParse = avatarUpload.indexOf('.formData()', bodyGate);
  assert.ok(bodyGate >= 0 && formParse > bodyGate);
  assert.match(avatarUpload, /MAX_AVATAR_REQUEST_BYTES = 10 \* 1024 \* 1024/);
  assert.match(avatarUpload, /file\.size > 10 \* 1024 \* 1024/);
  assert.match(avatarUpload, /detectSafeRasterImageMime\(rawBuffer\)/);
  assert.match(avatarUpload, /await compressAvatar\(rawBuffer\)/);
  assert.match(avatarUpload, /isB2Configured\(\)/);
  assert.doesNotMatch(avatarUpload, /data:\$\{mimeType\};base64/);
});

test('avatar cache is versioned, validates byte signatures and cannot bypass the verifier with a presigned redirect', () => {
  assert.match(avatarProxy, /const cacheKey = \`\$\{userId\}:\$\{requestedVersion\}\`/);
  assert.match(avatarProxy, /detectSafeRasterImageMime\(buffer\)/);
  assert.match(avatarProxy, /detectSafeRasterImageMime\(fileData\.buffer\)/);
  assert.doesNotMatch(avatarProxy, /getPresignedDownloadUrl/);
  assert.match(avatarProxy, /max-age=60/);
});

test('shared trade media validator checks signatures, exact MIME and extension across the allowlist', () => {
  assert.match(validator, /detectSafeRasterImageMime/);
  assert.match(validator, /mimeType !== imageMime/);
  assert.match(validator, /extension/);
  for (const signature of ["'%PDF-'", "'ftyp'", "'GIF89a'", "'RIFF'", '0x1a, 0x45, 0xdf, 0xa3', '0xd0, 0xcf, 0x11, 0xe0']) {
    assert.ok(validator.includes(signature), 'missing signature test for ' + signature);
  }
  assert.match(b2, /validateTradeAttachmentBytes\(buffer, mimeType, fileName\)/);
});

test('both trade upload routes validate before uploading and generate collision-resistant keys', () => {
  const legacyValidation = legacyUpload.indexOf('compressTradeMedia(rawBuffer');
  const legacyUploadCall = legacyUpload.indexOf('uploadToB2(key, finalBuffer');
  assert.ok(legacyValidation >= 0 && legacyUploadCall > legacyValidation, 'legacy route must pass through shared signature validator before B2 upload');
  assert.match(b2, /validateTradeAttachmentBytes\(buffer, mimeType, fileName\)/);

  const resourceValidation = tradeUpload.indexOf('validateTradeAttachmentBytes(uploadBuffer');
  const resourceUploadCall = tradeUpload.indexOf('uploadToB2(objectKey, uploadBuffer');
  assert.ok(resourceValidation >= 0 && resourceUploadCall > resourceValidation, 'resource route must validate before B2 upload');

  for (const [name, route] of [['legacy', legacyUpload], ['resource', tradeUpload]]) {
    assert.match(route, /randomUUID\(\)/, name + ': object name is not timestamp-only');
    assert.match(route, /status:\s*415/, name + ': invalid media has an explicit unsupported-type response');
    assert.match(route, /readBoundedRequestBody\(req\)/);
  }
});

test('legacy attachment endpoint requires verified active elevated admin for nonparticipants', () => {
  const adminResolver = tradeUpload.indexOf('verify_admin_login');
  const participantGate = tradeUpload.indexOf('if (!trade || (!isElevatedAdmin');
  assert.ok(adminResolver >= 0 && participantGate > adminResolver);
  assert.match(tradeUpload, /elevatedAccountBlocked/);
  assert.match(tradeUpload, /profile\.is_emergency_frozen/);
  assert.match(tradeUpload, /profile\.is_minor_restricted/);
  assert.match(tradeUpload, /is_moderator: isElevatedAdmin/);
});

test('private trade media requires a registered nonexternal file and its matching chat message', () => {
  assert.match(mediaProxy, /\.from\('trade_files'\)[\s\S]*?\.or\('is_external_link\.is\.null,is_external_link\.eq\.false'\)/);
  assert.match(mediaProxy, /\.from\('trade_messages'\)/);
  assert.match(mediaProxy, /mediaMessage\.sender_id/);
  assert.match(mediaProxy, /Content-Disposition/);
  assert.match(mediaProxy, /Content-Security-Policy/);
  const decompression = mediaProxy.indexOf('gunzipSync');
  const imageCheck = mediaProxy.indexOf('detectSafeRasterImageMime(buffer)');
  const headers = mediaProxy.indexOf('const headers:', imageCheck);
  assert.ok(decompression > 0 && imageCheck > decompression && headers > imageCheck);
  assert.match(mediaProxy, /Trade attachment could not be decoded safely/);
});

test('generic object-key URL signing stays retired and chat picker matches server allowlist', () => {
  assert.match(genericSigner, /status: 410/);
  assert.match(genericSigner, /Generic object-key signing is disabled/);
  assert.match(chatUploader, /image\/jpeg,image\/png,image\/webp,image\/gif,video\/mp4,video\/webm,application\/pdf/);
  assert.doesNotMatch(chatUploader, /accept="image\/\*[,"]/);
});
