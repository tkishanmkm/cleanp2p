-- Tighten direct API grants and make user/admin read policies explicit for financial and escrow tables.
BEGIN;

-- Internal custody, nonce, broadcast, queue, and platform-only ledgers are never client-accessible.
REVOKE ALL ON TABLE
  public.admin_main_wallets,
  public.deposit_address_nonces,
  public.deposit_chain_integrity_events,
  public.escrow_ledger,
  public.evm_gas_funding_nonce_incidents,
  public.financial_ledger,
  public.gas_funding_operations,
  public.hot_wallet_config,
  public.hot_wallet_nonces,
  public.hot_wallet_withdrawals,
  public.legacy_wallet_assets_archive,
  public.onchain_withdrawal_broadcasts,
  public.onchain_withdrawal_nonce_incidents,
  public.onchain_withdrawal_nonce_reservations,
  public.onchain_withdrawal_receipt_proofs,
  public.onchain_tron_withdrawal_receipt_proofs,
  public.onchain_utxo_withdrawal_receipt_proofs,
  public.platform_ledger_entries,
  public.sweep_logs,
  public.sweep_operation_audit_events,
  public.sweep_operations,
  public.sweep_queue,
  public.utxo_sweep_conflict_proofs
FROM PUBLIC, anon, authenticated;

-- Remove anonymous access to all financial/customer history tables.
REVOKE ALL ON TABLE
  public.deposit_addresses,
  public.deposits,
  public.ledger_entries,
  public.onchain_deposits,
  public.user_deposit_addresses,
  public.user_wallets,
  public.wallet_assets,
  public.wallet_balances,
  public.wallet_transactions,
  public.wallets,
  public.withdrawal_limits,
  public.withdrawals
FROM PUBLIC, anon;

-- Customer financial rows are read-only from the client. Mutations must use trusted RPC/server paths.
REVOKE INSERT, UPDATE, DELETE ON TABLE
  public.deposits,
  public.ledger_entries,
  public.onchain_deposits,
  public.user_wallets,
  public.wallet_assets,
  public.wallet_balances,
  public.wallet_transactions,
  public.wallets,
  public.withdrawal_limits,
  public.withdrawals
FROM authenticated;

GRANT SELECT ON TABLE
  public.deposits,
  public.ledger_entries,
  public.onchain_deposits,
  public.user_wallets,
  public.wallet_assets,
  public.wallet_balances,
  public.wallet_transactions,
  public.wallets,
  public.withdrawal_limits,
  public.withdrawals
TO authenticated;

-- Explicit user-owned and admin-read policies for customer history and wallet snapshots.
DROP POLICY IF EXISTS deposits_owner_select ON public.deposits;
CREATE POLICY deposits_owner_select ON public.deposits
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS deposits_admin_select ON public.deposits;
CREATE POLICY deposits_admin_select ON public.deposits
  FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS withdrawals_admin_select ON public.withdrawals;
CREATE POLICY withdrawals_admin_select ON public.withdrawals
  FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS wallet_assets_admin_select ON public.wallet_assets;
CREATE POLICY wallet_assets_admin_select ON public.wallet_assets
  FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS wallets_admin_select ON public.wallets;
CREATE POLICY wallets_admin_select ON public.wallets
  FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS wallet_balances_admin_select ON public.wallet_balances;
CREATE POLICY wallet_balances_admin_select ON public.wallet_balances
  FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS user_wallets_admin_select ON public.user_wallets;
CREATE POLICY user_wallets_admin_select ON public.user_wallets
  FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS wallet_transactions_admin_select ON public.wallet_transactions;
CREATE POLICY wallet_transactions_admin_select ON public.wallet_transactions
  FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS ledger_entries_admin_select ON public.ledger_entries;
CREATE POLICY ledger_entries_admin_select ON public.ledger_entries
  FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS onchain_deposits_admin_select ON public.onchain_deposits;
CREATE POLICY onchain_deposits_admin_select ON public.onchain_deposits
  FOR SELECT TO authenticated
  USING (public.is_admin());

-- Admin UI uses these read-only views/tables through its authenticated session.
REVOKE ALL ON TABLE public.admin_main_wallets, public.escrow_ledger FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.admin_main_wallets, public.escrow_ledger FROM authenticated;
GRANT SELECT ON TABLE public.admin_main_wallets, public.escrow_ledger TO authenticated;

DROP POLICY IF EXISTS admin_main_wallets_admin_select ON public.admin_main_wallets;
CREATE POLICY admin_main_wallets_admin_select ON public.admin_main_wallets
  FOR SELECT TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS escrow_ledger_admin_select ON public.escrow_ledger;
CREATE POLICY escrow_ledger_admin_select ON public.escrow_ledger
  FOR SELECT TO authenticated USING (public.is_admin());

-- Canonical and legacy trade records are read-only to participants; all state transitions use trusted RPCs.
REVOKE ALL ON TABLE public.trades, public.p2p_trades FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.trades, public.p2p_trades FROM authenticated;
GRANT SELECT ON TABLE public.trades, public.p2p_trades TO authenticated;
DROP POLICY IF EXISTS trades_update_policy ON public.trades;
DROP POLICY IF EXISTS "Users can update their own trades" ON public.p2p_trades;

-- Chat clients may read legacy messages, but can only create messages in canonical trade_messages.
REVOKE ALL ON TABLE public.trade_chat_messages FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.trade_chat_messages FROM authenticated;
GRANT SELECT ON TABLE public.trade_chat_messages TO authenticated;
DROP POLICY IF EXISTS "Trade chat participants can send messages" ON public.trade_chat_messages;

REVOKE ALL ON TABLE public.trade_messages FROM PUBLIC, anon;
REVOKE UPDATE, DELETE ON TABLE public.trade_messages FROM authenticated;
GRANT SELECT, INSERT ON TABLE public.trade_messages TO authenticated;

-- Evidence, attachments, reports, and legacy dispute rows are handled through authenticated server routes.
REVOKE ALL ON TABLE
  public.trade_attachments,
  public.trade_disputes,
  public.trade_files,
  public.trade_reports
FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS trade_attachments_participant_insert ON public.trade_attachments;

-- Moderator participation changes remain available only to authenticated admins under their existing RLS policies.
REVOKE ALL ON TABLE public.trade_moderator_participations FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.trade_moderator_participations TO authenticated;

COMMIT;
