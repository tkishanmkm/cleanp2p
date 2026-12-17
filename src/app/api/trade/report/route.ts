import { NextResponse } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/lib/supabase/server';
import { insertPaxonesSystemMessage } from '@/lib/trade-system-messages';
import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';

export const dynamic = 'force-dynamic';

const REPORT_CATEGORIES = new Set([
  'CHARGEBACK',
  'OFF_PLATFORM',
  'INCORRECT_AMOUNT',
  'IDENTITY_MISMATCH',
  'PAYMENT_DELAY_FREEZE',
  'SUSPICIOUS_BEHAVIOR',
]);
const MAX_REPORT_BYTES = 16 * 1024;

function normalizeEvidenceUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  const raw = value.trim();
  if (!raw) return null;

  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    const allowedHost =
      host === 'drive.google.com' ||
      host === 'docs.google.com' ||
      host === 'dropbox.com' ||
      host.endsWith('.dropbox.com') ||
      host === '1drv.ms' ||
      host === 'onedrive.live.com' ||
      host.endsWith('.sharepoint.com');
    if (
      url.protocol !== 'https:' ||
      !allowedHost ||
      url.username ||
      url.password ||
      url.port ||
      url.href.length > 2048
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

export async function POST(req: Request) {
  try {
    const authClient = await createClient();
    const { data: { user }, error: authError } = await authClient.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'p2p:trade_report',
      userId: user.id,
      maxRequests: 15,
      windowSeconds: 600,
    });
    if (rateLimited) return rateLimited;

    const parsedBody = await readBoundedJsonObject(req, MAX_REPORT_BYTES);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }

    const body = parsedBody.data;
    const tradeId = typeof body.tradeId === 'string' ? body.tradeId.trim() : '';
    const category = typeof body.category === 'string' ? body.category.trim().toUpperCase() : '';
    const rawDescription = typeof body.description === 'string' ? body.description : '';
    const description = rawDescription
      .replace(/\u0000/g, '')
      .replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .trim();

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tradeId);
    const isPublicId = /^[a-zA-Z0-9_-]{1,64}$/.test(tradeId);
    if (!isUuid && !isPublicId) {
      return NextResponse.json({ error: 'A valid trade identifier is required.' }, { status: 400 });
    }
    if (!REPORT_CATEGORIES.has(category)) {
      return NextResponse.json({ error: 'Select a valid report category.' }, { status: 400 });
    }
    if (!description || description.length > 4000) {
      return NextResponse.json({ error: 'Report details must contain between 1 and 4000 characters.' }, { status: 400 });
    }

    const rawEvidence = body.evidenceUrls === undefined ? [] : body.evidenceUrls;
    if (!Array.isArray(rawEvidence) || rawEvidence.length > 3) {
      return NextResponse.json({ error: 'A maximum of three evidence links is allowed.' }, { status: 400 });
    }
    const evidenceUrls: string[] = [];
    for (const rawUrl of rawEvidence) {
      const evidenceUrl = normalizeEvidenceUrl(rawUrl);
      if (!evidenceUrl) {
        return NextResponse.json({
          error: 'Evidence links must be secure HTTPS share links from Google Drive, Dropbox, OneDrive, or SharePoint.',
        }, { status: 400 });
      }
      if (!evidenceUrls.includes(evidenceUrl)) evidenceUrls.push(evidenceUrl);
    }

    const admin = getSupabaseAdminClient();
    let tradeQuery = admin
      .from('trades')
      .select('id, trade_id, buyer_id, seller_id');
    if (isUuid) {
      tradeQuery = tradeQuery.eq('id', tradeId);
    } else {
      tradeQuery = tradeQuery.eq('trade_id', tradeId);
    }
    const { data: trade, error: tradeError } = await tradeQuery.maybeSingle();
    if (tradeError) {
      console.error('[TRADE_REPORT] Trade lookup failed:', tradeError.code || 'unknown');
      return NextResponse.json({ error: 'Unable to verify this trade.' }, { status: 503 });
    }
    if (!trade || typeof trade.id !== 'string') {
      return NextResponse.json({ error: 'Trade not found.' }, { status: 404 });
    }

    const isBuyer = trade.buyer_id === user.id;
    const isSeller = trade.seller_id === user.id;
    if (!isBuyer && !isSeller) {
      return NextResponse.json({ error: 'Only trade participants can report this trade.' }, { status: 403 });
    }

    const counterpartyId = isBuyer ? trade.seller_id : trade.buyer_id;
    if (!counterpartyId || (body.reportedUserId !== undefined && body.reportedUserId !== null &&
      body.reportedUserId !== counterpartyId)) {
      return NextResponse.json({ error: 'The reported account must be the other participant in this trade.' }, { status: 400 });
    }

    const recentWindow = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const { count: recentReportCount, error: rateLimitError } = await admin
      .from('trade_reports')
      .select('id', { count: 'exact', head: true })
      .eq('reporter_id', user.id)
      .gte('created_at', recentWindow);
    if (rateLimitError) {
      return NextResponse.json({ error: 'Report rate limit could not be verified.' }, { status: 503 });
    }
    if ((recentReportCount || 0) >= 5) {
      return NextResponse.json({ error: 'You have reached the report limit. Please contact support if this is urgent.' }, { status: 429 });
    }

    const canonicalPublicId = String(trade.trade_id || trade.id);
    const { data: report, error: reportError } = await admin
      .from('trade_reports')
      .insert({
        trade_id: trade.id,
        trade_public_id: canonicalPublicId,
        reporter_id: user.id,
        reported_user_id: counterpartyId,
        category,
        description,
        evidence_urls: evidenceUrls,
        status: 'PENDING_REVIEW',
      })
      .select('id, report_id, trade_id, trade_public_id, category, status, created_at')
      .single();

    if (reportError || !report) {
      console.error('[TRADE_REPORT] Report persistence failed:', reportError?.code || 'unknown');
      return NextResponse.json({ error: 'Your report could not be safely recorded. Please retry.' }, { status: 503 });
    }

    let notificationPosted = false;
    try {
      const { data: reporterProfile } = await admin
        .from('profiles')
        .select('username')
        .eq('id', user.id)
        .maybeSingle();
      const reporterName = String(reporterProfile?.username || 'Trader')
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .slice(0, 80) || 'Trader';

      await insertPaxonesSystemMessage(admin, {
        tradeId: trade.id,
        type: 'ISSUE_REPORTED',
        openerUsername: reporterName,
      });
      notificationPosted = true;
    } catch (error) {
      console.warn('[TRADE_REPORT] Ancillary chat notice failed after report was stored:', {
        error: error instanceof Error ? error.name : 'unknown',
      });
    }

    return NextResponse.json({
      success: true,
      report,
      notificationPosted,
      message: 'Report safely recorded for moderator review.',
    }, { status: 201 });
  } catch (error) {
    console.error('[TRADE_REPORT] Unexpected report failure:', error instanceof Error ? error.name : 'unknown');
    return NextResponse.json({ error: 'Unable to submit report safely.' }, { status: 500 });
  }
}
