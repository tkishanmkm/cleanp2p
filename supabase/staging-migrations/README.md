# Staging-only migrations

These SQL files preserve the small compatibility changes applied to the pre-existing
cleanp2p-staging project during isolated testing on 2026-11-28.

DO NOT move these files into supabase/migrations or replay them in production.
The staging project is an older partial schema and is not a clone of paxonesflows.
In particular, the presence-column migration exists only to let the presence RPC
contract be exercised against the old staging profiles table.

Production migrations remain exclusively in supabase/migrations.