import { NextRequest, NextResponse } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/utils/supabase/server';
import { uploadToB2, compressAvatar, deleteFromB2, detectSafeRasterImageMime, isB2Configured } from '@/lib/b2';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';

export const dynamic = 'force-dynamic';

const MAX_AVATAR_REQUEST_BYTES = 10 * 1024 * 1024 + 256 * 1024;

async function readBoundedAvatarBody(req: Request): Promise<Uint8Array | null> {
  const reader = req.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_AVATAR_REQUEST_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

export async function DELETE(req: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const admin = getSupabaseAdminClient();

    // Clear the authoritative profile references before deleting public avatar objects.
    const { error: profileUpdateError } = await admin
      .from('profiles')
      .update({
        avatar_url: null,
        photo_url: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', user.id);
    if (profileUpdateError) {
      return NextResponse.json({ error: 'Unable to remove the profile picture safely.' }, { status: 503 });
    }

    // 2. Clear Supabase Auth user metadata
    try {
      await admin.auth.admin.updateUserById(user.id, {
        user_metadata: {
          avatar_url: null,
          photo_url: null,
          picture: null,
          photoURL: null,
        },
      });
    } catch (authMetaErr) {
      console.warn('Auth metadata update error (non-fatal):', authMetaErr);
    }

    // Delete all supported avatar variants after the authoritative profile
    // reference has been cleared; report the orphan cleanup status explicitly.
    const deletionResults = await Promise.all([
      deleteFromB2(`avatars/${user.id}.webp`),
      deleteFromB2(`avatars/${user.id}.jpg`),
      deleteFromB2(`avatars/${user.id}.png`),
      deleteFromB2(`avatars/${user.id}.jpeg`),
    ]);
    const cleanupPending = deletionResults.some((deleted) => !deleted);
    if (cleanupPending) console.warn('[Avatar] One or more old profile image objects need cleanup.');

    return NextResponse.json({
      success: true,
      message: 'Avatar deleted successfully and synced across platform.',
    });
  } catch (err: any) {
    console.error('Error deleting avatar:', err);
    return NextResponse.json({ error: 'Failed to delete avatar.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'upload:avatar_upload',
      userId: user.id,
      maxRequests: 15,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const contentLengthHeader = req.headers.get('content-length');
    const contentLength = contentLengthHeader ? Number(contentLengthHeader) : null;
    if (contentLength !== null && (!Number.isFinite(contentLength) || contentLength > MAX_AVATAR_REQUEST_BYTES)) {
      return NextResponse.json({ error: 'Image upload exceeds the 10MB limit.' }, { status: 413 });
    }

    const requestBytes = await readBoundedAvatarBody(req);
    if (requestBytes === null) {
      return NextResponse.json({ error: 'Image upload exceeds the 10MB limit.' }, { status: 413 });
    }

    const multipartHeaders = new Headers(req.headers);
    multipartHeaders.delete('content-length');
    let formData: FormData;
    try {
      const multipartBody = new ArrayBuffer(requestBytes.byteLength);
      new Uint8Array(multipartBody).set(requestBytes);
      formData = await new Request(req.url, {
        method: 'POST',
        headers: multipartHeaders,
        body: multipartBody,
      }).formData();
    } catch {
      return NextResponse.json({ error: 'Malformed avatar upload request.' }, { status: 400 });
    }

    const fileValue = formData.get('file');
    const file = fileValue instanceof File ? fileValue : null;
    if (!file || file.size <= 0) {
      return NextResponse.json({ error: 'A non-empty image file is required.' }, { status: 400 });
    }

    if (file.size > 10 * 1024 * 1024) {
      return NextResponse.json({ error: 'Image exceeds 10MB limit' }, { status: 413 });
    }

    const rawArrayBuffer = await file.arrayBuffer();
    const rawBuffer = Buffer.from(rawArrayBuffer);
    const detectedMime = detectSafeRasterImageMime(rawBuffer);
    if (!detectedMime || detectedMime === 'image/gif') {
      return NextResponse.json({ error: 'Only valid JPEG, PNG, or WebP images are supported.' }, { status: 415 });
    }
    const declaredMime = String(file.type || '').split(';')[0].trim().toLowerCase();
    if (declaredMime && declaredMime !== detectedMime) {
      return NextResponse.json({ error: 'Image content does not match its declared file type.' }, { status: 415 });
    }
    if (!isB2Configured()) {
      return NextResponse.json({ error: 'Profile picture storage is temporarily unavailable.' }, { status: 503 });
    }

    // Compress & resize DP (Avatar) with sharp (512x512 WebP / JPEG)
    const { buffer: compressedBuffer, contentType: mimeType, extension: fileExt } =
      await compressAvatar(rawBuffer);

    const objectKey = `avatars/${user.id}.${fileExt}`;
    let avatarUrl = '';
    const admin = getSupabaseAdminClient();

    // Store only processed raster output in B2. Do not fall back to large
    // data-URI profile fields or claim storage success when B2 is unavailable.
    try {
      await uploadToB2(objectKey, compressedBuffer, mimeType);
    } catch {
      return NextResponse.json({ error: 'Unable to store the profile picture securely.' }, { status: 503 });
    }
    avatarUrl = `/api/media/avatar/${user.id}?ext=${fileExt}&v=${Date.now()}`;

    // Update user profile only after the object has been safely stored.
    const { data: updatedProfile, error: profileUpdateError } = await admin
      .from('profiles')
      .update({
        avatar_url: avatarUrl,
        photo_url: avatarUrl,
        updated_at: new Date().toISOString(),
      })
      .eq('id', user.id)
      .select('id')
      .maybeSingle();

    if (profileUpdateError || !updatedProfile) {
      await deleteFromB2(objectKey);
      return NextResponse.json({ error: 'Unable to save the profile picture reference.' }, { status: 503 });
    }

    // Remove prior format variants left by earlier deployments. The current
    // WebP key is preserved; failed deletes are logged for scheduled cleanup.
    const oldVariantResults = await Promise.all([
      deleteFromB2(`avatars/${user.id}.jpg`),
      deleteFromB2(`avatars/${user.id}.png`),
      deleteFromB2(`avatars/${user.id}.jpeg`),
    ]);
    if (oldVariantResults.some((deleted) => !deleted)) {
      console.warn('[Avatar] Previous image variants could not all be deleted.');
    }

    // Update Supabase Auth user metadata
    try {
      await admin.auth.admin.updateUserById(user.id, {
        user_metadata: {
          avatar_url: avatarUrl,
          photo_url: avatarUrl,
          picture: avatarUrl,
          photoURL: avatarUrl,
        },
      });
    } catch (authMetaErr) {
      console.warn('Auth metadata update error (non-fatal):', authMetaErr);
    }

    return NextResponse.json({
      success: true,
      avatarUrl,
      avatar_url: avatarUrl,
      message: 'Profile picture (DP) compressed and saved to Backblaze B2 successfully.',
    });
  } catch (err: any) {
    console.error('Error uploading avatar:', err);
    return NextResponse.json({ error: 'Failed to upload avatar.' }, { status: 500 });
  }
}
