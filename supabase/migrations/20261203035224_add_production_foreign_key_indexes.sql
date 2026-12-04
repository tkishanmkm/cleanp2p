-- Add supporting indexes for foreign keys flagged by the Supabase performance advisor.
-- These are non-unique indexes; they do not alter row data or uniqueness semantics.
CREATE INDEX IF NOT EXISTS ad_inventory_allocations_reservation_identity_idx
  ON public.ad_inventory_allocations (reservation_id, ad_id, owner_id, asset_symbol);
CREATE INDEX IF NOT EXISTS ad_inventory_events_actor_id_idx
  ON public.ad_inventory_events (actor_id);
CREATE INDEX IF NOT EXISTS ad_inventory_events_allocation_id_idx
  ON public.ad_inventory_events (allocation_id);
CREATE INDEX IF NOT EXISTS ad_inventory_events_owner_id_idx
  ON public.ad_inventory_events (owner_id);
CREATE INDEX IF NOT EXISTS ad_offline_open_attempts_buyer_id_idx
  ON public.ad_offline_open_attempts (buyer_id);
CREATE INDEX IF NOT EXISTS evm_gas_funding_nonce_incidents_sweep_id_idx
  ON public.evm_gas_funding_nonce_incidents (sweep_id);
CREATE INDEX IF NOT EXISTS support_admin_activity_emergency_session_id_idx
  ON public.support_admin_activity (emergency_session_id);
CREATE INDEX IF NOT EXISTS support_admin_dispute_recommendations_emergency_session_id_idx
  ON public.support_admin_dispute_recommendations (emergency_session_id);
CREATE INDEX IF NOT EXISTS support_admin_dispute_recommendations_reviewed_by_idx
  ON public.support_admin_dispute_recommendations (reviewed_by);
CREATE INDEX IF NOT EXISTS support_admin_dispute_recommendations_support_admin_id_idx
  ON public.support_admin_dispute_recommendations (support_admin_id);
CREATE INDEX IF NOT EXISTS support_admin_dispute_recommendations_trade_id_idx
  ON public.support_admin_dispute_recommendations (trade_id);
CREATE INDEX IF NOT EXISTS support_admin_emergency_sessions_revoked_by_admin_id_idx
  ON public.support_admin_emergency_sessions (revoked_by_admin_id);
CREATE INDEX IF NOT EXISTS support_admin_grants_granted_by_admin_id_idx
  ON public.support_admin_grants (granted_by_admin_id);