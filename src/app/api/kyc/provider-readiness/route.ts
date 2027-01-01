import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getDiditConfigurationReadiness } from '@/lib/didit-config';

export const dynamic = 'force-dynamic';

export async function GET(_req: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user }, error } = await supabase.auth.getUser();

    if (error || !user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }

    const readiness = getDiditConfigurationReadiness();
    return NextResponse.json(
      {
        ...readiness,
        // This endpoint checks only local environment configuration. It does
        // not create a session, call the billing API or attest workflow publication.
        check_type: 'environment_configuration_only',
      },
      { status: 200, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  } catch {
    return NextResponse.json(
      {
        provider: 'didit',
        status: 'invalid_configuration',
        ready: false,
        environment: 'live',
        missing: [],
        invalid: ['readiness_check_unavailable'],
        configured: {
          api_key: false,
          workflow_id: false,
          application_id: false,
          webhook_secret: false,
          callback_origin: false,
          api_url: false,
        },
        check_type: 'environment_configuration_only',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  }
}
