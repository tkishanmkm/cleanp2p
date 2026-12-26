// Generated read-only from Supabase project eaiwgfxoiwxepinvcykg

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.17"
  }
  public: {
    Tables: {
      ad_inventory_allocations: {
        Row: {
          ad_id: string
          asset_symbol: string
          created_at: string
          id: string
          idempotency_key: string
          owner_id: string
          principal_amount: number
          reservation_id: string
          settled_at: string | null
          state: string
          trade_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          ad_id: string
          asset_symbol: string
          created_at?: string
          id?: string
          idempotency_key: string
          owner_id: string
          principal_amount: number
          reservation_id: string
          settled_at?: string | null
          state: string
          trade_id: string
          updated_at?: string
        }
        Update: {
          ad_id?: string
          asset_symbol?: string
          created_at?: string
          id?: string
          idempotency_key?: string
          owner_id?: string
          principal_amount?: number
          reservation_id?: string
          settled_at?: string | null
          state?: string
          trade_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "ad_inventory_allocations_reservation_identity_fkey"
            columns: ["reservation_id", "ad_id", "owner_id", "asset_symbol"]
            isOneToOne: false
            referencedRelation: "ad_inventory_reservations"
            referencedColumns: ["id", "ad_id", "owner_id", "asset_symbol"]
          },
          {
            foreignKeyName: "ad_inventory_allocations_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: true
            referencedRelation: "dispute_details_view"
            referencedColumns: ["trade_db_id"]
          },
          {
            foreignKeyName: "ad_inventory_allocations_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: true
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      ad_inventory_events: {
        Row: {
          actor_id: string | null
          allocation_id: string | null
          amount: number
          created_at: string
          event_type: string
          id: string
          idempotency_key: string
          metadata: NonNullable<Json>
          owner_id: string
          reservation_id: string
          trade_id: string | null
        }
        ComputedFields: never
        Insert: {
          actor_id?: string | null
          allocation_id?: string | null
          amount: number
          created_at?: string
          event_type: string
          id?: string
          idempotency_key: string
          metadata?: NonNullable<Json>
          owner_id: string
          reservation_id: string
          trade_id?: string | null
        }
        Update: {
          actor_id?: string | null
          allocation_id?: string | null
          amount?: number
          created_at?: string
          event_type?: string
          id?: string
          idempotency_key?: string
          metadata?: NonNullable<Json>
          owner_id?: string
          reservation_id?: string
          trade_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ad_inventory_events_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ad_inventory_events_allocation_id_fkey"
            columns: ["allocation_id"]
            isOneToOne: false
            referencedRelation: "ad_inventory_allocations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ad_inventory_events_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ad_inventory_events_reservation_id_fkey"
            columns: ["reservation_id"]
            isOneToOne: false
            referencedRelation: "ad_inventory_reservations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ad_inventory_events_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "dispute_details_view"
            referencedColumns: ["trade_db_id"]
          },
          {
            foreignKeyName: "ad_inventory_events_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      ad_inventory_reservations: {
        Row: {
          ad_id: string
          asset_symbol: string
          consumed_amount: number
          created_at: string
          id: string
          in_escrow_amount: number
          owner_id: string
          public_ad_id: string
          released_amount: number
          remaining_amount: number
          status: string
          total_reserved_amount: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          ad_id: string
          asset_symbol: string
          consumed_amount?: number
          created_at?: string
          id?: string
          in_escrow_amount?: number
          owner_id: string
          public_ad_id: string
          released_amount?: number
          remaining_amount: number
          status: string
          total_reserved_amount: number
          updated_at?: string
        }
        Update: {
          ad_id?: string
          asset_symbol?: string
          consumed_amount?: number
          created_at?: string
          id?: string
          in_escrow_amount?: number
          owner_id?: string
          public_ad_id?: string
          released_amount?: number
          remaining_amount?: number
          status?: string
          total_reserved_amount?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "ad_inventory_reservations_ad_id_fkey"
            columns: ["ad_id"]
            isOneToOne: true
            referencedRelation: "ads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ad_inventory_reservations_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      ad_offline_open_attempts: {
        Row: {
          ad_key: string
          buyer_id: string
          created_at: string
          id: string
          idempotency_key: string
        }
        ComputedFields: never
        Insert: {
          ad_key: string
          buyer_id: string
          created_at?: string
          id?: string
          idempotency_key: string
        }
        Update: {
          ad_key?: string
          buyer_id?: string
          created_at?: string
          id?: string
          idempotency_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "ad_offline_open_attempts_buyer_id_fkey"
            columns: ["buyer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      address_derivation_counters: {
        Row: {
          chain: string
          next_index: number | null
        }
        ComputedFields: never
        Insert: {
          chain: string
          next_index?: number | null
        }
        Update: {
          chain?: string
          next_index?: number | null
        }
        Relationships: []
      }
      admin_2fa_rate_limits: {
        Row: {
          admin_id: string
          failures: number
          updated_at: string
          window_started_at: string
        }
        ComputedFields: never
        Insert: {
          admin_id: string
          failures?: number
          updated_at?: string
          window_started_at: string
        }
        Update: {
          admin_id?: string
          failures?: number
          updated_at?: string
          window_started_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_2fa_rate_limits_admin_id_fkey"
            columns: ["admin_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      admin_audit_logs: {
        Row: {
          action: string
          admin_email: string | null
          admin_id: string
          created_at: string
          details: NonNullable<Json>
          id: string
          target_id: string | null
          target_user_id: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          admin_email?: string | null
          admin_id: string
          created_at?: string
          details?: NonNullable<Json>
          id?: string
          target_id?: string | null
          target_user_id?: string | null
        }
        Update: {
          action?: string
          admin_email?: string | null
          admin_id?: string
          created_at?: string
          details?: NonNullable<Json>
          id?: string
          target_id?: string | null
          target_user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "admin_audit_logs_admin_id_fkey"
            columns: ["admin_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      admin_main_wallets: {
        Row: {
          balance: number
          currency: string
          id: string
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          balance?: number
          currency: string
          id?: string
          updated_at?: string | null
        }
        Update: {
          balance?: number
          currency?: string
          id?: string
          updated_at?: string | null
        }
        Relationships: []
      }
      admin_user_status_snapshots: {
        Row: {
          applied_ban_reason: string | null
          applied_is_banned: boolean | null
          applied_is_suspended: boolean | null
          applied_status: string | null
          conflict_detected: boolean
          conflict_reason: string | null
          created_at: string
          created_by_admin_email: string | null
          created_by_admin_id: string | null
          id: string
          is_restored: boolean
          operation_run_id: string
          operation_type: string
          previous_ban_reason: string | null
          previous_banned_at: string | null
          previous_is_banned: boolean | null
          previous_is_suspended: boolean | null
          previous_status: string | null
          restored_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          applied_ban_reason?: string | null
          applied_is_banned?: boolean | null
          applied_is_suspended?: boolean | null
          applied_status?: string | null
          conflict_detected?: boolean
          conflict_reason?: string | null
          created_at?: string
          created_by_admin_email?: string | null
          created_by_admin_id?: string | null
          id?: string
          is_restored?: boolean
          operation_run_id: string
          operation_type: string
          previous_ban_reason?: string | null
          previous_banned_at?: string | null
          previous_is_banned?: boolean | null
          previous_is_suspended?: boolean | null
          previous_status?: string | null
          restored_at?: string | null
          user_id: string
        }
        Update: {
          applied_ban_reason?: string | null
          applied_is_banned?: boolean | null
          applied_is_suspended?: boolean | null
          applied_status?: string | null
          conflict_detected?: boolean
          conflict_reason?: string | null
          created_at?: string
          created_by_admin_email?: string | null
          created_by_admin_id?: string | null
          id?: string
          is_restored?: boolean
          operation_run_id?: string
          operation_type?: string
          previous_ban_reason?: string | null
          previous_banned_at?: string | null
          previous_is_banned?: boolean | null
          previous_is_suspended?: boolean | null
          previous_status?: string | null
          restored_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_user_status_snapshots_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      ads: {
        Row: {
          active: boolean | null
          ad_tags: string[] | null
          allowed_countries: string[] | null
          asset: string | null
          asset_symbol: string
          auto_reply: string | null
          available_amount: number | null
          blocked_countries: string[] | null
          coin: string | null
          country_code: string | null
          created_at: string | null
          crypto_currency: string | null
          currency: string | null
          fiat_currency: string | null
          fiat_symbol: string
          fixed_price: number | null
          fixed_rate: number | null
          id: string
          is_active: boolean | null
          is_deleted: boolean | null
          is_fixed: boolean | null
          label: string | null
          margin: number | null
          margin_percentage: number | null
          margin_rate: number | null
          max_amount: number | null
          max_limit: number
          min_amount: number | null
          min_completed_trades: number | null
          min_limit: number
          min_trade_count: number | null
          min_trade_limit_usd: number | null
          offer_label: string | null
          offline_open_attempts: number
          offline_open_last_at: string | null
          payment_methods: string[] | null
          payment_time_limit: number | null
          payment_window: number | null
          payment_window_minutes: number | null
          price: number
          price_margin: number | null
          price_type: string | null
          pricing_type: string | null
          public_ad_id: string | null
          public_id: string | null
          rate_adjustment: number | null
          rate_percent: number | null
          rate_type: string | null
          remarks: string | null
          require_email_verified: boolean | null
          require_full_name_verified: boolean | null
          require_kyc: boolean | null
          require_phone_verified: boolean | null
          require_verified_users: boolean | null
          status: string | null
          surplus_amount: number | null
          tags: string[] | null
          targeted_countries: string[] | null
          terms: string | null
          token_symbol: string | null
          total_amount: number | null
          trade_type: string | null
          type: string
          unit_price: number | null
          updated_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean | null
          ad_tags?: string[] | null
          allowed_countries?: string[] | null
          asset?: string | null
          asset_symbol?: string
          auto_reply?: string | null
          available_amount?: number | null
          blocked_countries?: string[] | null
          coin?: string | null
          country_code?: string | null
          created_at?: string | null
          crypto_currency?: string | null
          currency?: string | null
          fiat_currency?: string | null
          fiat_symbol?: string
          fixed_price?: number | null
          fixed_rate?: number | null
          id?: string
          is_active?: boolean | null
          is_deleted?: boolean | null
          is_fixed?: boolean | null
          label?: string | null
          margin?: number | null
          margin_percentage?: number | null
          margin_rate?: number | null
          max_amount?: number | null
          max_limit: number
          min_amount?: number | null
          min_completed_trades?: number | null
          min_limit: number
          min_trade_count?: number | null
          min_trade_limit_usd?: number | null
          offer_label?: string | null
          offline_open_attempts?: number
          offline_open_last_at?: string | null
          payment_methods?: string[] | null
          payment_time_limit?: number | null
          payment_window?: number | null
          payment_window_minutes?: number | null
          price: number
          price_margin?: number | null
          price_type?: string | null
          pricing_type?: string | null
          public_ad_id?: string | null
          public_id?: string | null
          rate_adjustment?: number | null
          rate_percent?: number | null
          rate_type?: string | null
          remarks?: string | null
          require_email_verified?: boolean | null
          require_full_name_verified?: boolean | null
          require_kyc?: boolean | null
          require_phone_verified?: boolean | null
          require_verified_users?: boolean | null
          status?: string | null
          surplus_amount?: number | null
          tags?: string[] | null
          targeted_countries?: string[] | null
          terms?: string | null
          token_symbol?: string | null
          total_amount?: number | null
          trade_type?: string | null
          type: string
          unit_price?: number | null
          updated_at?: string | null
          user_id: string
        }
        Update: {
          active?: boolean | null
          ad_tags?: string[] | null
          allowed_countries?: string[] | null
          asset?: string | null
          asset_symbol?: string
          auto_reply?: string | null
          available_amount?: number | null
          blocked_countries?: string[] | null
          coin?: string | null
          country_code?: string | null
          created_at?: string | null
          crypto_currency?: string | null
          currency?: string | null
          fiat_currency?: string | null
          fiat_symbol?: string
          fixed_price?: number | null
          fixed_rate?: number | null
          id?: string
          is_active?: boolean | null
          is_deleted?: boolean | null
          is_fixed?: boolean | null
          label?: string | null
          margin?: number | null
          margin_percentage?: number | null
          margin_rate?: number | null
          max_amount?: number | null
          max_limit?: number
          min_amount?: number | null
          min_completed_trades?: number | null
          min_limit?: number
          min_trade_count?: number | null
          min_trade_limit_usd?: number | null
          offer_label?: string | null
          offline_open_attempts?: number
          offline_open_last_at?: string | null
          payment_methods?: string[] | null
          payment_time_limit?: number | null
          payment_window?: number | null
          payment_window_minutes?: number | null
          price?: number
          price_margin?: number | null
          price_type?: string | null
          pricing_type?: string | null
          public_ad_id?: string | null
          public_id?: string | null
          rate_adjustment?: number | null
          rate_percent?: number | null
          rate_type?: string | null
          remarks?: string | null
          require_email_verified?: boolean | null
          require_full_name_verified?: boolean | null
          require_kyc?: boolean | null
          require_phone_verified?: boolean | null
          require_verified_users?: boolean | null
          status?: string | null
          surplus_amount?: number | null
          tags?: string[] | null
          targeted_countries?: string[] | null
          terms?: string | null
          token_symbol?: string | null
          total_amount?: number | null
          trade_type?: string | null
          type?: string
          unit_price?: number | null
          updated_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ads_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      advertisements: {
        Row: {
          created_at: string
          crypto_currency: string
          fiat_currency: string
          id: string
          is_active: boolean
          max_limit: number
          min_limit: number
          price: number
          public_id: string | null
          type: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          crypto_currency: string
          fiat_currency: string
          id: string
          is_active?: boolean
          max_limit: number
          min_limit: number
          price: number
          public_id?: string | null
          type: string
          user_id: string
        }
        Update: {
          created_at?: string
          crypto_currency?: string
          fiat_currency?: string
          id?: string
          is_active?: boolean
          max_limit?: number
          min_limit?: number
          price?: number
          public_id?: string | null
          type?: string
          user_id?: string
        }
        Relationships: []
      }
      app_admins: {
        Row: {
          granted_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          granted_at?: string | null
          user_id: string
        }
        Update: {
          granted_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      app_settings: {
        Row: {
          key: string
          updated_at: string | null
          value: string
        }
        ComputedFields: never
        Insert: {
          key: string
          updated_at?: string | null
          value: string
        }
        Update: {
          key?: string
          updated_at?: string | null
          value?: string
        }
        Relationships: []
      }
      assets: {
        Row: {
          code: string
          created_at: string
          decimals: number
          is_enabled: boolean
          name: string
        }
        ComputedFields: never
        Insert: {
          code: string
          created_at?: string
          decimals: number
          is_enabled?: boolean
          name: string
        }
        Update: {
          code?: string
          created_at?: string
          decimals?: number
          is_enabled?: boolean
          name?: string
        }
        Relationships: []
      }
      confirmed_sweep_finality_incidents: {
        Row: {
          baseline_block_hash: string | null
          baseline_block_number: number | null
          baseline_execution_status: string | null
          created_at: string
          details: NonNullable<Json>
          first_seen_at: string
          id: string
          incident_type: string
          last_seen_at: string
          network: string
          observed_block_hash: string | null
          observed_block_number: number | null
          observed_confirmations: number | null
          observed_execution_status: string | null
          occurrence_count: number
          reason_code: string
          status: string
          sweep_id: string
          tx_hash: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          baseline_block_hash?: string | null
          baseline_block_number?: number | null
          baseline_execution_status?: string | null
          created_at?: string
          details?: NonNullable<Json>
          first_seen_at?: string
          id?: string
          incident_type: string
          last_seen_at?: string
          network: string
          observed_block_hash?: string | null
          observed_block_number?: number | null
          observed_confirmations?: number | null
          observed_execution_status?: string | null
          occurrence_count?: number
          reason_code: string
          status?: string
          sweep_id: string
          tx_hash: string
          updated_at?: string
        }
        Update: {
          baseline_block_hash?: string | null
          baseline_block_number?: number | null
          baseline_execution_status?: string | null
          created_at?: string
          details?: NonNullable<Json>
          first_seen_at?: string
          id?: string
          incident_type?: string
          last_seen_at?: string
          network?: string
          observed_block_hash?: string | null
          observed_block_number?: number | null
          observed_confirmations?: number | null
          observed_execution_status?: string | null
          occurrence_count?: number
          reason_code?: string
          status?: string
          sweep_id?: string
          tx_hash?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "confirmed_sweep_finality_incidents_sweep_id_fkey"
            columns: ["sweep_id"]
            isOneToOne: false
            referencedRelation: "sweep_operations"
            referencedColumns: ["id"]
          },
        ]
      }
      confirmed_sweep_finality_monitor: {
        Row: {
          baseline_block_hash: string | null
          baseline_block_number: number | null
          baseline_execution_status: string | null
          created_at: string
          last_block_hash: string | null
          last_block_number: number | null
          last_checked_at: string | null
          last_confirmations: number | null
          last_error: string | null
          last_execution_status: string | null
          last_observation_status: string
          last_reason_code: string | null
          lease_expires_at: string | null
          network: string
          next_check_at: string
          occurrence_count: number
          sweep_id: string
          tx_hash: string
          updated_at: string
          worker_id: string | null
        }
        ComputedFields: never
        Insert: {
          baseline_block_hash?: string | null
          baseline_block_number?: number | null
          baseline_execution_status?: string | null
          created_at?: string
          last_block_hash?: string | null
          last_block_number?: number | null
          last_checked_at?: string | null
          last_confirmations?: number | null
          last_error?: string | null
          last_execution_status?: string | null
          last_observation_status?: string
          last_reason_code?: string | null
          lease_expires_at?: string | null
          network: string
          next_check_at?: string
          occurrence_count?: number
          sweep_id: string
          tx_hash: string
          updated_at?: string
          worker_id?: string | null
        }
        Update: {
          baseline_block_hash?: string | null
          baseline_block_number?: number | null
          baseline_execution_status?: string | null
          created_at?: string
          last_block_hash?: string | null
          last_block_number?: number | null
          last_checked_at?: string | null
          last_confirmations?: number | null
          last_error?: string | null
          last_execution_status?: string | null
          last_observation_status?: string
          last_reason_code?: string | null
          lease_expires_at?: string | null
          network?: string
          next_check_at?: string
          occurrence_count?: number
          sweep_id?: string
          tx_hash?: string
          updated_at?: string
          worker_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "confirmed_sweep_finality_monitor_sweep_id_fkey"
            columns: ["sweep_id"]
            isOneToOne: true
            referencedRelation: "sweep_operations"
            referencedColumns: ["id"]
          },
        ]
      }
      crypto_market_prices: {
        Row: {
          asset_symbol: string
          fiat_symbol: string
          id: string
          price_in_fiat: number
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          asset_symbol: string
          fiat_symbol: string
          id?: string
          price_in_fiat: number
          updated_at?: string | null
        }
        Update: {
          asset_symbol?: string
          fiat_symbol?: string
          id?: string
          price_in_fiat?: number
          updated_at?: string | null
        }
        Relationships: []
      }
      deposit_address_nonces: {
        Row: {
          current_nonce: number
          deposit_address: string
          network_code: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          current_nonce?: number
          deposit_address: string
          network_code: string
          updated_at?: string
        }
        Update: {
          current_nonce?: number
          deposit_address?: string
          network_code?: string
          updated_at?: string
        }
        Relationships: []
      }
      deposit_addresses: {
        Row: {
          address: string
          asset: string | null
          asset_code: string | null
          asset_symbol: string | null
          chain: string | null
          created_at: string | null
          crypto: string
          custody_provider: string | null
          derivation_index: number | null
          derivation_path: string | null
          id: string
          is_active: boolean | null
          network: string
          network_code: string | null
          status: string | null
          updated_at: string | null
          user_id: string
          xpub_fingerprint: string | null
        }
        ComputedFields: never
        Insert: {
          address: string
          asset?: string | null
          asset_code?: string | null
          asset_symbol?: string | null
          chain?: string | null
          created_at?: string | null
          crypto: string
          custody_provider?: string | null
          derivation_index?: number | null
          derivation_path?: string | null
          id?: string
          is_active?: boolean | null
          network: string
          network_code?: string | null
          status?: string | null
          updated_at?: string | null
          user_id: string
          xpub_fingerprint?: string | null
        }
        Update: {
          address?: string
          asset?: string | null
          asset_code?: string | null
          asset_symbol?: string | null
          chain?: string | null
          created_at?: string | null
          crypto?: string
          custody_provider?: string | null
          derivation_index?: number | null
          derivation_path?: string | null
          id?: string
          is_active?: boolean | null
          network?: string
          network_code?: string | null
          status?: string | null
          updated_at?: string | null
          user_id?: string
          xpub_fingerprint?: string | null
        }
        Relationships: []
      }
      deposit_chain_integrity_events: {
        Row: {
          block_number: number
          event_status: string
          event_type: string
          evidence: NonNullable<Json>
          expected_block_hash: string
          first_seen_at: string
          id: string
          last_seen_at: string
          network: string
          observed_block_hash: string
          occurrence_count: number
          onchain_deposit_id: string
          provider: string
          review_notes: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          tx_hash: string
        }
        ComputedFields: never
        Insert: {
          block_number: number
          event_status?: string
          event_type?: string
          evidence?: NonNullable<Json>
          expected_block_hash: string
          first_seen_at?: string
          id?: string
          last_seen_at?: string
          network: string
          observed_block_hash: string
          occurrence_count?: number
          onchain_deposit_id: string
          provider: string
          review_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          tx_hash: string
        }
        Update: {
          block_number?: number
          event_status?: string
          event_type?: string
          evidence?: NonNullable<Json>
          expected_block_hash?: string
          first_seen_at?: string
          id?: string
          last_seen_at?: string
          network?: string
          observed_block_hash?: string
          occurrence_count?: number
          onchain_deposit_id?: string
          provider?: string
          review_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          tx_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "deposit_chain_integrity_events_onchain_deposit_id_fkey"
            columns: ["onchain_deposit_id"]
            isOneToOne: false
            referencedRelation: "onchain_deposits"
            referencedColumns: ["id"]
          },
        ]
      }
      deposits: {
        Row: {
          amount: number
          asset: string | null
          block_hash: string | null
          block_number: number | null
          chain: string
          created_at: string
          from_address: string
          id: string
          output_index: number
          status: string | null
          to_address: string | null
          token_symbol: string
          tx_hash: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          asset?: string | null
          block_hash?: string | null
          block_number?: number | null
          chain?: string
          created_at?: string
          from_address?: string
          id?: string
          output_index?: number
          status?: string | null
          to_address?: string | null
          token_symbol: string
          tx_hash: string
          user_id: string
        }
        Update: {
          amount?: number
          asset?: string | null
          block_hash?: string | null
          block_number?: number | null
          chain?: string
          created_at?: string
          from_address?: string
          id?: string
          output_index?: number
          status?: string | null
          to_address?: string | null
          token_symbol?: string
          tx_hash?: string
          user_id?: string
        }
        Relationships: []
      }
      disputes: {
        Row: {
          created_at: string | null
          explanation: string | null
          id: string
          opened_by: string | null
          opened_by_id: string
          reason: string
          resolution: string | null
          resolution_note: string | null
          resolution_reason: string | null
          resolved_at: string | null
          resolved_by: string | null
          resolved_by_admin_id: string | null
          status: Database["public"]["Enums"]["dispute_status"] | null
          trade_id: string
          updated_at: string | null
          winner_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          explanation?: string | null
          id?: string
          opened_by?: string | null
          opened_by_id: string
          reason: string
          resolution?: string | null
          resolution_note?: string | null
          resolution_reason?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          resolved_by_admin_id?: string | null
          status?: Database["public"]["Enums"]["dispute_status"] | null
          trade_id: string
          updated_at?: string | null
          winner_id?: string | null
        }
        Update: {
          created_at?: string | null
          explanation?: string | null
          id?: string
          opened_by?: string | null
          opened_by_id?: string
          reason?: string
          resolution?: string | null
          resolution_note?: string | null
          resolution_reason?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          resolved_by_admin_id?: string | null
          status?: Database["public"]["Enums"]["dispute_status"] | null
          trade_id?: string
          updated_at?: string | null
          winner_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "disputes_opened_by_id_fkey"
            columns: ["opened_by_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "disputes_resolved_by_admin_id_fkey"
            columns: ["resolved_by_admin_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "disputes_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "dispute_details_view"
            referencedColumns: ["trade_db_id"]
          },
          {
            foreignKeyName: "disputes_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      escrow_ledger: {
        Row: {
          amount: number | null
          created_at: string | null
          crypto: string
          fee_amount: number
          id: string
          seller_id: string | null
          settled_at: string | null
          status: string | null
          total_locked: number | null
          trade_id: string
        }
        ComputedFields: never
        Insert: {
          amount?: number | null
          created_at?: string | null
          crypto: string
          fee_amount: number
          id?: string
          seller_id?: string | null
          settled_at?: string | null
          status?: string | null
          total_locked?: number | null
          trade_id: string
        }
        Update: {
          amount?: number | null
          created_at?: string | null
          crypto?: string
          fee_amount?: number
          id?: string
          seller_id?: string | null
          settled_at?: string | null
          status?: string | null
          total_locked?: number | null
          trade_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "escrow_ledger_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: true
            referencedRelation: "dispute_details_view"
            referencedColumns: ["trade_db_id"]
          },
          {
            foreignKeyName: "escrow_ledger_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: true
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      evm_gas_funding_nonce_incidents: {
        Row: {
          chain_id: number
          created_at: string
          expected_nonce: number
          expected_tx_hash: string
          first_seen_at: string
          gas_funding_operation_id: string
          incident_type: string
          last_seen_at: string
          metadata: NonNullable<Json>
          network: string
          observed_latest_nonce: number
          observed_pending_nonce: number
          occurrence_count: number
          resolution_reference: string | null
          resolution_type: string | null
          resolved_at: string | null
          resolved_by: string | null
          status: string
          sweep_id: string
          updated_at: string
          wallet_address: string
        }
        ComputedFields: never
        Insert: {
          chain_id: number
          created_at?: string
          expected_nonce: number
          expected_tx_hash: string
          first_seen_at?: string
          gas_funding_operation_id: string
          incident_type: string
          last_seen_at?: string
          metadata?: NonNullable<Json>
          network: string
          observed_latest_nonce: number
          observed_pending_nonce: number
          occurrence_count?: number
          resolution_reference?: string | null
          resolution_type?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          sweep_id: string
          updated_at?: string
          wallet_address: string
        }
        Update: {
          chain_id?: number
          created_at?: string
          expected_nonce?: number
          expected_tx_hash?: string
          first_seen_at?: string
          gas_funding_operation_id?: string
          incident_type?: string
          last_seen_at?: string
          metadata?: NonNullable<Json>
          network?: string
          observed_latest_nonce?: number
          observed_pending_nonce?: number
          occurrence_count?: number
          resolution_reference?: string | null
          resolution_type?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          sweep_id?: string
          updated_at?: string
          wallet_address?: string
        }
        Relationships: [
          {
            foreignKeyName: "evm_gas_funding_nonce_incidents_gas_funding_operation_id_fkey"
            columns: ["gas_funding_operation_id"]
            isOneToOne: true
            referencedRelation: "gas_funding_operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "evm_gas_funding_nonce_incidents_sweep_id_fkey"
            columns: ["sweep_id"]
            isOneToOne: false
            referencedRelation: "sweep_operations"
            referencedColumns: ["id"]
          },
        ]
      }
      feedback: {
        Row: {
          comment: string | null
          created_at: string | null
          from_user: string
          from_username: string | null
          id: string
          is_positive: boolean | null
          rating: string
          to_user: string
          trade_id: string
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          comment?: string | null
          created_at?: string | null
          from_user: string
          from_username?: string | null
          id?: string
          is_positive?: boolean | null
          rating: string
          to_user: string
          trade_id: string
          updated_at?: string | null
        }
        Update: {
          comment?: string | null
          created_at?: string | null
          from_user?: string
          from_username?: string | null
          id?: string
          is_positive?: boolean | null
          rating?: string
          to_user?: string
          trade_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "feedback_from_user_fkey"
            columns: ["from_user"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "feedback_to_user_fkey"
            columns: ["to_user"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "feedback_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "dispute_details_view"
            referencedColumns: ["trade_db_id"]
          },
          {
            foreignKeyName: "feedback_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      feedbacks: {
        Row: {
          comment: string | null
          created_at: string | null
          id: string
          is_positive: boolean
          reviewee_id: string | null
          reviewer_id: string | null
          trade_id: string
        }
        ComputedFields: never
        Insert: {
          comment?: string | null
          created_at?: string | null
          id?: string
          is_positive: boolean
          reviewee_id?: string | null
          reviewer_id?: string | null
          trade_id: string
        }
        Update: {
          comment?: string | null
          created_at?: string | null
          id?: string
          is_positive?: boolean
          reviewee_id?: string | null
          reviewer_id?: string | null
          trade_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "feedbacks_reviewee_id_fkey"
            columns: ["reviewee_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "feedbacks_reviewer_id_fkey"
            columns: ["reviewer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      financial_idempotency_keys: {
        Row: {
          action_type: string
          created_at: string
          id: string
          idempotency_key: string
          request_hash: string | null
          response_payload: Json | null
          status: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          action_type: string
          created_at?: string
          id?: string
          idempotency_key: string
          request_hash?: string | null
          response_payload?: Json | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          action_type?: string
          created_at?: string
          id?: string
          idempotency_key?: string
          request_hash?: string | null
          response_payload?: Json | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      financial_ledger: {
        Row: {
          amount: number
          created_at: string | null
          currency: string
          entry_type: string
          fee_amount: number | null
          fee_destination: string | null
          id: string
          trade_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string | null
          currency: string
          entry_type: string
          fee_amount?: number | null
          fee_destination?: string | null
          id?: string
          trade_id?: string | null
          user_id: string
        }
        Update: {
          amount?: number
          created_at?: string | null
          currency?: string
          entry_type?: string
          fee_amount?: number | null
          fee_destination?: string | null
          id?: string
          trade_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "financial_ledger_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "dispute_details_view"
            referencedColumns: ["trade_db_id"]
          },
          {
            foreignKeyName: "financial_ledger_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      gas_funding_operations: {
        Row: {
          actual_funding_tx_effective_gas_price: number | null
          actual_funding_tx_fee: number | null
          actual_funding_tx_gas_used: number | null
          amount_allocated: number
          child_sweep_fee: number | null
          created_at: string
          deposit_address: string
          error_message: string | null
          funding_intent_hash: string | null
          funding_receipt_block_hash: string | null
          funding_receipt_block_number: number | null
          funding_receipt_confirmations: number | null
          funding_receipt_status: number | null
          funding_tx_fee: number | null
          funding_wallet_address: string | null
          id: string
          network: string
          nonce: number | null
          signed_tx_hex: string | null
          signed_tx_sha256: string | null
          status: string
          sweep_id: string
          tx_hash: string | null
          updated_at: string
          worker_id: string | null
        }
        ComputedFields: never
        Insert: {
          actual_funding_tx_effective_gas_price?: number | null
          actual_funding_tx_fee?: number | null
          actual_funding_tx_gas_used?: number | null
          amount_allocated: number
          child_sweep_fee?: number | null
          created_at?: string
          deposit_address: string
          error_message?: string | null
          funding_intent_hash?: string | null
          funding_receipt_block_hash?: string | null
          funding_receipt_block_number?: number | null
          funding_receipt_confirmations?: number | null
          funding_receipt_status?: number | null
          funding_tx_fee?: number | null
          funding_wallet_address?: string | null
          id?: string
          network: string
          nonce?: number | null
          signed_tx_hex?: string | null
          signed_tx_sha256?: string | null
          status?: string
          sweep_id: string
          tx_hash?: string | null
          updated_at?: string
          worker_id?: string | null
        }
        Update: {
          actual_funding_tx_effective_gas_price?: number | null
          actual_funding_tx_fee?: number | null
          actual_funding_tx_gas_used?: number | null
          amount_allocated?: number
          child_sweep_fee?: number | null
          created_at?: string
          deposit_address?: string
          error_message?: string | null
          funding_intent_hash?: string | null
          funding_receipt_block_hash?: string | null
          funding_receipt_block_number?: number | null
          funding_receipt_confirmations?: number | null
          funding_receipt_status?: number | null
          funding_tx_fee?: number | null
          funding_wallet_address?: string | null
          id?: string
          network?: string
          nonce?: number | null
          signed_tx_hex?: string | null
          signed_tx_sha256?: string | null
          status?: string
          sweep_id?: string
          tx_hash?: string | null
          updated_at?: string
          worker_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "gas_funding_operations_sweep_id_fkey"
            columns: ["sweep_id"]
            isOneToOne: true
            referencedRelation: "sweep_operations"
            referencedColumns: ["id"]
          },
        ]
      }
      hot_wallet_config: {
        Row: {
          asset_symbol: string
          id: string
          is_active: boolean
          min_refill_threshold: number
          network: string
          target_operational_balance: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          asset_symbol: string
          id?: string
          is_active?: boolean
          min_refill_threshold?: number
          network: string
          target_operational_balance?: number
          updated_at?: string
        }
        Update: {
          asset_symbol?: string
          id?: string
          is_active?: boolean
          min_refill_threshold?: number
          network?: string
          target_operational_balance?: number
          updated_at?: string
        }
        Relationships: []
      }
      hot_wallet_nonces: {
        Row: {
          chain_id: number
          current_nonce: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          chain_id: number
          current_nonce?: number
          updated_at?: string
        }
        Update: {
          chain_id?: number
          current_nonce?: number
          updated_at?: string
        }
        Relationships: []
      }
      hot_wallet_withdrawals: {
        Row: {
          amount: number
          asset_symbol: string
          created_at: string
          destination_address: string
          gas_fee: number
          id: string
          status: string
          tx_hash: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          asset_symbol: string
          created_at?: string
          destination_address: string
          gas_fee?: number
          id?: string
          status?: string
          tx_hash: string
          user_id: string
        }
        Update: {
          amount?: number
          asset_symbol?: string
          created_at?: string
          destination_address?: string
          gas_fee?: number
          id?: string
          status?: string
          tx_hash?: string
          user_id?: string
        }
        Relationships: []
      }
      internal_transfers: {
        Row: {
          asset_symbol: string
          created_at: string | null
          fee_amount: number
          gross_amount: number
          id: string
          net_amount: number
          recipient_id: string
          sender_id: string
        }
        ComputedFields: never
        Insert: {
          asset_symbol: string
          created_at?: string | null
          fee_amount: number
          gross_amount: number
          id?: string
          net_amount: number
          recipient_id: string
          sender_id: string
        }
        Update: {
          asset_symbol?: string
          created_at?: string | null
          fee_amount?: number
          gross_amount?: number
          id?: string
          net_amount?: number
          recipient_id?: string
          sender_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "internal_transfers_recipient_id_fkey"
            columns: ["recipient_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "internal_transfers_sender_id_fkey"
            columns: ["sender_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      kyc_identity_fingerprints: {
        Row: {
          created_at: string
          id_document_number_hash: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id_document_number_hash: string
          user_id: string
        }
        Update: {
          created_at?: string
          id_document_number_hash?: string
          user_id?: string
        }
        Relationships: []
      }
      kyc_verifications: {
        Row: {
          created_at: string | null
          decision: NonNullable<Json>
          decision_reason: string | null
          id: string
          last_webhook_created_at: number | null
          last_webhook_event_id: string | null
          nodes_to_resubmit: Json | null
          session_id: string | null
          status: Database["public"]["Enums"]["kyc_status_enum"]
          updated_at: string | null
          user_id: string
          vendor_data: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          decision?: NonNullable<Json>
          decision_reason?: string | null
          id?: string
          last_webhook_created_at?: number | null
          last_webhook_event_id?: string | null
          nodes_to_resubmit?: Json | null
          session_id?: string | null
          status: Database["public"]["Enums"]["kyc_status_enum"]
          updated_at?: string | null
          user_id: string
          vendor_data?: NonNullable<Json>
        }
        Update: {
          created_at?: string | null
          decision?: NonNullable<Json>
          decision_reason?: string | null
          id?: string
          last_webhook_created_at?: number | null
          last_webhook_event_id?: string | null
          nodes_to_resubmit?: Json | null
          session_id?: string | null
          status?: Database["public"]["Enums"]["kyc_status_enum"]
          updated_at?: string | null
          user_id?: string
          vendor_data?: NonNullable<Json>
        }
        Relationships: []
      }
      kyc_session_initiation_reservations: {
        Row: {
          actor_id: string
          completed_at: string | null
          created_at: string
          failure_code: string | null
          id: string
          lease_expires_at: string | null
          lease_token: string | null
          provider_session_id: string | null
          status: string
          updated_at: string
          user_id: string
        }
        Insert: {
          actor_id: string
          completed_at?: string | null
          created_at?: string
          failure_code?: string | null
          id?: string
          lease_expires_at?: string | null
          lease_token?: string | null
          provider_session_id?: string | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          actor_id?: string
          completed_at?: string | null
          created_at?: string
          failure_code?: string | null
          id?: string
          lease_expires_at?: string | null
          lease_token?: string | null
          provider_session_id?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      kyc_webhook_events: {
        Row: {
          event_key: string
          first_seen_at: string
          id: number
          lease_expires_at: string | null
          lease_token: string | null
          payload_digest: string
          processed_at: string | null
          session_id: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          event_key: string
          first_seen_at?: string
          id?: never
          lease_expires_at?: string | null
          lease_token?: string | null
          payload_digest: string
          processed_at?: string | null
          session_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          event_key?: string
          first_seen_at?: string
          id?: never
          lease_expires_at?: string | null
          lease_token?: string | null
          payload_digest?: string
          processed_at?: string | null
          session_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      ledger_entries: {
        Row: {
          amount: number
          asset: string | null
          balance_after: number | null
          chain: string | null
          created_at: string | null
          crypto: string | null
          id: string
          idempotency_key: string | null
          metadata: Json | null
          reference_id: string | null
          status: string | null
          type: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          asset?: string | null
          balance_after?: number | null
          chain?: string | null
          created_at?: string | null
          crypto?: string | null
          id?: string
          idempotency_key?: string | null
          metadata?: Json | null
          reference_id?: string | null
          status?: string | null
          type: string
          user_id: string
        }
        Update: {
          amount?: number
          asset?: string | null
          balance_after?: number | null
          chain?: string | null
          created_at?: string | null
          crypto?: string | null
          id?: string
          idempotency_key?: string | null
          metadata?: Json | null
          reference_id?: string | null
          status?: string | null
          type?: string
          user_id?: string
        }
        Relationships: []
      }
      legacy_balances_archive: {
        Row: {
          asset: string | null
          asset_code: string | null
          available_balance: number
          id: string
          locked_balance: number
          total_balance: number | null
          updated_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          asset?: string | null
          asset_code?: string | null
          available_balance?: number
          id?: string
          locked_balance?: number
          total_balance?: number | null
          updated_at?: string | null
          user_id: string
        }
        Update: {
          asset?: string | null
          asset_code?: string | null
          available_balance?: number
          id?: string
          locked_balance?: number
          total_balance?: number | null
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      legacy_wallet_assets_archive: {
        Row: {
          asset_symbol: string
          available: number
          created_at: string
          id: string
          locked: number
          updated_at: string
          user_id: string
          wallet_id: string | null
        }
        ComputedFields: never
        Insert: {
          asset_symbol: string
          available?: number
          created_at?: string
          id?: string
          locked?: number
          updated_at?: string
          user_id: string
          wallet_id?: string | null
        }
        Update: {
          asset_symbol?: string
          available?: number
          created_at?: string
          id?: string
          locked?: number
          updated_at?: string
          user_id?: string
          wallet_id?: string | null
        }
        Relationships: []
      }
      merchant_applications: {
        Row: {
          created_at: string | null
          id: string
          locked_usdt: number
          status: string
          tier: string
          updated_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          id?: string
          locked_usdt: number
          status?: string
          tier: string
          updated_at?: string | null
          user_id: string
        }
        Update: {
          created_at?: string | null
          id?: string
          locked_usdt?: number
          status?: string
          tier?: string
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      network_gas_fees: {
        Row: {
          base_fee_gwei: number | null
          crypto: string
          estimated_fee_native: number
          estimated_fee_usd: number
          id: string
          network: string
          priority_fee_gwei: number | null
          sat_per_vbyte: number | null
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          base_fee_gwei?: number | null
          crypto: string
          estimated_fee_native?: number
          estimated_fee_usd?: number
          id: string
          network: string
          priority_fee_gwei?: number | null
          sat_per_vbyte?: number | null
          updated_at?: string | null
        }
        Update: {
          base_fee_gwei?: number | null
          crypto?: string
          estimated_fee_native?: number
          estimated_fee_usd?: number
          id?: string
          network?: string
          priority_fee_gwei?: number | null
          sat_per_vbyte?: number | null
          updated_at?: string | null
        }
        Relationships: []
      }
      kyc_regulatory_declarations: {
        Row: {
          created_at: string
          declared_at: string
          declaration_version: string
          id: string
          non_us_resident: boolean
          not_politically_exposed_person: boolean
          user_id: string
        }
        Insert: {
          created_at?: string
          declared_at?: string
          declaration_version: string
          id?: string
          non_us_resident: boolean
          not_politically_exposed_person: boolean
          user_id: string
        }
        Update: {
          created_at?: string
          declared_at?: string
          declaration_version?: string
          id?: string
          non_us_resident?: boolean
          not_politically_exposed_person?: boolean
          user_id?: string
        }
        Relationships: []
      }
      notifications: {
        Row: {
          created_at: string | null
          dedupe_key: string | null
          id: string
          is_read: boolean | null
          message: string
          metadata: Json | null
          read: boolean | null
          title: string
          type: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          dedupe_key?: string | null
          id?: string
          is_read?: boolean | null
          message: string
          metadata?: Json | null
          read?: boolean | null
          title: string
          type?: string | null
          user_id: string
        }
        Update: {
          created_at?: string | null
          dedupe_key?: string | null
          id?: string
          is_read?: boolean | null
          message?: string
          metadata?: Json | null
          read?: boolean | null
          title?: string
          type?: string | null
          user_id?: string
        }
        Relationships: []
      }
      oauth_registration_permits: {
        Row: {
          created_at: string
          email_hash: string
          expires_at: string
          id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          email_hash: string
          expires_at: string
          id?: string
        }
        Update: {
          created_at?: string
          email_hash?: string
          expires_at?: string
          id?: string
        }
        Relationships: []
      }
      onchain_deposits: {
        Row: {
          address: string
          amount: number
          asset: string | null
          asset_code: string | null
          asset_symbol: string
          block_hash: string | null
          block_number: number | null
          coin: string | null
          confirmation_lease_expires_at: string | null
          confirmation_worker_id: string | null
          confirmations: number | null
          created_at: string | null
          id: string
          integrity_check_last_at: string | null
          integrity_check_lease_expires_at: string | null
          integrity_check_next_at: string | null
          integrity_check_owner: string | null
          is_swept: boolean | null
          network: string
          network_code: string | null
          output_index: number
          required_confirmations: number | null
          status: string
          swept_tx_hash: string | null
          to_address: string | null
          tx_hash: string
          txid: string | null
          updated_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          address: string
          amount: number
          asset?: string | null
          asset_code?: string | null
          asset_symbol?: string
          block_hash?: string | null
          block_number?: number | null
          coin?: string | null
          confirmation_lease_expires_at?: string | null
          confirmation_worker_id?: string | null
          confirmations?: number | null
          created_at?: string | null
          id?: string
          integrity_check_last_at?: string | null
          integrity_check_lease_expires_at?: string | null
          integrity_check_next_at?: string | null
          integrity_check_owner?: string | null
          is_swept?: boolean | null
          network: string
          network_code?: string | null
          output_index?: number
          required_confirmations?: number | null
          status?: string
          swept_tx_hash?: string | null
          to_address?: string | null
          tx_hash: string
          txid?: string | null
          updated_at?: string | null
          user_id: string
        }
        Update: {
          address?: string
          amount?: number
          asset?: string | null
          asset_code?: string | null
          asset_symbol?: string
          block_hash?: string | null
          block_number?: number | null
          coin?: string | null
          confirmation_lease_expires_at?: string | null
          confirmation_worker_id?: string | null
          confirmations?: number | null
          created_at?: string | null
          id?: string
          integrity_check_last_at?: string | null
          integrity_check_lease_expires_at?: string | null
          integrity_check_next_at?: string | null
          integrity_check_owner?: string | null
          is_swept?: boolean | null
          network?: string
          network_code?: string | null
          output_index?: number
          required_confirmations?: number | null
          status?: string
          swept_tx_hash?: string | null
          to_address?: string | null
          tx_hash?: string
          txid?: string | null
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      onchain_tron_withdrawal_receipt_proofs: {
        Row: {
          actual_gas_amount: number
          block_hash: string
          block_number: number
          confirmations: number
          created_at: string
          gas_asset: string
          invalidated_at: string | null
          invalidated_reason: string | null
          is_current_canonical: boolean
          network: string
          payout_amount_units: number | null
          payout_call_data: string | null
          payout_event_index: number | null
          payout_from_hex: string | null
          payout_to_address: string | null
          payout_to_hex: string | null
          payout_token_contract_hex: string | null
          raw_data_hex: string
          receipt_result: string
          tx_hash: string
          updated_at: string
          verified_at: string
          withdrawal_id: string
        }
        ComputedFields: never
        Insert: {
          actual_gas_amount: number
          block_hash: string
          block_number: number
          confirmations: number
          created_at?: string
          gas_asset: string
          invalidated_at?: string | null
          invalidated_reason?: string | null
          is_current_canonical?: boolean
          network: string
          payout_amount_units?: number | null
          payout_call_data?: string | null
          payout_event_index?: number | null
          payout_from_hex?: string | null
          payout_to_address?: string | null
          payout_to_hex?: string | null
          payout_token_contract_hex?: string | null
          raw_data_hex: string
          receipt_result: string
          tx_hash: string
          updated_at?: string
          verified_at?: string
          withdrawal_id: string
        }
        Update: {
          actual_gas_amount?: number
          block_hash?: string
          block_number?: number
          confirmations?: number
          created_at?: string
          gas_asset?: string
          invalidated_at?: string | null
          invalidated_reason?: string | null
          is_current_canonical?: boolean
          network?: string
          payout_amount_units?: number | null
          payout_call_data?: string | null
          payout_event_index?: number | null
          payout_from_hex?: string | null
          payout_to_address?: string | null
          payout_to_hex?: string | null
          payout_token_contract_hex?: string | null
          raw_data_hex?: string
          receipt_result?: string
          tx_hash?: string
          updated_at?: string
          verified_at?: string
          withdrawal_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "onchain_tron_withdrawal_receipt_proofs_withdrawal_id_fkey"
            columns: ["withdrawal_id"]
            isOneToOne: true
            referencedRelation: "onchain_withdrawals"
            referencedColumns: ["id"]
          },
        ]
      }
      onchain_utxo_withdrawal_receipt_proofs: {
        Row: {
          actual_fee_amount: number
          amount_units: number
          block_hash: string
          block_header_hex: string
          block_height: number
          confirmations: number
          created_at: string
          destination_address: string
          fee_units: number
          invalidated_at: string | null
          invalidated_reason: string | null
          is_current_canonical: boolean
          merkle_branch: NonNullable<Json>
          merkle_position: number
          merkle_root: string
          network: string
          output_index: number
          tx_hash: string
          updated_at: string
          verified_at: string
          withdrawal_id: string
        }
        ComputedFields: never
        Insert: {
          actual_fee_amount: number
          amount_units: number
          block_hash: string
          block_header_hex: string
          block_height: number
          confirmations: number
          created_at?: string
          destination_address: string
          fee_units: number
          invalidated_at?: string | null
          invalidated_reason?: string | null
          is_current_canonical?: boolean
          merkle_branch: NonNullable<Json>
          merkle_position: number
          merkle_root: string
          network: string
          output_index: number
          tx_hash: string
          updated_at?: string
          verified_at?: string
          withdrawal_id: string
        }
        Update: {
          actual_fee_amount?: number
          amount_units?: number
          block_hash?: string
          block_header_hex?: string
          block_height?: number
          confirmations?: number
          created_at?: string
          destination_address?: string
          fee_units?: number
          invalidated_at?: string | null
          invalidated_reason?: string | null
          is_current_canonical?: boolean
          merkle_branch?: NonNullable<Json>
          merkle_position?: number
          merkle_root?: string
          network?: string
          output_index?: number
          tx_hash?: string
          updated_at?: string
          verified_at?: string
          withdrawal_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "onchain_utxo_withdrawal_receipt_proofs_withdrawal_id_fkey"
            columns: ["withdrawal_id"]
            isOneToOne: true
            referencedRelation: "onchain_withdrawals"
            referencedColumns: ["id"]
          },
        ]
      }
      onchain_withdrawal_broadcasts: {
        Row: {
          created_at: string
          network: string
          nonce: number | null
          payout_intent_hash: string
          signed_tx: string
          signed_tx_sha256: string
          signed_utxo_intent: Json | null
          signed_utxo_intent_sha256: string | null
          status: string
          tx_hash: string
          updated_at: string
          withdrawal_id: string
          worker_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          network: string
          nonce?: number | null
          payout_intent_hash: string
          signed_tx: string
          signed_tx_sha256: string
          signed_utxo_intent?: Json | null
          signed_utxo_intent_sha256?: string | null
          status?: string
          tx_hash: string
          updated_at?: string
          withdrawal_id: string
          worker_id?: string | null
        }
        Update: {
          created_at?: string
          network?: string
          nonce?: number | null
          payout_intent_hash?: string
          signed_tx?: string
          signed_tx_sha256?: string
          signed_utxo_intent?: Json | null
          signed_utxo_intent_sha256?: string | null
          status?: string
          tx_hash?: string
          updated_at?: string
          withdrawal_id?: string
          worker_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "onchain_withdrawal_broadcasts_withdrawal_id_fkey"
            columns: ["withdrawal_id"]
            isOneToOne: true
            referencedRelation: "onchain_withdrawals"
            referencedColumns: ["id"]
          },
        ]
      }
      onchain_withdrawal_nonce_incidents: {
        Row: {
          chain_id: number
          created_at: string
          expected_nonce: number
          expected_tx_hash: string
          first_seen_at: string
          incident_type: string
          last_seen_at: string
          metadata: NonNullable<Json>
          network: string
          observed_latest_nonce: number
          observed_pending_nonce: number
          occurrence_count: number
          resolution_reference: string | null
          resolution_type: string | null
          resolved_at: string | null
          resolved_by: string | null
          status: string
          updated_at: string
          wallet_address: string
          withdrawal_id: string
        }
        ComputedFields: never
        Insert: {
          chain_id: number
          created_at?: string
          expected_nonce: number
          expected_tx_hash: string
          first_seen_at?: string
          incident_type: string
          last_seen_at?: string
          metadata?: NonNullable<Json>
          network: string
          observed_latest_nonce: number
          observed_pending_nonce: number
          occurrence_count?: number
          resolution_reference?: string | null
          resolution_type?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          updated_at?: string
          wallet_address: string
          withdrawal_id: string
        }
        Update: {
          chain_id?: number
          created_at?: string
          expected_nonce?: number
          expected_tx_hash?: string
          first_seen_at?: string
          incident_type?: string
          last_seen_at?: string
          metadata?: NonNullable<Json>
          network?: string
          observed_latest_nonce?: number
          observed_pending_nonce?: number
          occurrence_count?: number
          resolution_reference?: string | null
          resolution_type?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          updated_at?: string
          wallet_address?: string
          withdrawal_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "onchain_withdrawal_nonce_incidents_withdrawal_id_fkey"
            columns: ["withdrawal_id"]
            isOneToOne: true
            referencedRelation: "onchain_withdrawals"
            referencedColumns: ["id"]
          },
        ]
      }
      onchain_withdrawal_nonce_reservations: {
        Row: {
          created_at: string
          network: string
          nonce: number
          status: string
          updated_at: string
          wallet_address: string
          withdrawal_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          network: string
          nonce: number
          status?: string
          updated_at?: string
          wallet_address: string
          withdrawal_id: string
        }
        Update: {
          created_at?: string
          network?: string
          nonce?: number
          status?: string
          updated_at?: string
          wallet_address?: string
          withdrawal_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "onchain_withdrawal_nonce_reservations_withdrawal_id_fkey"
            columns: ["withdrawal_id"]
            isOneToOne: true
            referencedRelation: "onchain_withdrawals"
            referencedColumns: ["id"]
          },
        ]
      }
      onchain_withdrawal_receipt_proofs: {
        Row: {
          actual_gas_amount: number
          block_hash: string
          block_number: number
          chain_id: number
          confirmations: number
          created_at: string
          effective_gas_price: number
          gas_used: number
          invalidated_at: string | null
          invalidated_reason: string | null
          is_current_canonical: boolean
          network: string
          payout_amount_units: number | null
          payout_event_index: number | null
          payout_from_address: string | null
          payout_kind: string | null
          payout_to_address: string | null
          payout_token_contract_address: string | null
          receipt_status: number
          signer_address: string
          transaction_nonce: number
          tx_hash: string
          updated_at: string
          verified_at: string
          withdrawal_id: string
        }
        ComputedFields: never
        Insert: {
          actual_gas_amount: number
          block_hash: string
          block_number: number
          chain_id: number
          confirmations: number
          created_at?: string
          effective_gas_price: number
          gas_used: number
          invalidated_at?: string | null
          invalidated_reason?: string | null
          is_current_canonical?: boolean
          network: string
          payout_amount_units?: number | null
          payout_event_index?: number | null
          payout_from_address?: string | null
          payout_kind?: string | null
          payout_to_address?: string | null
          payout_token_contract_address?: string | null
          receipt_status: number
          signer_address: string
          transaction_nonce: number
          tx_hash: string
          updated_at?: string
          verified_at?: string
          withdrawal_id: string
        }
        Update: {
          actual_gas_amount?: number
          block_hash?: string
          block_number?: number
          chain_id?: number
          confirmations?: number
          created_at?: string
          effective_gas_price?: number
          gas_used?: number
          invalidated_at?: string | null
          invalidated_reason?: string | null
          is_current_canonical?: boolean
          network?: string
          payout_amount_units?: number | null
          payout_event_index?: number | null
          payout_from_address?: string | null
          payout_kind?: string | null
          payout_to_address?: string | null
          payout_token_contract_address?: string | null
          receipt_status?: number
          signer_address?: string
          transaction_nonce?: number
          tx_hash?: string
          updated_at?: string
          verified_at?: string
          withdrawal_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "onchain_withdrawal_receipt_proofs_withdrawal_id_fkey"
            columns: ["withdrawal_id"]
            isOneToOne: true
            referencedRelation: "onchain_withdrawals"
            referencedColumns: ["id"]
          },
        ]
      }
      onchain_withdrawals: {
        Row: {
          amount: number
          approved_at: string | null
          approved_by: string | null
          asset_symbol: string
          confirmation_lease_expires_at: string | null
          confirmation_worker_id: string | null
          created_at: string | null
          error_message: string | null
          fee: number
          id: string
          idempotency_key: string
          lease_expires_at: string | null
          metadata: NonNullable<Json>
          network: string
          next_confirmation_check_at: string
          nonce: number | null
          rejection_reason: string | null
          status: string
          to_address: string
          tx_hash: string | null
          updated_at: string | null
          user_id: string
          wallet_id: string | null
          worker_id: string | null
        }
        ComputedFields: never
        Insert: {
          amount: number
          approved_at?: string | null
          approved_by?: string | null
          asset_symbol?: string
          confirmation_lease_expires_at?: string | null
          confirmation_worker_id?: string | null
          created_at?: string | null
          error_message?: string | null
          fee?: number
          id?: string
          idempotency_key: string
          lease_expires_at?: string | null
          metadata?: NonNullable<Json>
          network: string
          next_confirmation_check_at?: string
          nonce?: number | null
          rejection_reason?: string | null
          status?: string
          to_address: string
          tx_hash?: string | null
          updated_at?: string | null
          user_id: string
          wallet_id?: string | null
          worker_id?: string | null
        }
        Update: {
          amount?: number
          approved_at?: string | null
          approved_by?: string | null
          asset_symbol?: string
          confirmation_lease_expires_at?: string | null
          confirmation_worker_id?: string | null
          created_at?: string | null
          error_message?: string | null
          fee?: number
          id?: string
          idempotency_key?: string
          lease_expires_at?: string | null
          metadata?: NonNullable<Json>
          network?: string
          next_confirmation_check_at?: string
          nonce?: number | null
          rejection_reason?: string | null
          status?: string
          to_address?: string
          tx_hash?: string | null
          updated_at?: string | null
          user_id?: string
          wallet_id?: string | null
          worker_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "onchain_withdrawals_wallet_id_fkey"
            columns: ["wallet_id"]
            isOneToOne: false
            referencedRelation: "wallets"
            referencedColumns: ["id"]
          },
        ]
      }
      p2p_ad_errors: {
        Row: {
          created_at: string | null
          error_context: string | null
          error_message: string | null
          id: string
          payload: Json | null
          raw_user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          error_context?: string | null
          error_message?: string | null
          id?: string
          payload?: Json | null
          raw_user_id?: string | null
        }
        Update: {
          created_at?: string | null
          error_context?: string | null
          error_message?: string | null
          id?: string
          payload?: Json | null
          raw_user_id?: string | null
        }
        Relationships: []
      }
      p2p_ads: {
        Row: {
          active: boolean | null
          ad_type: string
          asset_symbol: string | null
          coin: string | null
          created_at: string | null
          crypto_currency: string | null
          fiat_currency: string | null
          fiat_symbol: string | null
          id: string
          is_active: boolean | null
          is_deleted: boolean | null
          margin: number | null
          max_limit: number
          min_completed_trades_req: number | null
          min_limit: number
          min_trade_limit_usd: number | null
          offline_open_attempts: number
          offline_open_last_at: string | null
          payment_method: string
          payment_methods: Json | null
          price: number
          pricing_type: string | null
          public_ad_id: string
          status: string | null
          terms: string | null
          type: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean | null
          ad_type: string
          asset_symbol?: string | null
          coin?: string | null
          created_at?: string | null
          crypto_currency?: string | null
          fiat_currency?: string | null
          fiat_symbol?: string | null
          id?: string
          is_active?: boolean | null
          is_deleted?: boolean | null
          margin?: number | null
          max_limit: number
          min_completed_trades_req?: number | null
          min_limit: number
          min_trade_limit_usd?: number | null
          offline_open_attempts?: number
          offline_open_last_at?: string | null
          payment_method: string
          payment_methods?: Json | null
          price: number
          pricing_type?: string | null
          public_ad_id: string
          status?: string | null
          terms?: string | null
          type?: string | null
          user_id: string
        }
        Update: {
          active?: boolean | null
          ad_type?: string
          asset_symbol?: string | null
          coin?: string | null
          created_at?: string | null
          crypto_currency?: string | null
          fiat_currency?: string | null
          fiat_symbol?: string | null
          id?: string
          is_active?: boolean | null
          is_deleted?: boolean | null
          margin?: number | null
          max_limit?: number
          min_completed_trades_req?: number | null
          min_limit?: number
          min_trade_limit_usd?: number | null
          offline_open_attempts?: number
          offline_open_last_at?: string | null
          payment_method?: string
          payment_methods?: Json | null
          price?: number
          pricing_type?: string | null
          public_ad_id?: string
          status?: string | null
          terms?: string | null
          type?: string | null
          user_id?: string
        }
        Relationships: []
      }
      p2p_chat_messages: {
        Row: {
          created_at: string | null
          id: string
          message: string
          order_id: string
          sender_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          id?: string
          message: string
          order_id: string
          sender_id: string
        }
        Update: {
          created_at?: string | null
          id?: string
          message?: string
          order_id?: string
          sender_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "p2p_chat_messages_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "p2p_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      p2p_orders: {
        Row: {
          asset_symbol: string
          available_amount: number
          created_at: string
          fiat_currency: string
          id: string
          max_limit: number
          min_limit: number
          order_type: string
          payment_methods: NonNullable<Json>
          price_per_unit: number
          status: string
          total_amount: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          asset_symbol: string
          available_amount: number
          created_at?: string
          fiat_currency?: string
          id?: string
          max_limit: number
          min_limit: number
          order_type: string
          payment_methods?: NonNullable<Json>
          price_per_unit: number
          status?: string
          total_amount: number
          updated_at?: string
          user_id: string
        }
        Update: {
          asset_symbol?: string
          available_amount?: number
          created_at?: string
          fiat_currency?: string
          id?: string
          max_limit?: number
          min_limit?: number
          order_type?: string
          payment_methods?: NonNullable<Json>
          price_per_unit?: number
          status?: string
          total_amount?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      p2p_trades: {
        Row: {
          amount: number
          asset_symbol: string
          buyer_display_name_snapshot: string | null
          buyer_id: string
          created_at: string
          escrow_tx_hash: string | null
          expires_at: string | null
          fiat_amount: number
          id: string
          order_id: string
          payment_details: Json | null
          payment_window_minutes: number
          release_tx_hash: string | null
          seller_display_name_snapshot: string | null
          seller_id: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          asset_symbol: string
          buyer_display_name_snapshot?: string | null
          buyer_id: string
          created_at?: string
          escrow_tx_hash?: string | null
          expires_at?: string | null
          fiat_amount: number
          id?: string
          order_id: string
          payment_details?: Json | null
          payment_window_minutes?: number
          release_tx_hash?: string | null
          seller_display_name_snapshot?: string | null
          seller_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          amount?: number
          asset_symbol?: string
          buyer_display_name_snapshot?: string | null
          buyer_id?: string
          created_at?: string
          escrow_tx_hash?: string | null
          expires_at?: string | null
          fiat_amount?: number
          id?: string
          order_id?: string
          payment_details?: Json | null
          payment_window_minutes?: number
          release_tx_hash?: string | null
          seller_display_name_snapshot?: string | null
          seller_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "p2p_trades_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "p2p_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_methods: {
        Row: {
          category: string
          created_at: string | null
          id: string
          is_active: boolean | null
          name: string
          popular_currencies: string[] | null
          slug: string
        }
        ComputedFields: never
        Insert: {
          category: string
          created_at?: string | null
          id?: string
          is_active?: boolean | null
          name: string
          popular_currencies?: string[] | null
          slug: string
        }
        Update: {
          category?: string
          created_at?: string | null
          id?: string
          is_active?: boolean | null
          name?: string
          popular_currencies?: string[] | null
          slug?: string
        }
        Relationships: []
      }
      platform_ledger_entries: {
        Row: {
          amount: number
          asset_code: string
          created_at: string
          direction: string
          entry_type: string
          id: string
          idempotency_key: string
          metadata: NonNullable<Json>
          network_code: string | null
          ref_id: string
          ref_table: string
          related_user_id: string | null
          tx_hash: string | null
          usd_equivalent: number | null
        }
        ComputedFields: never
        Insert: {
          amount: number
          asset_code: string
          created_at?: string
          direction: string
          entry_type: string
          id?: string
          idempotency_key: string
          metadata?: NonNullable<Json>
          network_code?: string | null
          ref_id: string
          ref_table: string
          related_user_id?: string | null
          tx_hash?: string | null
          usd_equivalent?: number | null
        }
        Update: {
          amount?: number
          asset_code?: string
          created_at?: string
          direction?: string
          entry_type?: string
          id?: string
          idempotency_key?: string
          metadata?: NonNullable<Json>
          network_code?: string | null
          ref_id?: string
          ref_table?: string
          related_user_id?: string | null
          tx_hash?: string | null
          usd_equivalent?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "platform_ledger_entries_asset_code_fkey"
            columns: ["asset_code"]
            isOneToOne: false
            referencedRelation: "assets"
            referencedColumns: ["code"]
          },
        ]
      }
      platform_settings: {
        Row: {
          daily_withdrawal_limit_usd: number
          global_kill_switch_active: boolean
          id: number
          max_single_withdrawal_usd: number
          password_change_withdrawal_hold_hours: number
          updated_at: string
          utxo_withdrawals_enabled: boolean
          withdrawal_approval_threshold_usd: number
          withdrawal_fee_multiplier: number
          withdrawals_enabled: boolean
        }
        ComputedFields: never
        Insert: {
          daily_withdrawal_limit_usd?: number
          global_kill_switch_active?: boolean
          id?: number
          max_single_withdrawal_usd?: number
          password_change_withdrawal_hold_hours?: number
          updated_at?: string
          utxo_withdrawals_enabled?: boolean
          withdrawal_approval_threshold_usd?: number
          withdrawal_fee_multiplier?: number
          withdrawals_enabled?: boolean
        }
        Update: {
          daily_withdrawal_limit_usd?: number
          global_kill_switch_active?: boolean
          id?: number
          max_single_withdrawal_usd?: number
          password_change_withdrawal_hold_hours?: number
          updated_at?: string
          utxo_withdrawals_enabled?: boolean
          withdrawal_approval_threshold_usd?: number
          withdrawal_fee_multiplier?: number
          withdrawals_enabled?: boolean
        }
        Relationships: []
      }
      profiles: {
        Row: {
          account_status: string | null
          address: string | null
          address_city: string | null
          address_postal_code: string | null
          address_street: string | null
          admin_2fa_enabled: boolean | null
          admin_2fa_recovery_hash: string | null
          admin_2fa_recovery_updated_at: string | null
          admin_2fa_secret: string | null
          admin_theme_preference: string | null
          auth_provider: string | null
          avatar_url: string | null
          avg_pay_time: number | null
          avg_payment_minutes: number | null
          avg_payment_time_mins: number | null
          avg_release_minutes: number | null
          avg_release_time: number | null
          avg_release_time_mins: number | null
          ban_policy:
            | Database["public"]["Enums"]["ban_withdrawal_policy_enum"]
            | null
          ban_reason: string | null
          banned_at: string | null
          blocked_users: string[] | null
          btc_deposit_address: string | null
          completed_trades: number | null
          country: string | null
          country_code: string | null
          created_at: string | null
          date_of_birth: string | null
          didit_session_id: string | null
          display_name: string | null
          dob: string | null
          email: string | null
          email_verified: boolean | null
          emergency_freeze_reason: string | null
          emergency_frozen_at: string | null
          emergency_frozen_by: string | null
          evm_deposit_address: string | null
          feedback_score: number | null
          full_name: string | null
          id: string
          id_document_number: string | null
          id_verified: boolean | null
          is_2fa_enabled: boolean | null
          is_address_locked: boolean | null
          is_admin: boolean | null
          is_admin_account: boolean | null
          is_banned: boolean | null
          is_country_locked: boolean | null
          is_emergency_frozen: boolean
          is_kyc_locked: boolean | null
          is_mfa_enabled: boolean | null
          is_minor_restricted: boolean | null
          is_on_hold: boolean | null
          is_online: boolean
          is_restricted: boolean | null
          is_suspended: boolean | null
          is_verified: boolean | null
          is_withdrawal_locked: boolean | null
          kyc_approved_at: string | null
          kyc_attempts: number | null
          kyc_documents_b2_key: string | null
          kyc_last_attempt_at: string | null
          kyc_retry_after: string | null
          kyc_retry_count: number | null
          kyc_status: string | null
          kyc_submitted_at: string | null
          kyc_vendor_session_id: string | null
          last_seen: string | null
          last_seen_at: string | null
          ltc_deposit_address: string | null
          merchant_applied_tier: string | null
          merchant_deposit_usdt: number | null
          merchant_status: string | null
          merchant_tier: string | null
          name: string | null
          name_privacy: string | null
          name_visibility: string | null
          negative_feedback: number | null
          onboarding_completed: boolean | null
          password_changed_at: string | null
          photo_url: string | null
          positive_feedback: number | null
          preferred_currency: string | null
          preferred_fiat: string | null
          privacy_policy_accepted_at: string | null
          privacy_policy_accepted_version: string | null
          public_id: string | null
          role: Database["public"]["Enums"]["user_role"] | null
          security_answer: string | null
          security_answer_hash: string | null
          security_question: string | null
          status: Database["public"]["Enums"]["user_status_enum"]
          status_operation_id: string | null
          suspension_reason: string | null
          terms_accepted_at: string | null
          terms_accepted_version: string | null
          total_completed_trades: number | null
          total_traded_usd: number | null
          total_trades: number | null
          total_trades_count: number | null
          total_volume_usd: number | null
          totp_secret: string | null
          trade_volume: number | null
          tron_deposit_address: string | null
          two_factor_enabled: boolean | null
          two_factor_secret: string | null
          updated_at: string | null
          user_custom_id: string | null
          user_id: string | null
          username: string | null
          username_changed: boolean | null
          username_changed_at: string | null
          username_changed_count: number | null
          username_changes_count: number | null
          username_changes_remaining: number | null
          verification_tier: string | null
          wallet_index: number | null
          withdrawals_disabled: boolean | null
        }
        ComputedFields: never
        Insert: {
          account_status?: string | null
          address?: string | null
          address_city?: string | null
          address_postal_code?: string | null
          address_street?: string | null
          admin_2fa_enabled?: boolean | null
          admin_2fa_recovery_hash?: string | null
          admin_2fa_recovery_updated_at?: string | null
          admin_2fa_secret?: string | null
          admin_theme_preference?: string | null
          auth_provider?: string | null
          avatar_url?: string | null
          avg_pay_time?: number | null
          avg_payment_minutes?: number | null
          avg_payment_time_mins?: number | null
          avg_release_minutes?: number | null
          avg_release_time?: number | null
          avg_release_time_mins?: number | null
          ban_policy?:
            | Database["public"]["Enums"]["ban_withdrawal_policy_enum"]
            | null
          ban_reason?: string | null
          banned_at?: string | null
          blocked_users?: string[] | null
          btc_deposit_address?: string | null
          completed_trades?: number | null
          country?: string | null
          country_code?: string | null
          created_at?: string | null
          date_of_birth?: string | null
          didit_session_id?: string | null
          display_name?: string | null
          dob?: string | null
          email?: string | null
          email_verified?: boolean | null
          emergency_freeze_reason?: string | null
          emergency_frozen_at?: string | null
          emergency_frozen_by?: string | null
          evm_deposit_address?: string | null
          feedback_score?: number | null
          full_name?: string | null
          id: string
          id_document_number?: string | null
          id_verified?: boolean | null
          is_2fa_enabled?: boolean | null
          is_address_locked?: boolean | null
          is_admin?: boolean | null
          is_admin_account?: boolean | null
          is_banned?: boolean | null
          is_country_locked?: boolean | null
          is_emergency_frozen?: boolean
          is_kyc_locked?: boolean | null
          is_mfa_enabled?: boolean | null
          is_minor_restricted?: boolean | null
          is_on_hold?: boolean | null
          is_online?: boolean
          is_restricted?: boolean | null
          is_suspended?: boolean | null
          is_verified?: boolean | null
          is_withdrawal_locked?: boolean | null
          kyc_approved_at?: string | null
          kyc_attempts?: number | null
          kyc_documents_b2_key?: string | null
          kyc_last_attempt_at?: string | null
          kyc_retry_after?: string | null
          kyc_retry_count?: number | null
          kyc_status?: string | null
          kyc_submitted_at?: string | null
          kyc_vendor_session_id?: string | null
          last_seen?: string | null
          last_seen_at?: string | null
          ltc_deposit_address?: string | null
          merchant_applied_tier?: string | null
          merchant_deposit_usdt?: number | null
          merchant_status?: string | null
          merchant_tier?: string | null
          name?: string | null
          name_privacy?: string | null
          name_visibility?: string | null
          negative_feedback?: number | null
          onboarding_completed?: boolean | null
          password_changed_at?: string | null
          photo_url?: string | null
          positive_feedback?: number | null
          preferred_currency?: string | null
          preferred_fiat?: string | null
          privacy_policy_accepted_at?: string | null
          privacy_policy_accepted_version?: string | null
          public_id?: string | null
          role?: Database["public"]["Enums"]["user_role"] | null
          security_answer?: string | null
          security_answer_hash?: string | null
          security_question?: string | null
          status?: Database["public"]["Enums"]["user_status_enum"]
          status_operation_id?: string | null
          suspension_reason?: string | null
          terms_accepted_at?: string | null
          terms_accepted_version?: string | null
          total_completed_trades?: number | null
          total_traded_usd?: number | null
          total_trades?: number | null
          total_trades_count?: number | null
          total_volume_usd?: number | null
          totp_secret?: string | null
          trade_volume?: number | null
          tron_deposit_address?: string | null
          two_factor_enabled?: boolean | null
          two_factor_secret?: string | null
          updated_at?: string | null
          user_custom_id?: string | null
          user_id?: string | null
          username?: string | null
          username_changed?: boolean | null
          username_changed_at?: string | null
          username_changed_count?: number | null
          username_changes_count?: number | null
          username_changes_remaining?: number | null
          verification_tier?: string | null
          wallet_index?: number | null
          withdrawals_disabled?: boolean | null
        }
        Update: {
          account_status?: string | null
          address?: string | null
          address_city?: string | null
          address_postal_code?: string | null
          address_street?: string | null
          admin_2fa_enabled?: boolean | null
          admin_2fa_recovery_hash?: string | null
          admin_2fa_recovery_updated_at?: string | null
          admin_2fa_secret?: string | null
          admin_theme_preference?: string | null
          auth_provider?: string | null
          avatar_url?: string | null
          avg_pay_time?: number | null
          avg_payment_minutes?: number | null
          avg_payment_time_mins?: number | null
          avg_release_minutes?: number | null
          avg_release_time?: number | null
          avg_release_time_mins?: number | null
          ban_policy?:
            | Database["public"]["Enums"]["ban_withdrawal_policy_enum"]
            | null
          ban_reason?: string | null
          banned_at?: string | null
          blocked_users?: string[] | null
          btc_deposit_address?: string | null
          completed_trades?: number | null
          country?: string | null
          country_code?: string | null
          created_at?: string | null
          date_of_birth?: string | null
          didit_session_id?: string | null
          display_name?: string | null
          dob?: string | null
          email?: string | null
          email_verified?: boolean | null
          emergency_freeze_reason?: string | null
          emergency_frozen_at?: string | null
          emergency_frozen_by?: string | null
          evm_deposit_address?: string | null
          feedback_score?: number | null
          full_name?: string | null
          id?: string
          id_document_number?: string | null
          id_verified?: boolean | null
          is_2fa_enabled?: boolean | null
          is_address_locked?: boolean | null
          is_admin?: boolean | null
          is_admin_account?: boolean | null
          is_banned?: boolean | null
          is_country_locked?: boolean | null
          is_emergency_frozen?: boolean
          is_kyc_locked?: boolean | null
          is_mfa_enabled?: boolean | null
          is_minor_restricted?: boolean | null
          is_on_hold?: boolean | null
          is_online?: boolean
          is_restricted?: boolean | null
          is_suspended?: boolean | null
          is_verified?: boolean | null
          is_withdrawal_locked?: boolean | null
          kyc_approved_at?: string | null
          kyc_attempts?: number | null
          kyc_documents_b2_key?: string | null
          kyc_last_attempt_at?: string | null
          kyc_retry_after?: string | null
          kyc_retry_count?: number | null
          kyc_status?: string | null
          kyc_submitted_at?: string | null
          kyc_vendor_session_id?: string | null
          last_seen?: string | null
          last_seen_at?: string | null
          ltc_deposit_address?: string | null
          merchant_applied_tier?: string | null
          merchant_deposit_usdt?: number | null
          merchant_status?: string | null
          merchant_tier?: string | null
          name?: string | null
          name_privacy?: string | null
          name_visibility?: string | null
          negative_feedback?: number | null
          onboarding_completed?: boolean | null
          password_changed_at?: string | null
          photo_url?: string | null
          positive_feedback?: number | null
          preferred_currency?: string | null
          preferred_fiat?: string | null
          privacy_policy_accepted_at?: string | null
          privacy_policy_accepted_version?: string | null
          public_id?: string | null
          role?: Database["public"]["Enums"]["user_role"] | null
          security_answer?: string | null
          security_answer_hash?: string | null
          security_question?: string | null
          status?: Database["public"]["Enums"]["user_status_enum"]
          status_operation_id?: string | null
          suspension_reason?: string | null
          terms_accepted_at?: string | null
          terms_accepted_version?: string | null
          total_completed_trades?: number | null
          total_traded_usd?: number | null
          total_trades?: number | null
          total_trades_count?: number | null
          total_volume_usd?: number | null
          totp_secret?: string | null
          trade_volume?: number | null
          tron_deposit_address?: string | null
          two_factor_enabled?: boolean | null
          two_factor_secret?: string | null
          updated_at?: string | null
          user_custom_id?: string | null
          user_id?: string | null
          username?: string | null
          username_changed?: boolean | null
          username_changed_at?: string | null
          username_changed_count?: number | null
          username_changes_count?: number | null
          username_changes_remaining?: number | null
          verification_tier?: string | null
          wallet_index?: number | null
          withdrawals_disabled?: boolean | null
        }
        Relationships: [
          {
            foreignKeyName: "profiles_emergency_frozen_by_fkey"
            columns: ["emergency_frozen_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      public_profiles: {
        Row: {
          avatar_url: string | null
          avg_pay_time: number | null
          avg_payment_minutes: number | null
          avg_payment_time_mins: number | null
          avg_release_minutes: number | null
          avg_release_time: number | null
          avg_release_time_mins: number | null
          completed_trades: number | null
          country: string | null
          country_code: string | null
          created_at: string | null
          display_name: string | null
          feedback_score: number | null
          id: string
          is_online: boolean | null
          is_trading_eligible: boolean | null
          is_verified: boolean | null
          merchant_tier: string | null
          negative_feedback: number | null
          photo_url: string | null
          positive_feedback: number | null
          total_completed_trades: number | null
          total_traded_usd: number | null
          total_volume_usd: number | null
          trade_volume: number | null
          username: string | null
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          avg_pay_time?: number | null
          avg_payment_minutes?: number | null
          avg_payment_time_mins?: number | null
          avg_release_minutes?: number | null
          avg_release_time?: number | null
          avg_release_time_mins?: number | null
          completed_trades?: number | null
          country?: string | null
          country_code?: string | null
          created_at?: string | null
          display_name?: string | null
          feedback_score?: number | null
          id: string
          is_online?: boolean | null
          is_trading_eligible?: boolean | null
          is_verified?: boolean | null
          merchant_tier?: string | null
          negative_feedback?: number | null
          photo_url?: string | null
          positive_feedback?: number | null
          total_completed_trades?: number | null
          total_traded_usd?: number | null
          total_volume_usd?: number | null
          trade_volume?: number | null
          username?: string | null
        }
        Update: {
          avatar_url?: string | null
          avg_pay_time?: number | null
          avg_payment_minutes?: number | null
          avg_payment_time_mins?: number | null
          avg_release_minutes?: number | null
          avg_release_time?: number | null
          avg_release_time_mins?: number | null
          completed_trades?: number | null
          country?: string | null
          country_code?: string | null
          created_at?: string | null
          display_name?: string | null
          feedback_score?: number | null
          id?: string
          is_online?: boolean | null
          is_trading_eligible?: boolean | null
          is_verified?: boolean | null
          merchant_tier?: string | null
          negative_feedback?: number | null
          photo_url?: string | null
          positive_feedback?: number | null
          total_completed_trades?: number | null
          total_traded_usd?: number | null
          total_volume_usd?: number | null
          trade_volume?: number | null
          username?: string | null
        }
        Relationships: []
      }
      registration_proof_attempts: {
        Row: {
          attempted_at: string
          email_hash: string
          id: string
        }
        ComputedFields: never
        Insert: {
          attempted_at?: string
          email_hash: string
          id?: string
        }
        Update: {
          attempted_at?: string
          email_hash?: string
          id?: string
        }
        Relationships: []
      }
      registration_proofs: {
        Row: {
          created_at: string
          date_of_birth: string
          email_normalized: string
          expires_at: string
          full_name_normalized: string
          id: string
          proof_hash: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          date_of_birth: string
          email_normalized: string
          expires_at: string
          full_name_normalized: string
          id?: string
          proof_hash: string
        }
        Update: {
          created_at?: string
          date_of_birth?: string
          email_normalized?: string
          expires_at?: string
          full_name_normalized?: string
          id?: string
          proof_hash?: string
        }
        Relationships: []
      }
      resource_delegation_operations: {
        Row: {
          created_at: string
          delegated_amount_sun: number
          delegated_energy: number
          delegation_tx_hash: string | null
          error_message: string | null
          id: string
          pool_address: string
          receiver_address: string
          signed_delegation_hex: string | null
          signed_undelegation_hex: string | null
          status: string
          sweep_id: string
          undelegation_tx_hash: string | null
          updated_at: string
          verified_onchain_undelegated: boolean
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          delegated_amount_sun: number
          delegated_energy: number
          delegation_tx_hash?: string | null
          error_message?: string | null
          id?: string
          pool_address: string
          receiver_address: string
          signed_delegation_hex?: string | null
          signed_undelegation_hex?: string | null
          status?: string
          sweep_id: string
          undelegation_tx_hash?: string | null
          updated_at?: string
          verified_onchain_undelegated?: boolean
        }
        Update: {
          created_at?: string
          delegated_amount_sun?: number
          delegated_energy?: number
          delegation_tx_hash?: string | null
          error_message?: string | null
          id?: string
          pool_address?: string
          receiver_address?: string
          signed_delegation_hex?: string | null
          signed_undelegation_hex?: string | null
          status?: string
          sweep_id?: string
          undelegation_tx_hash?: string | null
          updated_at?: string
          verified_onchain_undelegated?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "resource_delegation_operations_sweep_id_fkey"
            columns: ["sweep_id"]
            isOneToOne: true
            referencedRelation: "sweep_operations"
            referencedColumns: ["id"]
          },
        ]
      }
      support_admin_activity: {
        Row: {
          action: string
          created_at: string
          details: NonNullable<Json>
          emergency_session_id: string | null
          id: string
          outcome: string
          support_admin_id: string
          target_id: string | null
          target_type: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          created_at?: string
          details?: NonNullable<Json>
          emergency_session_id?: string | null
          id?: string
          outcome?: string
          support_admin_id: string
          target_id?: string | null
          target_type?: string | null
        }
        Update: {
          action?: string
          created_at?: string
          details?: NonNullable<Json>
          emergency_session_id?: string | null
          id?: string
          outcome?: string
          support_admin_id?: string
          target_id?: string | null
          target_type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "support_admin_activity_emergency_session_id_fkey"
            columns: ["emergency_session_id"]
            isOneToOne: false
            referencedRelation: "support_admin_emergency_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "support_admin_activity_support_admin_id_fkey"
            columns: ["support_admin_id"]
            isOneToOne: false
            referencedRelation: "support_admin_grants"
            referencedColumns: ["user_id"]
          },
        ]
      }
      support_admin_dispute_recommendations: {
        Row: {
          buyer_percent: number
          created_at: string
          dispute_id: string
          emergency_session_id: string
          id: string
          reason: string
          review_note: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          seller_percent: number
          status: string
          support_admin_id: string
          trade_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          buyer_percent: number
          created_at?: string
          dispute_id: string
          emergency_session_id: string
          id?: string
          reason: string
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          seller_percent: number
          status?: string
          support_admin_id: string
          trade_id: string
          updated_at?: string
        }
        Update: {
          buyer_percent?: number
          created_at?: string
          dispute_id?: string
          emergency_session_id?: string
          id?: string
          reason?: string
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          seller_percent?: number
          status?: string
          support_admin_id?: string
          trade_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "support_admin_dispute_recommendations_dispute_id_fkey"
            columns: ["dispute_id"]
            isOneToOne: false
            referencedRelation: "disputes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "support_admin_dispute_recommendations_emergency_session_id_fkey"
            columns: ["emergency_session_id"]
            isOneToOne: false
            referencedRelation: "support_admin_emergency_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "support_admin_dispute_recommendations_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "dispute_details_view"
            referencedColumns: ["trade_db_id"]
          },
          {
            foreignKeyName: "support_admin_dispute_recommendations_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      support_admin_emergency_sessions: {
        Row: {
          activated_at: string
          created_at: string
          expires_at: string
          id: string
          revoke_reason: string | null
          revoked_at: string | null
          revoked_by_admin_id: string | null
          support_admin_id: string
          two_factor_verified_at: string
        }
        ComputedFields: never
        Insert: {
          activated_at?: string
          created_at?: string
          expires_at: string
          id?: string
          revoke_reason?: string | null
          revoked_at?: string | null
          revoked_by_admin_id?: string | null
          support_admin_id: string
          two_factor_verified_at: string
        }
        Update: {
          activated_at?: string
          created_at?: string
          expires_at?: string
          id?: string
          revoke_reason?: string | null
          revoked_at?: string | null
          revoked_by_admin_id?: string | null
          support_admin_id?: string
          two_factor_verified_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "support_admin_emergency_sessions_support_admin_id_fkey"
            columns: ["support_admin_id"]
            isOneToOne: false
            referencedRelation: "support_admin_grants"
            referencedColumns: ["user_id"]
          },
        ]
      }
      support_admin_grants: {
        Row: {
          created_at: string
          emergency_uses_consumed: number
          emergency_uses_granted: number
          emergency_uses_remaining: number
          granted_by_admin_id: string | null
          is_enabled: boolean
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          emergency_uses_consumed?: number
          emergency_uses_granted?: number
          emergency_uses_remaining?: number
          granted_by_admin_id?: string | null
          is_enabled?: boolean
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          emergency_uses_consumed?: number
          emergency_uses_granted?: number
          emergency_uses_remaining?: number
          granted_by_admin_id?: string | null
          is_enabled?: boolean
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      support_admin_kyc_retry_grants: {
        Row: {
          created_at: string
          emergency_session_id: string
          granted_attempts: number
          id: string
          new_attempt_count: number
          new_is_kyc_locked: boolean
          new_kyc_status: string
          previous_attempt_count: number
          previous_is_kyc_locked: boolean
          previous_kyc_status: string | null
          reason: string
          request_id: string
          support_admin_id: string
          target_user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          emergency_session_id: string
          granted_attempts?: number
          id?: string
          new_attempt_count?: number
          new_is_kyc_locked?: boolean
          new_kyc_status?: string
          previous_attempt_count: number
          previous_is_kyc_locked: boolean
          previous_kyc_status?: string | null
          reason: string
          request_id: string
          support_admin_id: string
          target_user_id: string
        }
        Update: {
          created_at?: string
          emergency_session_id?: string
          granted_attempts?: number
          id?: string
          new_attempt_count?: number
          new_is_kyc_locked?: boolean
          new_kyc_status?: string
          previous_attempt_count?: number
          previous_is_kyc_locked?: boolean
          previous_kyc_status?: string | null
          reason?: string
          request_id?: string
          support_admin_id?: string
          target_user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "support_admin_kyc_retry_grants_emergency_session_fk"
            columns: ["emergency_session_id"]
            isOneToOne: false
            referencedRelation: "support_admin_emergency_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "support_admin_kyc_retry_grants_support_admin_id_fkey"
            columns: ["support_admin_id"]
            isOneToOne: false
            referencedRelation: "support_admin_grants"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "support_admin_kyc_retry_grants_target_user_id_fkey"
            columns: ["target_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      support_tickets: {
        Row: {
          created_at: string | null
          email: string
          id: string
          message: string
          resolution_note: string | null
          status: Database["public"]["Enums"]["ticket_status"] | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          email: string
          id?: string
          message: string
          resolution_note?: string | null
          status?: Database["public"]["Enums"]["ticket_status"] | null
          user_id?: string | null
        }
        Update: {
          created_at?: string | null
          email?: string
          id?: string
          message?: string
          resolution_note?: string | null
          status?: Database["public"]["Enums"]["ticket_status"] | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "support_tickets_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      sweep_logs: {
        Row: {
          amount_swept: number
          asset: string
          created_at: string | null
          from_address: string
          gas_spent: number | null
          id: string
          network: string
          status: string
          to_hot_wallet: string
          tx_hash: string
        }
        ComputedFields: never
        Insert: {
          amount_swept: number
          asset: string
          created_at?: string | null
          from_address: string
          gas_spent?: number | null
          id?: string
          network: string
          status?: string
          to_hot_wallet: string
          tx_hash: string
        }
        Update: {
          amount_swept?: number
          asset?: string
          created_at?: string | null
          from_address?: string
          gas_spent?: number | null
          id?: string
          network?: string
          status?: string
          to_hot_wallet?: string
          tx_hash?: string
        }
        Relationships: []
      }
      sweep_operation_audit_events: {
        Row: {
          actor_role: string | null
          actor_subject: string | null
          amount_swept: number | null
          asset_symbol: string
          db_session_user: string
          error_message: string | null
          event_type: string
          from_status: string | null
          id: number
          network: string
          nonce: number | null
          recorded_at: string
          signed_payload_present: boolean
          sweep_id: string
          to_status: string
          tx_hash: string | null
          worker_id: string | null
        }
        ComputedFields: never
        Insert: {
          actor_role?: string | null
          actor_subject?: string | null
          amount_swept?: number | null
          asset_symbol: string
          db_session_user?: string
          error_message?: string | null
          event_type: string
          from_status?: string | null
          id?: never
          network: string
          nonce?: number | null
          recorded_at?: string
          signed_payload_present?: boolean
          sweep_id: string
          to_status: string
          tx_hash?: string | null
          worker_id?: string | null
        }
        Update: {
          actor_role?: string | null
          actor_subject?: string | null
          amount_swept?: number | null
          asset_symbol?: string
          db_session_user?: string
          error_message?: string | null
          event_type?: string
          from_status?: string | null
          id?: never
          network?: string
          nonce?: number | null
          recorded_at?: string
          signed_payload_present?: boolean
          sweep_id?: string
          to_status?: string
          tx_hash?: string | null
          worker_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sweep_operation_audit_events_sweep_id_fkey"
            columns: ["sweep_id"]
            isOneToOne: false
            referencedRelation: "sweep_operations"
            referencedColumns: ["id"]
          },
        ]
      }
      sweep_operations: {
        Row: {
          amount_swept: number | null
          asset_symbol: string
          created_at: string
          deposit_address: string
          deposit_id: string
          derivation_index: number
          error_message: string | null
          gas_funding_tx_hash: string | null
          id: string
          lease_expires_at: string | null
          network: string
          nonce: number | null
          signed_amount_raw: number | null
          signed_asset_code: string | null
          signed_chain_id: number | null
          signed_recipient: string | null
          signed_token_contract: string | null
          signed_tx_hex: string | null
          signed_utxo_intent: Json | null
          status: string
          sweep_tx_hash: string | null
          updated_at: string
          worker_id: string | null
        }
        ComputedFields: never
        Insert: {
          amount_swept?: number | null
          asset_symbol?: string
          created_at?: string
          deposit_address: string
          deposit_id: string
          derivation_index?: number
          error_message?: string | null
          gas_funding_tx_hash?: string | null
          id?: string
          lease_expires_at?: string | null
          network: string
          nonce?: number | null
          signed_amount_raw?: number | null
          signed_asset_code?: string | null
          signed_chain_id?: number | null
          signed_recipient?: string | null
          signed_token_contract?: string | null
          signed_tx_hex?: string | null
          signed_utxo_intent?: Json | null
          status?: string
          sweep_tx_hash?: string | null
          updated_at?: string
          worker_id?: string | null
        }
        Update: {
          amount_swept?: number | null
          asset_symbol?: string
          created_at?: string
          deposit_address?: string
          deposit_id?: string
          derivation_index?: number
          error_message?: string | null
          gas_funding_tx_hash?: string | null
          id?: string
          lease_expires_at?: string | null
          network?: string
          nonce?: number | null
          signed_amount_raw?: number | null
          signed_asset_code?: string | null
          signed_chain_id?: number | null
          signed_recipient?: string | null
          signed_token_contract?: string | null
          signed_tx_hex?: string | null
          signed_utxo_intent?: Json | null
          status?: string
          sweep_tx_hash?: string | null
          updated_at?: string
          worker_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sweep_operations_deposit_id_fkey"
            columns: ["deposit_id"]
            isOneToOne: true
            referencedRelation: "onchain_deposits"
            referencedColumns: ["id"]
          },
        ]
      }
      sweep_queue: {
        Row: {
          amount: number
          asset: string
          created_at: string
          deposit_address: string
          gas_tx_hash: string | null
          id: string
          retry_count: number | null
          status: string
          sweep_tx_hash: string | null
          tx_hash: string
          updated_at: string
          user_id: string
          wallet_index: number
        }
        ComputedFields: never
        Insert: {
          amount: number
          asset: string
          created_at?: string
          deposit_address: string
          gas_tx_hash?: string | null
          id?: string
          retry_count?: number | null
          status?: string
          sweep_tx_hash?: string | null
          tx_hash: string
          updated_at?: string
          user_id: string
          wallet_index: number
        }
        Update: {
          amount?: number
          asset?: string
          created_at?: string
          deposit_address?: string
          gas_tx_hash?: string | null
          id?: string
          retry_count?: number | null
          status?: string
          sweep_tx_hash?: string | null
          tx_hash?: string
          updated_at?: string
          user_id?: string
          wallet_index?: number
        }
        Relationships: []
      }
      system_alerts: {
        Row: {
          alert_type: string
          created_at: string | null
          dedupe_key: string | null
          id: string
          is_resolved: boolean
          message: string
          metadata: Json | null
          resolved_at: string | null
          resolved_by: string | null
          severity: string
          title: string
        }
        ComputedFields: never
        Insert: {
          alert_type: string
          created_at?: string | null
          dedupe_key?: string | null
          id?: string
          is_resolved?: boolean
          message: string
          metadata?: Json | null
          resolved_at?: string | null
          resolved_by?: string | null
          severity?: string
          title: string
        }
        Update: {
          alert_type?: string
          created_at?: string | null
          dedupe_key?: string | null
          id?: string
          is_resolved?: boolean
          message?: string
          metadata?: Json | null
          resolved_at?: string | null
          resolved_by?: string | null
          severity?: string
          title?: string
        }
        Relationships: []
      }
      system_reconciliations: {
        Row: {
          asset_symbol: string
          created_at: string | null
          db_liability: number
          discrepancy: number
          gas_snapshot: Json | null
          id: string
          is_balanced: boolean
          onchain_balance: number
        }
        ComputedFields: never
        Insert: {
          asset_symbol?: string
          created_at?: string | null
          db_liability: number
          discrepancy: number
          gas_snapshot?: Json | null
          id?: string
          is_balanced?: boolean
          onchain_balance: number
        }
        Update: {
          asset_symbol?: string
          created_at?: string | null
          db_liability?: number
          discrepancy?: number
          gas_snapshot?: Json | null
          id?: string
          is_balanced?: boolean
          onchain_balance?: number
        }
        Relationships: []
      }
      system_settings: {
        Row: {
          key: string
          updated_at: string | null
          value: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          key: string
          updated_at?: string | null
          value: NonNullable<Json>
        }
        Update: {
          key?: string
          updated_at?: string | null
          value?: NonNullable<Json>
        }
        Relationships: []
      }
      trade_attachments: {
        Row: {
          created_at: string | null
          file_name: string | null
          file_size: number | null
          file_type: string | null
          file_url: string
          id: string
          sender_id: string
          trade_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          file_name?: string | null
          file_size?: number | null
          file_type?: string | null
          file_url: string
          id?: string
          sender_id: string
          trade_id: string
        }
        Update: {
          created_at?: string | null
          file_name?: string | null
          file_size?: number | null
          file_type?: string | null
          file_url?: string
          id?: string
          sender_id?: string
          trade_id?: string
        }
        Relationships: []
      }
      trade_chat_messages: {
        Row: {
          created_at: string | null
          id: string
          message: string
          sender_id: string
          trade_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          id?: string
          message: string
          sender_id: string
          trade_id: string
        }
        Update: {
          created_at?: string | null
          id?: string
          message?: string
          sender_id?: string
          trade_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "trade_chat_messages_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "dispute_details_view"
            referencedColumns: ["trade_db_id"]
          },
          {
            foreignKeyName: "trade_chat_messages_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      trade_disputes: {
        Row: {
          admin_notes: string | null
          created_at: string | null
          id: string
          proof_url: string | null
          raised_by: string
          reason: string
          status: string | null
          trade_id: string
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          admin_notes?: string | null
          created_at?: string | null
          id?: string
          proof_url?: string | null
          raised_by: string
          reason: string
          status?: string | null
          trade_id: string
          updated_at?: string | null
        }
        Update: {
          admin_notes?: string | null
          created_at?: string | null
          id?: string
          proof_url?: string | null
          raised_by?: string
          reason?: string
          status?: string | null
          trade_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "trade_disputes_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "dispute_details_view"
            referencedColumns: ["trade_id"]
          },
          {
            foreignKeyName: "trade_disputes_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["trade_id"]
          },
        ]
      }
      trade_files: {
        Row: {
          created_at: string | null
          external_url: string | null
          file_name: string
          file_size: number
          file_type: string
          id: string
          is_external_link: boolean | null
          mime_type: string
          object_key: string
          trade_id: string
          uploaded_by: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          external_url?: string | null
          file_name: string
          file_size: number
          file_type: string
          id?: string
          is_external_link?: boolean | null
          mime_type: string
          object_key: string
          trade_id: string
          uploaded_by: string
        }
        Update: {
          created_at?: string | null
          external_url?: string | null
          file_name?: string
          file_size?: number
          file_type?: string
          id?: string
          is_external_link?: boolean | null
          mime_type?: string
          object_key?: string
          trade_id?: string
          uploaded_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "trade_files_uploaded_by_fkey"
            columns: ["uploaded_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      trade_messages: {
        Row: {
          created_at: string | null
          file_name: string | null
          file_size: number | null
          id: string
          is_moderator: boolean | null
          media_type: string | null
          media_url: string | null
          message: string
          sender_id: string
          sender_username: string | null
          trade_id: string
          visibility: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          file_name?: string | null
          file_size?: number | null
          id?: string
          is_moderator?: boolean | null
          media_type?: string | null
          media_url?: string | null
          message: string
          sender_id: string
          sender_username?: string | null
          trade_id: string
          visibility?: string | null
        }
        Update: {
          created_at?: string | null
          file_name?: string | null
          file_size?: number | null
          id?: string
          is_moderator?: boolean | null
          media_type?: string | null
          media_url?: string | null
          message?: string
          sender_id?: string
          sender_username?: string | null
          trade_id?: string
          visibility?: string | null
        }
        Relationships: []
      }
      trade_moderator_participations: {
        Row: {
          created_at: string
          id: string
          joined_at: string
          moderator_id: string
          trade_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          joined_at?: string
          moderator_id: string
          trade_id: string
        }
        Update: {
          created_at?: string
          id?: string
          joined_at?: string
          moderator_id?: string
          trade_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "trade_moderator_participations_moderator_id_fkey"
            columns: ["moderator_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_moderator_participations_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "dispute_details_view"
            referencedColumns: ["trade_db_id"]
          },
          {
            foreignKeyName: "trade_moderator_participations_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      trade_reports: {
        Row: {
          admin_notes: string | null
          category: string
          created_at: string | null
          description: string
          evidence_urls: string[] | null
          id: string
          report_id: string
          reported_user_id: string
          reporter_id: string
          status: string
          trade_id: string
          trade_public_id: string
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          admin_notes?: string | null
          category: string
          created_at?: string | null
          description: string
          evidence_urls?: string[] | null
          id?: string
          report_id?: string
          reported_user_id: string
          reporter_id: string
          status?: string
          trade_id: string
          trade_public_id: string
          updated_at?: string | null
        }
        Update: {
          admin_notes?: string | null
          category?: string
          created_at?: string | null
          description?: string
          evidence_urls?: string[] | null
          id?: string
          report_id?: string
          reported_user_id?: string
          reporter_id?: string
          status?: string
          trade_id?: string
          trade_public_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "trade_reports_reported_user_id_fkey"
            columns: ["reported_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_reports_reporter_id_fkey"
            columns: ["reporter_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trade_reports_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "dispute_details_view"
            referencedColumns: ["trade_db_id"]
          },
          {
            foreignKeyName: "trade_reports_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      trade_seller_reminders: {
        Row: {
          buyer_id: string
          created_at: string
          email_attempted_at: string | null
          email_attempts: number
          email_error_code: string | null
          email_sent_at: string | null
          email_status: string
          paid_at: string
          requested_at: string
          seller_id: string
          trade_id: string
          updated_at: string
        }
        Insert: {
          buyer_id: string
          created_at?: string
          email_attempted_at?: string | null
          email_attempts?: number
          email_error_code?: string | null
          email_sent_at?: string | null
          email_status?: string
          paid_at: string
          requested_at?: string
          seller_id: string
          trade_id: string
          updated_at?: string
        }
        Update: {
          buyer_id?: string
          created_at?: string
          email_attempted_at?: string | null
          email_attempts?: number
          email_error_code?: string | null
          email_sent_at?: string | null
          email_status?: string
          paid_at?: string
          requested_at?: string
          seller_id?: string
          trade_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "trade_seller_reminders_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: true
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      trade_system_events: {
        Row: {
          created_at: string
          dedupe_key: string
          id: string
          message: string
          metadata: NonNullable<Json>
          sender_id: string
          sender_username: string
          trade_id: string
          type: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          dedupe_key: string
          id?: string
          message: string
          metadata?: NonNullable<Json>
          sender_id?: string
          sender_username?: string
          trade_id: string
          type: string
        }
        Update: {
          created_at?: string
          dedupe_key?: string
          id?: string
          message?: string
          metadata?: NonNullable<Json>
          sender_id?: string
          sender_username?: string
          trade_id?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "trade_system_events_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "dispute_details_view"
            referencedColumns: ["trade_db_id"]
          },
          {
            foreignKeyName: "trade_system_events_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      trades: {
        Row: {
          ad_id: string | null
          amount: number
          amount_crypto: number | null
          amount_usd: number | null
          asset: string | null
          asset_code: string | null
          buyer_id: string
          cancellation_reason: string | null
          cancelled_at: string | null
          coin: string | null
          completed_at: string | null
          created_at: string | null
          crypto: string | null
          crypto_amount: number | null
          crypto_currency: string | null
          dispute_reason: string | null
          disputed_at: string | null
          disputed_by: string | null
          duration_seconds: number | null
          escrow_fee: number | null
          escrow_status: string | null
          expired_at: string | null
          expires_at: string | null
          fee_crypto: number | null
          fee_currency: string | null
          fee_usd: number | null
          fiat_amount: number
          fiat_amount_in_usd: number | null
          fiat_currency: string | null
          fixed_price: number | null
          id: string
          idempotency_key: string | null
          is_disputed: boolean | null
          margin: number | null
          marked_paid_at: string | null
          paid_at: string | null
          payment_confirmed_at: string | null
          payment_method: string | null
          payment_window: number | null
          payment_window_minutes: number | null
          price: number | null
          public_ad_id: string | null
          public_id: string | null
          rate: number | null
          released_at: string | null
          request_fingerprint: string | null
          resolved_at: string | null
          resolved_by: string | null
          seller_id: string
          status: Database["public"]["Enums"]["trade_status"] | null
          tags: Json | null
          terms: string | null
          total_amount: number | null
          total_fiat: number | null
          total_price: number | null
          total_usd: number | null
          trade_id: string
          unit_price: number | null
          updated_at: string | null
          usd_value_at_trade: number | null
        }
        ComputedFields: never
        Insert: {
          ad_id?: string | null
          amount?: number
          amount_crypto?: number | null
          amount_usd?: number | null
          asset?: string | null
          asset_code?: string | null
          buyer_id: string
          cancellation_reason?: string | null
          cancelled_at?: string | null
          coin?: string | null
          completed_at?: string | null
          created_at?: string | null
          crypto?: string | null
          crypto_amount?: number | null
          crypto_currency?: string | null
          dispute_reason?: string | null
          disputed_at?: string | null
          disputed_by?: string | null
          duration_seconds?: number | null
          escrow_fee?: number | null
          escrow_status?: string | null
          expired_at?: string | null
          expires_at?: string | null
          fee_crypto?: number | null
          fee_currency?: string | null
          fee_usd?: number | null
          fiat_amount: number
          fiat_amount_in_usd?: number | null
          fiat_currency?: string | null
          fixed_price?: number | null
          id?: string
          idempotency_key?: string | null
          is_disputed?: boolean | null
          margin?: number | null
          marked_paid_at?: string | null
          paid_at?: string | null
          payment_confirmed_at?: string | null
          payment_method?: string | null
          payment_window?: number | null
          payment_window_minutes?: number | null
          price?: number | null
          public_ad_id?: string | null
          public_id?: string | null
          rate?: number | null
          released_at?: string | null
          request_fingerprint?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          seller_id: string
          status?: Database["public"]["Enums"]["trade_status"] | null
          tags?: Json | null
          terms?: string | null
          total_amount?: number | null
          total_fiat?: number | null
          total_price?: number | null
          total_usd?: number | null
          trade_id?: string
          unit_price?: number | null
          updated_at?: string | null
          usd_value_at_trade?: number | null
        }
        Update: {
          ad_id?: string | null
          amount?: number
          amount_crypto?: number | null
          amount_usd?: number | null
          asset?: string | null
          asset_code?: string | null
          buyer_id?: string
          cancellation_reason?: string | null
          cancelled_at?: string | null
          coin?: string | null
          completed_at?: string | null
          created_at?: string | null
          crypto?: string | null
          crypto_amount?: number | null
          crypto_currency?: string | null
          dispute_reason?: string | null
          disputed_at?: string | null
          disputed_by?: string | null
          duration_seconds?: number | null
          escrow_fee?: number | null
          escrow_status?: string | null
          expired_at?: string | null
          expires_at?: string | null
          fee_crypto?: number | null
          fee_currency?: string | null
          fee_usd?: number | null
          fiat_amount?: number
          fiat_amount_in_usd?: number | null
          fiat_currency?: string | null
          fixed_price?: number | null
          id?: string
          idempotency_key?: string | null
          is_disputed?: boolean | null
          margin?: number | null
          marked_paid_at?: string | null
          paid_at?: string | null
          payment_confirmed_at?: string | null
          payment_method?: string | null
          payment_window?: number | null
          payment_window_minutes?: number | null
          price?: number | null
          public_ad_id?: string | null
          public_id?: string | null
          rate?: number | null
          released_at?: string | null
          request_fingerprint?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          seller_id?: string
          status?: Database["public"]["Enums"]["trade_status"] | null
          tags?: Json | null
          terms?: string | null
          total_amount?: number | null
          total_fiat?: number | null
          total_price?: number | null
          total_usd?: number | null
          trade_id?: string
          unit_price?: number | null
          updated_at?: string | null
          usd_value_at_trade?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "trades_ad_id_fkey"
            columns: ["ad_id"]
            isOneToOne: false
            referencedRelation: "ads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trades_disputed_by_fkey"
            columns: ["disputed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "trades_resolved_by_fkey"
            columns: ["resolved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      transfers: {
        Row: {
          amount: number
          asset_symbol: string | null
          created_at: string | null
          crypto: string
          fee: number | null
          fee_amount: number
          id: string
          idempotency_key: string | null
          public_id: string
          recipient_id: string
          recipient_username: string | null
          request_fingerprint: string | null
          sender_id: string
          sender_username: string | null
          status: Database["public"]["Enums"]["tx_status"]
          transfer_id: string | null
        }
        ComputedFields: never
        Insert: {
          amount: number
          asset_symbol?: string | null
          created_at?: string | null
          crypto: string
          fee?: number | null
          fee_amount?: number
          id?: string
          idempotency_key?: string | null
          public_id: string
          recipient_id: string
          recipient_username?: string | null
          request_fingerprint?: string | null
          sender_id: string
          sender_username?: string | null
          status?: Database["public"]["Enums"]["tx_status"]
          transfer_id?: string | null
        }
        Update: {
          amount?: number
          asset_symbol?: string | null
          created_at?: string | null
          crypto?: string
          fee?: number | null
          fee_amount?: number
          id?: string
          idempotency_key?: string | null
          public_id?: string
          recipient_id?: string
          recipient_username?: string | null
          request_fingerprint?: string | null
          sender_id?: string
          sender_username?: string | null
          status?: Database["public"]["Enums"]["tx_status"]
          transfer_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "transfers_recipient_id_fkey"
            columns: ["recipient_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transfers_sender_id_fkey"
            columns: ["sender_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_2fa_pending_enrollments: {
        Row: {
          created_at: string
          encrypted_secret: string
          expires_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          encrypted_secret: string
          expires_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          encrypted_secret?: string
          expires_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_2fa_pending_enrollments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_2fa_rate_limits: {
        Row: {
          failures: number
          updated_at: string
          user_id: string
          window_started_at: string
        }
        ComputedFields: never
        Insert: {
          failures?: number
          updated_at?: string
          user_id: string
          window_started_at: string
        }
        Update: {
          failures?: number
          updated_at?: string
          user_id?: string
          window_started_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_2fa_rate_limits_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_2fa_recovery_codes: {
        Row: {
          code_hash: string
          created_at: string
          id: string
          invalidated_at: string | null
          used_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          code_hash: string
          created_at?: string
          id?: string
          invalidated_at?: string | null
          used_at?: string | null
          user_id: string
        }
        Update: {
          code_hash?: string
          created_at?: string
          id?: string
          invalidated_at?: string | null
          used_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_2fa_recovery_codes_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_balances: {
        Row: {
          amount: number | null
          asset: string
          asset_symbol: string | null
          available_balance: number
          balance: number | null
          created_at: string
          id: string
          locked_balance: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount?: number | null
          asset?: string
          asset_symbol?: string | null
          available_balance?: number
          balance?: number | null
          created_at?: string
          id?: string
          locked_balance?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          amount?: number | null
          asset?: string
          asset_symbol?: string | null
          available_balance?: number
          balance?: number | null
          created_at?: string
          id?: string
          locked_balance?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_blocks: {
        Row: {
          blocked_id: string
          blocker_id: string
          created_at: string | null
          id: string
        }
        ComputedFields: never
        Insert: {
          blocked_id: string
          blocker_id: string
          created_at?: string | null
          id?: string
        }
        Update: {
          blocked_id?: string
          blocker_id?: string
          created_at?: string | null
          id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_blocks_blocked_id_fkey"
            columns: ["blocked_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_blocks_blocker_id_fkey"
            columns: ["blocker_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_deposit_addresses: {
        Row: {
          address: string
          asset_code: string | null
          asset_symbol: string | null
          chain: string | null
          created_at: string | null
          derivation_path: string | null
          id: string
          network: Database["public"]["Enums"]["chain_network"]
          network_code: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          address: string
          asset_code?: string | null
          asset_symbol?: string | null
          chain?: string | null
          created_at?: string | null
          derivation_path?: string | null
          id?: string
          network: Database["public"]["Enums"]["chain_network"]
          network_code?: string | null
          user_id: string
        }
        Update: {
          address?: string
          asset_code?: string | null
          asset_symbol?: string | null
          chain?: string | null
          created_at?: string | null
          derivation_path?: string | null
          id?: string
          network?: Database["public"]["Enums"]["chain_network"]
          network_code?: string | null
          user_id?: string
        }
        Relationships: []
      }
      user_feedbacks: {
        Row: {
          comment: string | null
          created_at: string | null
          from_user_id: string
          id: string
          rating: number
          to_user_id: string
          trade_id: string
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          comment?: string | null
          created_at?: string | null
          from_user_id: string
          id?: string
          rating: number
          to_user_id: string
          trade_id: string
          updated_at?: string | null
        }
        Update: {
          comment?: string | null
          created_at?: string | null
          from_user_id?: string
          id?: string
          rating?: number
          to_user_id?: string
          trade_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "user_feedbacks_from_user_id_fkey"
            columns: ["from_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_feedbacks_to_user_id_fkey"
            columns: ["to_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_legal_acceptances: {
        Row: {
          accepted_at: string
          auth_provider: string
          created_at: string
          id: string
          privacy_policy_version: string
          terms_version: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          accepted_at?: string
          auth_provider: string
          created_at?: string
          id?: string
          privacy_policy_version: string
          terms_version: string
          user_id: string
        }
        Update: {
          accepted_at?: string
          auth_provider?: string
          created_at?: string
          id?: string
          privacy_policy_version?: string
          terms_version?: string
          user_id?: string
        }
        Relationships: []
      }
      user_payment_methods: {
        Row: {
          created_at: string | null
          custom_name: string | null
          details: NonNullable<Json>
          id: string
          is_active: boolean | null
          payment_method_slug: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          custom_name?: string | null
          details: NonNullable<Json>
          id?: string
          is_active?: boolean | null
          payment_method_slug?: string | null
          user_id?: string | null
        }
        Update: {
          created_at?: string | null
          custom_name?: string | null
          details?: NonNullable<Json>
          id?: string
          is_active?: boolean | null
          payment_method_slug?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "user_payment_methods_payment_method_slug_fkey"
            columns: ["payment_method_slug"]
            isOneToOne: false
            referencedRelation: "payment_methods"
            referencedColumns: ["slug"]
          },
          {
            foreignKeyName: "user_payment_methods_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_security: {
        Row: {
          created_at: string | null
          dob: string
          is_onboarded: boolean | null
          security_answer_hash_1: string
          security_answer_hash_2: string
          security_question_1: string
          security_question_2: string
          updated_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          dob: string
          is_onboarded?: boolean | null
          security_answer_hash_1: string
          security_answer_hash_2: string
          security_question_1: string
          security_question_2: string
          updated_at?: string | null
          user_id: string
        }
        Update: {
          created_at?: string | null
          dob?: string
          is_onboarded?: boolean | null
          security_answer_hash_1?: string
          security_answer_hash_2?: string
          security_question_1?: string
          security_question_2?: string
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      user_security_audit_logs: {
        Row: {
          action: string
          created_at: string
          details: Json | null
          id: string
          ip_address: string | null
          user_agent: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          created_at?: string
          details?: Json | null
          id?: string
          ip_address?: string | null
          user_agent?: string | null
          user_id?: string | null
        }
        Update: {
          action?: string
          created_at?: string
          details?: Json | null
          id?: string
          ip_address?: string | null
          user_agent?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "user_security_audit_logs_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_sessions: {
        Row: {
          created_at: string
          device_type: string | null
          id: string
          ip_address: string | null
          is_current: boolean | null
          last_active_at: string
          location: string | null
          user_agent: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          device_type?: string | null
          id?: string
          ip_address?: string | null
          is_current?: boolean | null
          last_active_at?: string
          location?: string | null
          user_agent?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          device_type?: string | null
          id?: string
          ip_address?: string | null
          is_current?: boolean | null
          last_active_at?: string
          location?: string | null
          user_agent?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_sessions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_wallets: {
        Row: {
          asset_symbol: string
          balance: number
          created_at: string | null
          deposit_address: string | null
          id: string
          locked_balance: number
          reserved_balance: number
          updated_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          asset_symbol?: string
          balance?: number
          created_at?: string | null
          deposit_address?: string | null
          id?: string
          locked_balance?: number
          reserved_balance?: number
          updated_at?: string | null
          user_id: string
        }
        Update: {
          asset_symbol?: string
          balance?: number
          created_at?: string | null
          deposit_address?: string | null
          id?: string
          locked_balance?: number
          reserved_balance?: number
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      users: {
        Row: {
          account_status:
            | Database["public"]["Enums"]["user_account_status"]
            | null
          address_city: string | null
          address_postal_code: string | null
          address_street: string | null
          auth_provider: string | null
          avatar_url: string | null
          avg_payment_time_mins: number | null
          avg_release_time_mins: number | null
          ban_policy: string | null
          ban_reason: string | null
          banned_at: string | null
          blocked_users: string[] | null
          completed_trades: number | null
          country: string | null
          created_at: string | null
          display_name: string | null
          dob: string | null
          email: string
          email_verified: boolean | null
          feedback_score: number | null
          id: string
          id_verified: boolean | null
          is_admin: boolean | null
          is_country_locked: boolean | null
          is_mfa_enabled: boolean | null
          is_online: boolean | null
          kyc_attempts: number | null
          kyc_status: Database["public"]["Enums"]["user_kyc_status"] | null
          kyc_vendor_session_id: string | null
          last_seen_at: string | null
          name_visibility: string | null
          negative_feedback: number | null
          onboarding_completed: boolean | null
          positive_feedback: number | null
          preferred_currency: string | null
          public_id: string | null
          security_answer_hash: string | null
          security_question: string | null
          terms_accepted_at: string | null
          trade_volume: number | null
          two_factor_secret: string | null
          updated_at: string | null
          user_custom_id: string | null
          user_id: string
          username: string | null
          username_changed_count: number | null
        }
        ComputedFields: never
        Insert: {
          account_status?:
            | Database["public"]["Enums"]["user_account_status"]
            | null
          address_city?: string | null
          address_postal_code?: string | null
          address_street?: string | null
          auth_provider?: string | null
          avatar_url?: string | null
          avg_payment_time_mins?: number | null
          avg_release_time_mins?: number | null
          ban_policy?: string | null
          ban_reason?: string | null
          banned_at?: string | null
          blocked_users?: string[] | null
          completed_trades?: number | null
          country?: string | null
          created_at?: string | null
          display_name?: string | null
          dob?: string | null
          email: string
          email_verified?: boolean | null
          feedback_score?: number | null
          id?: string
          id_verified?: boolean | null
          is_admin?: boolean | null
          is_country_locked?: boolean | null
          is_mfa_enabled?: boolean | null
          is_online?: boolean | null
          kyc_attempts?: number | null
          kyc_status?: Database["public"]["Enums"]["user_kyc_status"] | null
          kyc_vendor_session_id?: string | null
          last_seen_at?: string | null
          name_visibility?: string | null
          negative_feedback?: number | null
          onboarding_completed?: boolean | null
          positive_feedback?: number | null
          preferred_currency?: string | null
          public_id?: string | null
          security_answer_hash?: string | null
          security_question?: string | null
          terms_accepted_at?: string | null
          trade_volume?: number | null
          two_factor_secret?: string | null
          updated_at?: string | null
          user_custom_id?: string | null
          user_id: string
          username?: string | null
          username_changed_count?: number | null
        }
        Update: {
          account_status?:
            | Database["public"]["Enums"]["user_account_status"]
            | null
          address_city?: string | null
          address_postal_code?: string | null
          address_street?: string | null
          auth_provider?: string | null
          avatar_url?: string | null
          avg_payment_time_mins?: number | null
          avg_release_time_mins?: number | null
          ban_policy?: string | null
          ban_reason?: string | null
          banned_at?: string | null
          blocked_users?: string[] | null
          completed_trades?: number | null
          country?: string | null
          created_at?: string | null
          display_name?: string | null
          dob?: string | null
          email?: string
          email_verified?: boolean | null
          feedback_score?: number | null
          id?: string
          id_verified?: boolean | null
          is_admin?: boolean | null
          is_country_locked?: boolean | null
          is_mfa_enabled?: boolean | null
          is_online?: boolean | null
          kyc_attempts?: number | null
          kyc_status?: Database["public"]["Enums"]["user_kyc_status"] | null
          kyc_vendor_session_id?: string | null
          last_seen_at?: string | null
          name_visibility?: string | null
          negative_feedback?: number | null
          onboarding_completed?: boolean | null
          positive_feedback?: number | null
          preferred_currency?: string | null
          public_id?: string | null
          security_answer_hash?: string | null
          security_question?: string | null
          terms_accepted_at?: string | null
          trade_volume?: number | null
          two_factor_secret?: string | null
          updated_at?: string | null
          user_custom_id?: string | null
          user_id?: string
          username?: string | null
          username_changed_count?: number | null
        }
        Relationships: []
      }
      users_old: {
        Row: {
          account_status:
            | Database["public"]["Enums"]["user_account_status"]
            | null
          address_city: string | null
          address_postal_code: string | null
          address_street: string | null
          auth_provider: string | null
          avatar_url: string | null
          avg_payment_time_mins: number | null
          avg_release_time_mins: number | null
          ban_policy: string | null
          ban_reason: string | null
          banned_at: string | null
          blocked_users: string[] | null
          completed_trades: number | null
          country: string | null
          created_at: string | null
          display_name: string | null
          dob: string | null
          email: string
          email_verified: boolean | null
          feedback_score: number | null
          id: string
          id_verified: boolean | null
          is_admin: boolean | null
          is_country_locked: boolean | null
          is_mfa_enabled: boolean | null
          is_online: boolean | null
          kyc_attempts: number | null
          kyc_status: Database["public"]["Enums"]["user_kyc_status"] | null
          kyc_vendor_session_id: string | null
          last_seen_at: string | null
          name_visibility: string | null
          negative_feedback: number | null
          onboarding_completed: boolean | null
          positive_feedback: number | null
          preferred_currency: string | null
          public_id: string | null
          security_answer_hash: string | null
          security_question: string | null
          terms_accepted_at: string | null
          trade_volume: number | null
          two_factor_secret: string | null
          updated_at: string | null
          user_custom_id: string | null
          user_id: string
          username: string | null
          username_changed_count: number | null
        }
        ComputedFields: never
        Insert: {
          account_status?:
            | Database["public"]["Enums"]["user_account_status"]
            | null
          address_city?: string | null
          address_postal_code?: string | null
          address_street?: string | null
          auth_provider?: string | null
          avatar_url?: string | null
          avg_payment_time_mins?: number | null
          avg_release_time_mins?: number | null
          ban_policy?: string | null
          ban_reason?: string | null
          banned_at?: string | null
          blocked_users?: string[] | null
          completed_trades?: number | null
          country?: string | null
          created_at?: string | null
          display_name?: string | null
          dob?: string | null
          email: string
          email_verified?: boolean | null
          feedback_score?: number | null
          id?: string
          id_verified?: boolean | null
          is_admin?: boolean | null
          is_country_locked?: boolean | null
          is_mfa_enabled?: boolean | null
          is_online?: boolean | null
          kyc_attempts?: number | null
          kyc_status?: Database["public"]["Enums"]["user_kyc_status"] | null
          kyc_vendor_session_id?: string | null
          last_seen_at?: string | null
          name_visibility?: string | null
          negative_feedback?: number | null
          onboarding_completed?: boolean | null
          positive_feedback?: number | null
          preferred_currency?: string | null
          public_id?: string | null
          security_answer_hash?: string | null
          security_question?: string | null
          terms_accepted_at?: string | null
          trade_volume?: number | null
          two_factor_secret?: string | null
          updated_at?: string | null
          user_custom_id?: string | null
          user_id: string
          username?: string | null
          username_changed_count?: number | null
        }
        Update: {
          account_status?:
            | Database["public"]["Enums"]["user_account_status"]
            | null
          address_city?: string | null
          address_postal_code?: string | null
          address_street?: string | null
          auth_provider?: string | null
          avatar_url?: string | null
          avg_payment_time_mins?: number | null
          avg_release_time_mins?: number | null
          ban_policy?: string | null
          ban_reason?: string | null
          banned_at?: string | null
          blocked_users?: string[] | null
          completed_trades?: number | null
          country?: string | null
          created_at?: string | null
          display_name?: string | null
          dob?: string | null
          email?: string
          email_verified?: boolean | null
          feedback_score?: number | null
          id?: string
          id_verified?: boolean | null
          is_admin?: boolean | null
          is_country_locked?: boolean | null
          is_mfa_enabled?: boolean | null
          is_online?: boolean | null
          kyc_attempts?: number | null
          kyc_status?: Database["public"]["Enums"]["user_kyc_status"] | null
          kyc_vendor_session_id?: string | null
          last_seen_at?: string | null
          name_visibility?: string | null
          negative_feedback?: number | null
          onboarding_completed?: boolean | null
          positive_feedback?: number | null
          preferred_currency?: string | null
          public_id?: string | null
          security_answer_hash?: string | null
          security_question?: string | null
          terms_accepted_at?: string | null
          trade_volume?: number | null
          two_factor_secret?: string | null
          updated_at?: string | null
          user_custom_id?: string | null
          user_id?: string
          username?: string | null
          username_changed_count?: number | null
        }
        Relationships: []
      }
      utxo_reservations: {
        Row: {
          created_at: string
          id: string
          network: string
          reserved_until: string
          status: string
          sweep_id: string | null
          txid: string
          value_sat: number | null
          vout: number
          withdrawal_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          network: string
          reserved_until: string
          status?: string
          sweep_id?: string | null
          txid: string
          value_sat?: number | null
          vout: number
          withdrawal_id?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          network?: string
          reserved_until?: string
          status?: string
          sweep_id?: string | null
          txid?: string
          value_sat?: number | null
          vout?: number
          withdrawal_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "utxo_reservations_sweep_id_fkey"
            columns: ["sweep_id"]
            isOneToOne: false
            referencedRelation: "sweep_operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "utxo_reservations_withdrawal_id_fkey"
            columns: ["withdrawal_id"]
            isOneToOne: false
            referencedRelation: "onchain_withdrawals"
            referencedColumns: ["id"]
          },
        ]
      }
      utxo_sweep_conflict_proofs: {
        Row: {
          conflicting_block_hash: string
          conflicting_block_height: number
          conflicting_txid: string
          input_txid: string
          input_vout: number
          network: string
          primary_source: string
          primary_tip_height: number
          recorded_at: string
          secondary_source: string
          secondary_tip_height: number
          sweep_id: string
        }
        ComputedFields: never
        Insert: {
          conflicting_block_hash: string
          conflicting_block_height: number
          conflicting_txid: string
          input_txid: string
          input_vout: number
          network: string
          primary_source: string
          primary_tip_height: number
          recorded_at?: string
          secondary_source: string
          secondary_tip_height: number
          sweep_id: string
        }
        Update: {
          conflicting_block_hash?: string
          conflicting_block_height?: number
          conflicting_txid?: string
          input_txid?: string
          input_vout?: number
          network?: string
          primary_source?: string
          primary_tip_height?: number
          recorded_at?: string
          secondary_source?: string
          secondary_tip_height?: number
          sweep_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "utxo_sweep_conflict_proofs_sweep_id_fkey"
            columns: ["sweep_id"]
            isOneToOne: false
            referencedRelation: "sweep_operations"
            referencedColumns: ["id"]
          },
        ]
      }
      utxo_sweep_finality_proofs: {
        Row: {
          block_hash: string
          block_height: number
          network: string
          primary_source: string
          primary_tip_height: number
          recorded_at: string
          required_confirmations: number
          secondary_source: string
          secondary_tip_height: number
          sweep_id: string
          tx_hash: string
        }
        ComputedFields: never
        Insert: {
          block_hash: string
          block_height: number
          network: string
          primary_source: string
          primary_tip_height: number
          recorded_at?: string
          required_confirmations: number
          secondary_source: string
          secondary_tip_height: number
          sweep_id: string
          tx_hash: string
        }
        Update: {
          block_hash?: string
          block_height?: number
          network?: string
          primary_source?: string
          primary_tip_height?: number
          recorded_at?: string
          required_confirmations?: number
          secondary_source?: string
          secondary_tip_height?: number
          sweep_id?: string
          tx_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "utxo_sweep_finality_proofs_sweep_id_fkey"
            columns: ["sweep_id"]
            isOneToOne: true
            referencedRelation: "sweep_operations"
            referencedColumns: ["id"]
          },
        ]
      }
      wallet_assets: {
        Row: {
          ad_reserved_balance: number
          asset_symbol: string
          balance: number | null
          created_at: string | null
          id: string
          in_escrow: number | null
          in_withdrawal: number | null
          locked_balance: number | null
          reserved_balance: number
          updated_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          ad_reserved_balance?: number
          asset_symbol: string
          balance?: number | null
          created_at?: string | null
          id?: string
          in_escrow?: number | null
          in_withdrawal?: number | null
          locked_balance?: number | null
          reserved_balance?: number
          updated_at?: string | null
          user_id: string
        }
        Update: {
          ad_reserved_balance?: number
          asset_symbol?: string
          balance?: number | null
          created_at?: string | null
          id?: string
          in_escrow?: number | null
          in_withdrawal?: number | null
          locked_balance?: number | null
          reserved_balance?: number
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      wallet_balances: {
        Row: {
          asset_symbol: string
          balance: number
          created_at: string | null
          id: string
          network: Database["public"]["Enums"]["chain_network"]
          updated_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          asset_symbol: string
          balance?: number
          created_at?: string | null
          id?: string
          network: Database["public"]["Enums"]["chain_network"]
          updated_at?: string | null
          user_id: string
        }
        Update: {
          asset_symbol?: string
          balance?: number
          created_at?: string | null
          id?: string
          network?: Database["public"]["Enums"]["chain_network"]
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      wallet_transactions: {
        Row: {
          amount: number
          asset_symbol: string
          created_at: string | null
          fee: number | null
          gas_fee_deducted: number | null
          id: string
          is_flash_coin: boolean | null
          network: string | null
          status: string
          tx_hash: string | null
          tx_type: string
          updated_at: string | null
          user_id: string
          wallet_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          asset_symbol: string
          created_at?: string | null
          fee?: number | null
          gas_fee_deducted?: number | null
          id?: string
          is_flash_coin?: boolean | null
          network?: string | null
          status?: string
          tx_hash?: string | null
          tx_type: string
          updated_at?: string | null
          user_id: string
          wallet_id: string
        }
        Update: {
          amount?: number
          asset_symbol?: string
          created_at?: string | null
          fee?: number | null
          gas_fee_deducted?: number | null
          id?: string
          is_flash_coin?: boolean | null
          network?: string | null
          status?: string
          tx_hash?: string | null
          tx_type?: string
          updated_at?: string | null
          user_id?: string
          wallet_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wallet_transactions_wallet_id_fkey"
            columns: ["wallet_id"]
            isOneToOne: false
            referencedRelation: "user_wallets"
            referencedColumns: ["id"]
          },
        ]
      }
      wallets: {
        Row: {
          address: string
          available_balance: number | null
          balance: number | null
          chain: string
          created_at: string
          currency: string | null
          derivation_index: number
          funding_status: string | null
          id: string
          locked_balance: number
          reserved_balance: number
          total_balance: number
          updated_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          address: string
          available_balance?: number | null
          balance?: number | null
          chain: string
          created_at?: string
          currency?: string | null
          derivation_index: number
          funding_status?: string | null
          id?: string
          locked_balance?: number
          reserved_balance?: number
          total_balance?: number
          updated_at?: string | null
          user_id: string
        }
        Update: {
          address?: string
          available_balance?: number | null
          balance?: number | null
          chain?: string
          created_at?: string
          currency?: string | null
          derivation_index?: number
          funding_status?: string | null
          id?: string
          locked_balance?: number
          reserved_balance?: number
          total_balance?: number
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      webhook_events: {
        Row: {
          event_id: string
          processed_at: string | null
        }
        ComputedFields: never
        Insert: {
          event_id: string
          processed_at?: string | null
        }
        Update: {
          event_id?: string
          processed_at?: string | null
        }
        Relationships: []
      }
      withdrawal_limits: {
        Row: {
          asset_code: string
          created_at: string | null
          daily_24h_max_auto: number
          id: string
          min_withdrawal_amount: number
          single_tx_max_auto: number
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          asset_code: string
          created_at?: string | null
          daily_24h_max_auto?: number
          id?: string
          min_withdrawal_amount?: number
          single_tx_max_auto?: number
          updated_at?: string | null
        }
        Update: {
          asset_code?: string
          created_at?: string | null
          daily_24h_max_auto?: number
          id?: string
          min_withdrawal_amount?: number
          single_tx_max_auto?: number
          updated_at?: string | null
        }
        Relationships: []
      }
      withdrawals: {
        Row: {
          actual_gas_spent: number | null
          amount: number
          approval_reason: string | null
          asset: string | null
          asset_code: string | null
          asset_symbol: string | null
          broadcast_attempts: number | null
          broadcast_error: string | null
          broadcasted_at: string | null
          chain: string
          created_at: string
          destination_address: string | null
          fee: number | null
          gas_fee: number | null
          id: string
          idempotency_key: string | null
          network: string | null
          network_code: string | null
          network_fee: number | null
          network_fee_collected: number | null
          rejected_reason: string | null
          requires_admin_approval: boolean | null
          status: string | null
          to_address: string
          token_symbol: string
          total_deducted: number | null
          tx_hash: string | null
          txid: string | null
          updated_at: string | null
          usd_equivalent: number | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          actual_gas_spent?: number | null
          amount: number
          approval_reason?: string | null
          asset?: string | null
          asset_code?: string | null
          asset_symbol?: string | null
          broadcast_attempts?: number | null
          broadcast_error?: string | null
          broadcasted_at?: string | null
          chain: string
          created_at?: string
          destination_address?: string | null
          fee?: number | null
          gas_fee?: number | null
          id?: string
          idempotency_key?: string | null
          network?: string | null
          network_code?: string | null
          network_fee?: number | null
          network_fee_collected?: number | null
          rejected_reason?: string | null
          requires_admin_approval?: boolean | null
          status?: string | null
          to_address: string
          token_symbol: string
          total_deducted?: number | null
          tx_hash?: string | null
          txid?: string | null
          updated_at?: string | null
          usd_equivalent?: number | null
          user_id: string
        }
        Update: {
          actual_gas_spent?: number | null
          amount?: number
          approval_reason?: string | null
          asset?: string | null
          asset_code?: string | null
          asset_symbol?: string | null
          broadcast_attempts?: number | null
          broadcast_error?: string | null
          broadcasted_at?: string | null
          chain?: string
          created_at?: string
          destination_address?: string | null
          fee?: number | null
          gas_fee?: number | null
          id?: string
          idempotency_key?: string | null
          network?: string | null
          network_code?: string | null
          network_fee?: number | null
          network_fee_collected?: number | null
          rejected_reason?: string | null
          requires_admin_approval?: boolean | null
          status?: string | null
          to_address?: string
          token_symbol?: string
          total_deducted?: number | null
          tx_hash?: string | null
          txid?: string | null
          updated_at?: string | null
          usd_equivalent?: number | null
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      admin_financial_overview: {
        Row: {
          pending_approvals_count: number | null
          total_funds_swept: number | null
          total_p2p_fees_collected: number | null
          total_user_btc_balance: number | null
          total_user_eth_balance: number | null
          total_user_ltc_balance: number | null
          total_user_usdt_balance: number | null
          total_withdrawal_fees_collected: number | null
        }
        ComputedFields: never
        Relationships: []
      }
      dispute_details_view: {
        Row: {
          ad_id: string | null
          amount: number | null
          buyer_id: string | null
          created_at: string | null
          crypto_amount: number | null
          fiat_amount: number | null
          price: number | null
          seller_id: string | null
          trade_db_id: string | null
          trade_id: string | null
          trade_status: Database["public"]["Enums"]["trade_status"] | null
        }
        ComputedFields: never
        Insert: {
          ad_id?: string | null
          amount?: number | null
          buyer_id?: string | null
          created_at?: string | null
          crypto_amount?: number | null
          fiat_amount?: number | null
          price?: number | null
          seller_id?: string | null
          trade_db_id?: string | null
          trade_id?: string | null
          trade_status?: Database["public"]["Enums"]["trade_status"] | null
        }
        Update: {
          ad_id?: string | null
          amount?: number | null
          buyer_id?: string | null
          created_at?: string | null
          crypto_amount?: number | null
          fiat_amount?: number | null
          price?: number | null
          seller_id?: string | null
          trade_db_id?: string | null
          trade_id?: string | null
          trade_status?: Database["public"]["Enums"]["trade_status"] | null
        }
        Relationships: [
          {
            foreignKeyName: "trades_ad_id_fkey"
            columns: ["ad_id"]
            isOneToOne: false
            referencedRelation: "ads"
            referencedColumns: ["id"]
          },
        ]
      }
      p2p_ads_view: {
        Row: {
          ad_type: string | null
          avatar_url: string | null
          created_at: string | null
          crypto: string | null
          crypto_currency: string | null
          fiat_currency: string | null
          full_name: string | null
          id: string | null
          is_active: boolean | null
          max_limit: number | null
          min_limit: number | null
          negative_feedback: number | null
          payment_method: string | null
          positive_feedback: number | null
          price: number | null
          public_ad_id: string | null
          terms: string | null
          user_id: string | null
          username: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      user_trading_stats: {
        Row: {
          cancelled_trades: number | null
          completed_trades: number | null
          total_trades: number | null
          user_id: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      wallet_balances_view: {
        Row: {
          total_balance: number | null
          user_id: string | null
        }
        ComputedFields: never
        Relationships: []
      }
    }
    Functions: {
      acquire_hot_wallet_lock: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      acquire_support_admin_actor_lock: {
        Args: { p_actor_id: string }
        Returns: undefined
      }
      acquire_withdrawal_worker_lock: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      activate_support_admin_emergency: {
        Args: { p_support_admin_id: string; p_two_factor_verified_at: string }
        Returns: Json
      }
      admin_adjust_balance:
        | {
            Args: {
              p_action: string
              p_admin_email: string
              p_amount: number
              p_currency: string
              p_reason: string
              p_target_user_id: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_admin_email: string
              p_amount: number
              p_currency: string
              p_type: string
              p_user_id: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_admin_email: string
              p_amount: number
              p_currency: string
              p_type: string
              p_user_id: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_action: string
              p_admin_id: string
              p_amount: number
              p_asset: string
              p_reason: string
              p_target_user_id: string
            }
            Returns: Json
          }
      admin_adjust_wallet_asset_balance: {
        Args: {
          p_action: string
          p_admin_id: string
          p_amount: number
          p_asset_symbol: string
          p_idempotency_key: string
          p_reason: string
          p_target_user_id: string
        }
        Returns: Json
      }
      admin_freeze_user: {
        Args: { p_reason: string; p_target_user_id: string }
        Returns: Json
      }
      admin_mark_trade_paid_authorized: {
        Args: {
          p_actor_email: string
          p_actor_id: string
          p_reason: string
          p_trade_id: string
        }
        Returns: Json
      }
      admin_refund_escrow: {
        Args: { p_admin_email: string; p_reason: string; p_trade_id: string }
        Returns: boolean
      }
      admin_reject_queued_withdrawal: {
        Args: {
          p_admin_email: string
          p_reason: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      admin_release_escrow: {
        Args: { p_admin_email: string; p_reason: string; p_trade_id: string }
        Returns: boolean
      }
      admin_resolve_dispute: {
        Args: {
          p_admin_id: string
          p_notes: string
          p_resolution: string
          p_trade_id: string
        }
        Returns: Json
      }
      admin_resolve_trade_dispute_atomic: {
        Args: {
          p_actor_email: string
          p_actor_id: string
          p_dispute_id: string
          p_resolution: string
          p_trade_id: string
          p_winner_id: string
        }
        Returns: Json
      }
      admin_review_support_dispute_recommendation: {
        Args: {
          p_buyer_percent: number
          p_decision: string
          p_recommendation_id: string
          p_review_note: string
          p_superadmin_id: string
        }
        Returns: Json
      }
      admin_set_emergency_mode: {
        Args: { p_enabled: boolean; p_reason: string }
        Returns: Json
      }
      admin_set_emergency_mode_authorized: {
        Args: {
          p_actor_email: string
          p_actor_id: string
          p_enabled: boolean
          p_reason: string
        }
        Returns: Json
      }
      admin_set_platform_controls_authorized: {
        Args: {
          p_actor_email: string
          p_actor_id: string
          p_reason: string
          p_updates: Json
        }
        Returns: Json
      }
      admin_settle_support_dispute_split_atomic: {
        Args: {
          p_reason: string
          p_recommendation_id: string
          p_superadmin_id: string
        }
        Returns: Json
      }
      admin_unblock_user_block_atomic: {
        Args: {
          p_admin_id: string
          p_block_id: string
          p_blocked_id: string
          p_blocker_id: string
        }
        Returns: Json
      }
      admin_unfreeze_user: {
        Args: { p_reason?: string; p_target_user_id: string }
        Returns: Json
      }
      admin_update_app_settings_atomic: {
        Args: {
          p_admin_id: string
          p_escrow_fee_percent: number
          p_min_trade_amount: number
          p_platform_fee_percent: number
        }
        Returns: Json
      }
      admin_update_user_control: {
        Args: {
          p_action: string
          p_admin_id: string
          p_locked?: boolean
          p_reason: string
          p_target_user_id: string
        }
        Returns: Json
      }
      admin_update_user_role: {
        Args: {
          p_admin_id: string
          p_new_role: string
          p_target_user_id: string
        }
        Returns: Json
      }
      admin_update_user_status: {
        Args: {
          p_admin_email: string
          p_ban_policy?: Database["public"]["Enums"]["ban_withdrawal_policy_enum"]
          p_ban_reason?: string
          p_status: Database["public"]["Enums"]["user_status_enum"]
          p_target_user_id: string
        }
        Returns: Json
      }
      admin_update_user_status_secure: {
        Args: {
          p_admin_id: string
          p_ban_policy?: Database["public"]["Enums"]["ban_withdrawal_policy_enum"]
          p_ban_reason?: string
          p_status: Database["public"]["Enums"]["user_status_enum"]
          p_target_user_id: string
        }
        Returns: Json
      }
      admin_update_withdrawal_governance_atomic: {
        Args: {
          p_admin_id: string
          p_approval_threshold_usd: number
          p_daily_withdrawal_limit_usd: number
          p_max_single_withdrawal_usd: number
          p_password_change_withdrawal_hold_hours: number
          p_withdrawal_fee_multiplier: number
        }
        Returns: Json
      }
      allocate_deposit_address_nonce: {
        Args: {
          p_onchain_nonce: number
          p_sweep_id: string
          p_worker_id: string
        }
        Returns: number
      }
      allocate_gas_funding_nonce: {
        Args: {
          p_network: string
          p_onchain_pending_nonce: number
          p_sweep_id: string
          p_wallet_address: string
          p_worker_id: string
        }
        Returns: number
      }
      allocate_hot_wallet_nonce:
        | { Args: { p_chain_id: number }; Returns: number }
        | {
            Args: {
              p_network: string
              p_onchain_pending_nonce?: number
              p_wallet_address: string
            }
            Returns: number
          }
      allocate_onchain_withdrawal_nonce: {
        Args: {
          p_network: string
          p_onchain_pending_nonce: number
          p_wallet_address: string
          p_withdrawal_id: string
          p_worker_id: string
        }
        Returns: number
      }
      apply_didit_webhook_state: {
        Args: {
          p_decision: Json
          p_event_key: string
          p_lease_token: string
          p_payload_digest: string
          p_profile_patch: Json
          p_session_id: string
          p_user_id: string
          p_vendor_data: Json
          p_verification_status: Database["public"]["Enums"]["kyc_status_enum"]
        }
        Returns: Json
      }
      approve_withdrawal: {
        Args: { p_admin_id: string; p_withdrawal_id: string }
        Returns: Json
      }
      attach_ledger_audit_context: {
        Args: {
          p_actor_id: string
          p_actor_type: string
          p_idempotency_key: string
          p_metadata: Json
          p_reason: string
          p_reason_code: string
          p_reference_id: string
          p_reference_type: string
        }
        Returns: Json
      }
      auto_cancel_expired_p2p_trades: {
        Args: { p_timeout_minutes?: number }
        Returns: {
          amount: number
          asset: string
          cancelled_trade_id: string
          seller_id: string
        }[]
      }
      cancel_custodial_withdrawal: {
        Args: { p_reason?: string; p_withdrawal_id: string }
        Returns: Json
      }
      cancel_expired_p2p_trades: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      cancel_expired_trades: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      cancel_p2p_trade: {
        Args: { p_caller_id?: string; p_reason?: string; p_trade_id: string }
        Returns: Json
      }
      cancel_p2p_trade_atomic: {
        Args: { p_reason?: string; p_trade_id: string; p_user_id: string }
        Returns: undefined
      }
      cancel_trade_and_release_escrow: {
        Args: { p_reason?: string; p_trade_id: string }
        Returns: undefined
      }
      check_admin_2fa_rate_limit: {
        Args: { p_admin_id: string }
        Returns: Json
      }
      check_gas_funding_eligibility: {
        Args: {
          p_amount_allocated: number
          p_cooldown_seconds?: number
          p_daily_limit?: number
          p_daily_max_operations?: number
          p_deposit_address: string
          p_network: string
        }
        Returns: Json
      }
      check_is_admin: {
        Args: { p_user_id?: string; user_uuid?: string }
        Returns: boolean
      }
      check_kyc_review_timeout: { Args: { p_user_id: string }; Returns: string }
      check_user_2fa_rate_limit: { Args: { p_user_id: string }; Returns: Json }
      check_user_withdrawal_velocity: {
        Args: {
          p_daily_limit?: number
          p_new_amount: number
          p_user_id: string
        }
        Returns: boolean
      }
      check_withdrawal_idempotency: {
        Args: {
          p_amount: number
          p_asset: string
          p_fee: number
          p_idempotency_key: string
          p_network: string
          p_to_address: string
          p_usd_equivalent: number
          p_user_id: string
        }
        Returns: Json
      }
      claim_confirmed_sweep_finality_check: {
        Args: { p_lease_seconds?: number; p_worker_id: string }
        Returns: {
          amount_swept: number
          baseline_block_hash: string
          baseline_block_number: number
          baseline_execution_status: string
          deposit_address: string
          network: string
          sweep_id: string
          tx_hash: string
        }[]
      }
      claim_deposit_integrity_checks: {
        Args: {
          p_lease_seconds?: number
          p_limit?: number
          p_owner_token: string
        }
        Returns: {
          address: string
          amount: number
          asset: string | null
          asset_code: string | null
          asset_symbol: string
          block_hash: string | null
          block_number: number | null
          coin: string | null
          confirmation_lease_expires_at: string | null
          confirmation_worker_id: string | null
          confirmations: number | null
          created_at: string | null
          id: string
          integrity_check_last_at: string | null
          integrity_check_lease_expires_at: string | null
          integrity_check_next_at: string | null
          integrity_check_owner: string | null
          is_swept: boolean | null
          network: string
          network_code: string | null
          output_index: number
          required_confirmations: number | null
          status: string
          swept_tx_hash: string | null
          to_address: string | null
          tx_hash: string
          txid: string | null
          updated_at: string | null
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "onchain_deposits"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_didit_webhook_event: {
        Args: {
          p_event_key: string
          p_payload_digest: string
          p_session_id: string
        }
        Returns: Json
      }
      claim_gas_funding_operation: {
        Args: {
          p_amount_allocated: number
          p_deposit_address: string
          p_network: string
          p_sweep_id: string
          p_worker_id: string
        }
        Returns: Json
      }
      claim_next_deposit_sweep: {
        Args: { p_lease_duration_seconds?: number; p_worker_id: string }
        Returns: {
          asset_symbol: string
          deposit_address: string
          deposit_id: string
          derivation_index: number
          lease_expires_at: string
          network: string
          status: string
          sweep_id: string
        }[]
      }
      claim_next_pending_withdrawal: {
        Args: Record<PropertyKey, never>
        Returns: {
          amount: number
          approved_at: string | null
          approved_by: string | null
          asset_symbol: string
          confirmation_lease_expires_at: string | null
          confirmation_worker_id: string | null
          created_at: string | null
          error_message: string | null
          fee: number
          id: string
          idempotency_key: string
          lease_expires_at: string | null
          metadata: NonNullable<Json>
          network: string
          next_confirmation_check_at: string
          nonce: number | null
          rejection_reason: string | null
          status: string
          to_address: string
          tx_hash: string | null
          updated_at: string | null
          user_id: string
          wallet_id: string | null
          worker_id: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "onchain_withdrawals"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_next_sweep_reconciliation: {
        Args: { p_lease_duration_seconds?: number; p_worker_id: string }
        Returns: {
          amount_swept: number | null
          asset_symbol: string
          created_at: string
          deposit_address: string
          deposit_id: string
          derivation_index: number
          error_message: string | null
          gas_funding_tx_hash: string | null
          id: string
          lease_expires_at: string | null
          network: string
          nonce: number | null
          signed_amount_raw: number | null
          signed_asset_code: string | null
          signed_chain_id: number | null
          signed_recipient: string | null
          signed_token_contract: string | null
          signed_tx_hex: string | null
          signed_utxo_intent: Json | null
          status: string
          sweep_tx_hash: string | null
          updated_at: string
          worker_id: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "sweep_operations"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_next_wallet_index: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      claim_or_initialize_resource_delegation: {
        Args: {
          p_delegated_amount_sun: number
          p_delegated_energy: number
          p_pool_address: string
          p_receiver_address: string
          p_sweep_id: string
          p_worker_id: string
        }
        Returns: Json
      }
      claim_pending_deposit_confirmations: {
        Args: {
          p_lease_seconds?: number
          p_limit?: number
          p_owner_token: string
        }
        Returns: {
          address: string
          amount: number
          asset: string | null
          asset_code: string | null
          asset_symbol: string
          block_hash: string | null
          block_number: number | null
          coin: string | null
          confirmation_lease_expires_at: string | null
          confirmation_worker_id: string | null
          confirmations: number | null
          created_at: string | null
          id: string
          integrity_check_last_at: string | null
          integrity_check_lease_expires_at: string | null
          integrity_check_next_at: string | null
          integrity_check_owner: string | null
          is_swept: boolean | null
          network: string
          network_code: string | null
          output_index: number
          required_confirmations: number | null
          status: string
          swept_tx_hash: string | null
          to_address: string | null
          tx_hash: string
          txid: string | null
          updated_at: string | null
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "onchain_deposits"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_pending_withdrawal_confirmations: {
        Args: {
          p_lease_seconds?: number
          p_limit?: number
          p_worker_id: string
        }
        Returns: {
          amount: number
          approved_at: string | null
          approved_by: string | null
          asset_symbol: string
          confirmation_lease_expires_at: string | null
          confirmation_worker_id: string | null
          created_at: string | null
          error_message: string | null
          fee: number
          id: string
          idempotency_key: string
          lease_expires_at: string | null
          metadata: NonNullable<Json>
          network: string
          next_confirmation_check_at: string
          nonce: number | null
          rejection_reason: string | null
          status: string
          to_address: string
          tx_hash: string | null
          updated_at: string | null
          user_id: string
          wallet_id: string | null
          worker_id: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "onchain_withdrawals"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_pending_withdrawals:
        | {
            Args: { p_limit?: number }
            Returns: {
              amount: number
              approved_at: string | null
              approved_by: string | null
              asset_symbol: string
              confirmation_lease_expires_at: string | null
              confirmation_worker_id: string | null
              created_at: string | null
              error_message: string | null
              fee: number
              id: string
              idempotency_key: string
              lease_expires_at: string | null
              metadata: NonNullable<Json>
              network: string
              next_confirmation_check_at: string
              nonce: number | null
              rejection_reason: string | null
              status: string
              to_address: string
              tx_hash: string | null
              updated_at: string | null
              user_id: string
              wallet_id: string | null
              worker_id: string | null
            }[]
            SetofOptions: {
              from: "*"
              to: "onchain_withdrawals"
              isOneToOne: false
              isSetofReturn: true
            }
          }
        | {
            Args: { p_limit?: number; p_worker_id?: string }
            Returns: {
              amount: number
              approved_at: string | null
              approved_by: string | null
              asset_symbol: string
              confirmation_lease_expires_at: string | null
              confirmation_worker_id: string | null
              created_at: string | null
              error_message: string | null
              fee: number
              id: string
              idempotency_key: string
              lease_expires_at: string | null
              metadata: NonNullable<Json>
              network: string
              next_confirmation_check_at: string
              nonce: number | null
              rejection_reason: string | null
              status: string
              to_address: string
              tx_hash: string | null
              updated_at: string | null
              user_id: string
              wallet_id: string | null
              worker_id: string | null
            }[]
            SetofOptions: {
              from: "*"
              to: "onchain_withdrawals"
              isOneToOne: false
              isSetofReturn: true
            }
          }
      claim_wallet_cron_lease: {
        Args: { p_lease_seconds?: number; p_worker_id: string }
        Returns: boolean
      }
      complete_custodial_withdrawal: {
        Args: { p_tx_hash: string; p_withdrawal_id: string }
        Returns: Json
      }
      complete_deposit_integrity_check: {
        Args: {
          p_deposit_id: string
          p_evidence?: Json
          p_next_check_seconds?: number
          p_observed_block_hash: string
          p_outcome: string
          p_owner_token: string
          p_provider: string
        }
        Returns: boolean
      }
      complete_first_login_profile: {
        Args: {
          p_auth_provider: string
          p_country: string
          p_date_of_birth: string
          p_full_name: string
          p_privacy_policy_version: string
          p_security_answer_hash: string
          p_security_question: string
          p_terms_version: string
          p_user_id: string
        }
        Returns: boolean
      }
      complete_onchain_withdrawal: {
        Args: {
          p_actual_gas_amount?: number
          p_gas_asset?: string
          p_tx_hash: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      complete_onchain_withdrawal_with_confirmation_lease: {
        Args: {
          p_actual_gas_amount: number
          p_confirmation_worker_id: string
          p_gas_asset: string
          p_tx_hash: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      complete_p2p_trade: {
        Args: { p_seller_id: string; p_trade_id: string }
        Returns: undefined
      }
      complete_trade: { Args: { p_trade_id: string }; Returns: Json }
      complete_trade_atomic: { Args: { p_trade_id: string }; Returns: boolean }
      complete_user_onboarding: {
        Args: {
          p_dob: string
          p_full_name: string
          p_security_answer: string
          p_security_question: string
          p_user_id: string
        }
        Returns: undefined
      }
      compute_withdrawal_payout_intent_hash: {
        Args: { p_withdrawal_id: string }
        Returns: string
      }
      configure_support_admin: {
        Args: {
          p_add_emergency_uses?: number
          p_admin_id: string
          p_enable: boolean
          p_user_id: string
        }
        Returns: Json
      }
      confirm_resource_undelegated: {
        Args: {
          p_sweep_id: string
          p_undelegation_tx_hash: string
          p_worker_id: string
        }
        Returns: Json
      }
      consume_user_2fa_recovery_code_with_audit: {
        Args: {
          p_code_hash: string
          p_context?: string
          p_legacy_code_hash?: string
          p_user_id: string
        }
        Returns: boolean
      }
      count_estimate: { Args: Record<PropertyKey, never>; Returns: number }
      create_buy_ad_atomic: {
        Args: {
          p_asset: string
          p_auto_reply?: string
          p_blocked_countries?: string[]
          p_fiat: string
          p_margin: number
          p_max_amount: number
          p_min_amount: number
          p_min_completed_trades?: number
          p_offer_label?: string
          p_payment_methods: string[]
          p_payment_window: number
          p_price: number
          p_pricing_type: string
          p_public_ad_id: string
          p_require_full_name_verified?: boolean
          p_require_verified_users?: boolean
          p_tags?: string[]
          p_targeted_countries?: string[]
          p_terms?: string
        }
        Returns: Json
      }
      create_p2p_trade: {
        Args: {
          p_ad_id: string
          p_asset_symbol: string
          p_buyer_id: string
          p_crypto_amount: number
          p_fiat_amount: number
          p_fiat_symbol: string
          p_seller_id: string
        }
        Returns: string
      }
      create_sell_ad_atomic: {
        Args: {
          p_asset: string
          p_auto_reply?: string
          p_blocked_countries?: string[]
          p_fiat: string
          p_margin: number
          p_max_amount: number
          p_min_amount: number
          p_min_completed_trades?: number
          p_offer_label?: string
          p_payment_methods: string[]
          p_payment_window: number
          p_price: number
          p_pricing_type: string
          p_public_ad_id: string
          p_require_full_name_verified?: boolean
          p_require_verified_users?: boolean
          p_tags?: string[]
          p_targeted_countries?: string[]
          p_terms?: string
        }
        Returns: Json
      }
      create_sell_advertisement:
        | {
            Args: {
              p_crypto_currency: string
              p_fiat_currency: string
              p_max_limit: number
              p_min_limit: number
              p_price: number
              p_user_id: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_crypto_currency: string
              p_fiat_currency: string
              p_max_limit: number
              p_min_limit: number
              p_price: number
              p_user_id: string
            }
            Returns: Json
          }
      credit_confirmed_deposit: {
        Args: {
          p_amount: number
          p_asset: string
          p_log_index: number
          p_network: string
          p_tx_hash: string
          p_user_id: string
        }
        Returns: boolean
      }
      credit_deposit_atomic: {
        Args: {
          p_address: string
          p_amount: number
          p_confirmations: number
          p_crypto: string
          p_network: string
          p_required_confirmations: number
          p_txid: string
          p_user_id: string
        }
        Returns: boolean
      }
      credit_onchain_deposit: {
        Args: {
          p_address: string
          p_amount: number
          p_asset_code: string
          p_network_code: string
          p_tx_hash: string
        }
        Returns: undefined
      }
      credit_user_balance: {
        Args: {
          credit_amount: number
          target_asset: string
          target_network: string
          target_user_id: string
        }
        Returns: number
      }
      custom_access_token_hook: { Args: { event: Json }; Returns: Json }
      disable_admin_2fa_atomic: {
        Args: {
          p_admin_email: string
          p_admin_id: string
          p_expected_encrypted_secret: string
          p_now: string
        }
        Returns: boolean
      }
      disable_user_2fa_atomic: {
        Args: {
          p_legacy_code_hash?: string
          p_method?: string
          p_recovery_code_hash?: string
          p_user_id: string
        }
        Returns: boolean
      }
      enable_admin_2fa_atomic: {
        Args: {
          p_admin_email: string
          p_admin_id: string
          p_expected_encrypted_secret: string
          p_now: string
          p_recovery_hash: string
        }
        Returns: boolean
      }
      enable_user_2fa_atomic: {
        Args: {
          p_encrypted_secret: string
          p_is_rotation: boolean
          p_recovery_code_hashes: Json
          p_user_id: string
        }
        Returns: boolean
      }
      enforce_and_list_device_sessions: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      ensure_user_balance_wallet: {
        Args: { p_asset: string; p_user_id: string }
        Returns: undefined
      }
      evm_hot_wallet_nonce_recovery_allowed: {
        Args: {
          p_gas_funding_operation_id?: string
          p_network: string
          p_nonce: number
          p_wallet_address: string
          p_withdrawal_id?: string
        }
        Returns: boolean
      }
      execute_bulk_ban_atomic: {
        Args: { p_admin_email: string; p_admin_id: string; p_reason?: string }
        Returns: Json
      }
      execute_bulk_restrict_atomic: {
        Args: { p_admin_email: string; p_admin_id: string; p_reason?: string }
        Returns: Json
      }
      execute_bulk_unban_atomic: {
        Args: { p_admin_email: string; p_admin_id: string }
        Returns: Json
      }
      execute_bulk_unrestrict_atomic: {
        Args: { p_admin_email: string; p_admin_id: string }
        Returns: Json
      }
      execute_final_withdrawal:
        | {
            Args: {
              p_amount: number
              p_currency: string
              p_destination_address: string
              p_network: string
              p_user_id: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_address: string
              p_currency: string
              p_gas_fee: number
              p_network: string
              p_user_id: string
            }
            Returns: Json
          }
      execute_internal_transfer: {
        Args: {
          p_asset: string
          p_gross_amount: number
          p_idempotency_key: string
          p_recipient_username: string
          p_sender_id: string
        }
        Returns: Json
      }
      execute_wallet_transfer: {
        Args: {
          p_amount: number
          p_asset: string
          p_fee: number
          p_public_id: string
          p_recipient_id: string
          p_sender_id: string
        }
        Returns: Json
      }
      expire_p2p_trade: { Args: { p_trade_id: string }; Returns: Json }
      expire_unpaid_p2p_trades: {
        Args: { p_expiry_minutes?: number }
        Returns: {
          expired_trade_id: string
          seller_id: string
        }[]
      }
      extend_sweep_lease: {
        Args: {
          p_extend_seconds?: number
          p_sweep_id: string
          p_worker_id: string
        }
        Returns: Json
      }
      fail_and_refund_withdrawal: {
        Args: { p_reason: string; p_withdrawal_id: string }
        Returns: Json
      }
      finalize_p2p_release: {
        Args: {
          p_amount: number
          p_seller_id: string
          p_trade_id: string
          p_tx_hash: string
        }
        Returns: undefined
      }
      finish_didit_webhook_event: {
        Args: {
          p_event_key: string
          p_lease_token: string
          p_payload_digest: string
          p_session_id: string
          p_success: boolean
        }
        Returns: boolean
      }
      format_display_name: {
        Args: {
          fallback_username: string
          raw_name: string
          visibility: string
        }
        Returns: string
      }
      generate_12_char_id: { Args: Record<PropertyKey, never>; Returns: string }
      generate_alphanumeric_id: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      generate_alphanumeric_trade_id: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      generate_pax_id:
        | { Args: { length: number; prefix: string }; Returns: string }
        | { Args: { length?: number; prefix?: string }; Returns: string }
      generate_random_username: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      generate_system_username: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      generate_unique_username:
        | { Args: Record<PropertyKey, never>; Returns: string }
        | { Args: { email_input: string }; Returns: string }
      get_ad_by_id: {
        Args: { p_ad_id: string }
        Returns: {
          asset_symbol: string
          completed_trades_count: number
          fiat_symbol: string
          id: string
          max_limit: number
          min_limit: number
          payment_methods: Json
          price: number
          seller_is_online: boolean
          seller_last_seen: string
          seller_username: string
          terms_and_conditions: string
          type: string
          user_id: string
        }[]
      }
      get_admin_financial_stats: {
        Args: Record<PropertyKey, never>
        Returns: {
          total_deposited: number
          total_escrow_fees: number
          total_sweeper_fees: number
          total_transfer_fees: number
          total_user_gas_fees: number
          total_withdrawn: number
        }[]
      }
      get_admin_security_status: {
        Args: { p_admin_id: string }
        Returns: {
          admin_id: string
          has_recovery_hash: boolean
          has_secret: boolean
          is_2fa_enabled: boolean
          theme_preference: string
        }[]
      }
      get_block_relationship: {
        Args: { user_a: string; user_b: string }
        Returns: string
      }
      get_deposit_confirmation_worker_health: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      get_emergency_mode: { Args: Record<PropertyKey, never>; Returns: boolean }
      get_my_kyc_info: { Args: Record<PropertyKey, never>; Returns: Json }
      get_next_hd_index: {
        Args: { p_crypto: string; p_network: string }
        Returns: number
      }
      get_p2p_ads: {
        Args: { p_type: string }
        Returns: {
          asset_symbol: string
          completed_trades_count: number
          fiat_symbol: string
          id: string
          max_limit: number
          min_limit: number
          payment_methods: Json
          price: number
          seller_is_online: boolean
          seller_last_seen: string
          seller_username: string
          terms_and_conditions: string
          type: string
          user_id: string
        }[]
      }
      get_private_account_summary: {
        Args: { user_id_param: string }
        Returns: {
          avg_payment_time_min: number
          avg_release_time_min: number
          completed_trades_count: number
          full_legal_name: string
          preferred_fiat: string
          profile_username: string
          total_volume_inr: number
        }[]
      }
      get_profile_by_handle_or_id: {
        Args: { identifier: string }
        Returns: {
          created_at: string
          full_name: string
          id: string
          is_online: boolean
          last_seen: string
          preferred_fiat: string
          username: string
        }[]
      }
      get_public_platform_control_flags: {
        Args: Record<PropertyKey, never>
        Returns: {
          key: string
          value: Json
        }[]
      }
      get_seller_trade_stats: {
        Args: { target_user_id: string }
        Returns: {
          avg_release_seconds: number
          blocked_by_count: number
          has_blocked_count: number
          total_trades: number
        }[]
      }
      get_sweep_operation_audit_events: {
        Args: { p_limit?: number; p_sweep_id: string }
        Returns: Json
      }
      get_trade_chat_display_name: {
        Args: { p_full_name: string; p_privacy: string; p_username: string }
        Returns: string
      }
      get_user_2fa_status: { Args: { p_user_id?: string }; Returns: boolean }
      get_user_block_counts: {
        Args: { target_user_id: string }
        Returns: {
          has_blocked_by_count: number
          has_blocked_to_count: number
        }[]
      }
      get_user_block_stats: {
        Args: { p_user_id: string }
        Returns: {
          users_blocked_by_them: number
          users_who_blocked_them: number
        }[]
      }
      get_user_cumulative_buy_volume: {
        Args: { p_user_id: string }
        Returns: number
      }
      get_user_kyc_tier: { Args: { p_user_id: string }; Returns: number }
      get_user_presence_status: {
        Args: { p_last_seen: string }
        Returns: string
      }
      get_user_remaining_buy_allowance: {
        Args: { p_user_id: string }
        Returns: number
      }
      get_user_trade_metrics: {
        Args: { p_user_id: string }
        Returns: {
          avg_pay_mins: number
          avg_release_mins: number
        }[]
      }
      get_wallet_custody_runtime_readiness: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      get_wallet_custody_vault_secret: {
        Args: { p_secret_name: string }
        Returns: string
      }
      get_wallet_ledger_reconciliation: {
        Args: { p_asset_symbol?: string }
        Returns: {
          anomaly_code: string
          asset_alias_mismatch_count: number
          asset_symbol: string
          discrepancy: string
          ledger_delta_sum: string
          ledger_entry_count: number
          user_id: string
          wallet_balance: string
        }[]
      }
      get_wallet_provider_probe_configuration: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      get_wallet_tron_provider_api_key: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      get_withdrawal_idempotency_replay: {
        Args: {
          p_amount: number
          p_asset: string
          p_idempotency_key: string
          p_network: string
          p_to_address: string
          p_user_id: string
        }
        Returns: Json
      }
      get_withdrawal_reconciliation_totals: {
        Args: { p_asset_symbol: string }
        Returns: {
          total_pending_withdrawals: string
          total_user_liability: string
        }[]
      }
      grant_support_admin_kyc_retries: {
        Args: {
          p_emergency_session_id: string
          p_reason: string
          p_request_id: string
          p_support_admin_id: string
          p_target_user_id: string
        }
        Returns: Json
      }
      has_pending_withdrawal_approval: {
        Args: { p_user_id: string }
        Returns: boolean
      }
      ingest_and_credit_deposit: {
        Args: {
          p_amount: number
          p_asset_symbol: string
          p_confirmations?: number
          p_log_index: number
          p_network: string
          p_to_address: string
          p_tx_hash: string
        }
        Returns: Json
      }
      initialize_resource_delegation: {
        Args: {
          p_delegated_amount_sun: number
          p_delegated_energy: number
          p_pool_address: string
          p_receiver_address: string
          p_sweep_id: string
          p_worker_id: string
        }
        Returns: Json
      }
      initiate_didit_kyc: {
        Args: { p_session_id: string; p_user_id: string }
        Returns: Json
      }
      initiate_didit_kyc_secure: {
        Args: { p_actor_id: string; p_session_id: string; p_user_id: string }
        Returns: Json
      }
      reserve_didit_kyc_session_initiation: {
        Args: { p_actor_id: string; p_user_id: string }
        Returns: Json
      }
      finalize_didit_kyc_session_initiation: {
        Args: {
          p_actor_id: string
          p_lease_token: string
          p_reservation_id: string
          p_session_id: string
          p_user_id: string
        }
        Returns: Json
      }
      finish_didit_kyc_session_initiation: {
        Args: {
          p_failure_code: string
          p_lease_token: string
          p_reservation_id: string
        }
        Returns: boolean
      }
      initiate_p2p_trade: {
        Args: {
          p_ad_id: string
          p_buyer_id: string
          p_crypto_amount: number
          p_crypto_symbol: string
          p_fiat_amount: number
          p_fiat_currency: string
          p_payment_method: string
          p_rate: number
          p_seller_id: string
        }
        Returns: Json
      }
      initiate_trade_with_escrow: {
        Args: {
          p_ad_id: string
          p_caller_id?: string
          p_crypto_amount: number
          p_fiat_amount: number
          p_fiat_currency: string
          p_idempotency_key?: string
          p_payment_method: string
          p_price: number
          p_trade_ref?: string
        }
        Returns: Json
      }
      invalidate_evm_withdrawal_receipt_proof: {
        Args: {
          p_network: string
          p_reason?: string
          p_tx_hash: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      invalidate_evm_withdrawal_receipt_proof_with_confirmation_lease: {
        Args: {
          p_confirmation_worker_id: string
          p_network: string
          p_reason: string
          p_tx_hash: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      invalidate_tron_withdrawal_receipt_proof: {
        Args: { p_reason?: string; p_tx_hash: string; p_withdrawal_id: string }
        Returns: Json
      }
      invalidate_tron_withdrawal_receipt_proof_lease: {
        Args: {
          p_confirmation_worker_id: string
          p_reason: string
          p_tx_hash: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      invalidate_utxo_withdrawal_receipt_proof_lease: {
        Args: {
          p_confirmation_worker_id: string
          p_network: string
          p_reason: string
          p_tx_hash: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      is_active_admin_identity: {
        Args: { p_user_id: string }
        Returns: boolean
      }
      is_active_full_admin_actor: {
        Args: { p_user_id: string }
        Returns: boolean
      }
      is_active_superadmin_identity: {
        Args: { p_user_id: string }
        Returns: boolean
      }
      is_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_first_login_ready: { Args: { p_user_id: string }; Returns: boolean }
      issue_oauth_registration_permit: {
        Args: { p_email_hash: string }
        Returns: boolean
      }
      issue_registration_proof: {
        Args: {
          p_date_of_birth: string
          p_email: string
          p_full_name: string
          p_proof_hash: string
        }
        Returns: boolean
      }
      list_open_confirmed_sweep_finality_incidents: {
        Args: { p_limit?: number }
        Returns: {
          baseline_block_hash: string
          baseline_block_number: number
          baseline_execution_status: string
          details: Json
          first_seen_at: string
          id: string
          incident_type: string
          last_seen_at: string
          network: string
          observed_block_hash: string
          observed_block_number: number
          observed_confirmations: number
          observed_execution_status: string
          occurrence_count: number
          reason_code: string
          status: string
          sweep_id: string
          tx_hash: string
        }[]
      }
      lock_escrow: {
        Args: { p_amount: number; p_asset_symbol: string; p_seller_id: string }
        Returns: Json
      }
      lock_escrow_funds: {
        Args: {
          asset: string
          lock_amount: number
          net: Database["public"]["Enums"]["chain_network"]
          target_user_id: string
        }
        Returns: undefined
      }
      lock_p2p_escrow: {
        Args: { p_amount: number; p_seller_id: string; p_trade_id: string }
        Returns: undefined
      }
      lower: {
        Args: { t: Database["public"]["Enums"]["trade_status"] }
        Returns: string
      }
      mark_evm_gas_funding_receipt_recovery_required: {
        Args: {
          p_error_message?: string
          p_sweep_id: string
          p_tx_hash: string
          p_worker_id: string
        }
        Returns: Json
      }
      mark_gas_funded: {
        Args: { p_gas_tx_hash: string; p_sweep_id: string }
        Returns: undefined
      }
      request_trade_seller_reminder: {
        Args: { p_caller_id: string; p_trade_id: string }
        Returns: Json
      }
      mark_p2p_trade_paid: {
        Args: {
          p_caller_id?: string
          p_payment_method?: string
          p_trade_id: string
        }
        Returns: Json
      }
      mark_swept: {
        Args: { p_sweep_id: string; p_sweep_tx_hash: string }
        Returns: undefined
      }
      mark_withdrawal_ambiguous_broadcast:
        | {
            Args: {
              p_error_reason: string
              p_tx_hash: string
              p_withdrawal_id: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_error_reason: string
              p_tx_hash: string
              p_withdrawal_id: string
              p_worker_id: string
            }
            Returns: Json
          }
      normalize_custody_address_key: {
        Args: { p_address: string }
        Returns: string
      }
      persist_signed_btc_ltc_transaction: {
        Args: {
          p_expected_status: string
          p_extend_lease_seconds?: number
          p_signed_tx_hex: string
          p_signed_utxo_intent: Json
          p_sweep_id: string
          p_sweep_tx_hash: string
          p_worker_id: string
        }
        Returns: Json
      }
      persist_signed_delegation: {
        Args: {
          p_delegation_tx_hash: string
          p_signed_delegation_hex: string
          p_sweep_id: string
          p_worker_id: string
        }
        Returns: Json
      }
      persist_signed_evm_transaction: {
        Args: {
          p_amount_raw: number
          p_asset_code: string
          p_chain_id: number
          p_expected_status: string
          p_extend_lease_seconds?: number
          p_nonce: number
          p_recipient: string
          p_signed_tx_hex: string
          p_sweep_id: string
          p_sweep_tx_hash: string
          p_token_contract: string
          p_worker_id: string
        }
        Returns: Json
      }
      persist_signed_gas_funding: {
        Args: {
          p_child_sweep_fee?: number
          p_funding_tx_fee?: number
          p_nonce?: number
          p_signed_tx_hex: string
          p_sweep_id: string
          p_tx_hash: string
          p_worker_id: string
        }
        Returns: Json
      }
      persist_signed_onchain_withdrawal: {
        Args: {
          p_network: string
          p_nonce?: number
          p_signed_tx: string
          p_signer_address?: string
          p_tx_hash: string
          p_withdrawal_id: string
          p_worker_id: string
        }
        Returns: Json
      }
      persist_signed_tron_sweep_transaction: {
        Args: {
          p_expected_status: string
          p_extend_lease_seconds?: number
          p_signed_tx_json: string
          p_sweep_id: string
          p_sweep_tx_hash: string
          p_worker_id: string
        }
        Returns: Json
      }
      persist_signed_tron_sweep_transaction_with_amount: {
        Args: {
          p_amount_swept: number
          p_expected_status: string
          p_extend_lease_seconds?: number
          p_signed_tx_json: string
          p_sweep_id: string
          p_sweep_tx_hash: string
          p_worker_id: string
        }
        Returns: Json
      }
      persist_signed_undelegation: {
        Args: {
          p_signed_undelegation_hex: string
          p_sweep_id: string
          p_undelegation_tx_hash: string
          p_worker_id: string
        }
        Returns: Json
      }
      persist_signed_utxo_withdrawal: {
        Args: {
          p_network: string
          p_signed_tx: string
          p_signed_utxo_intent: Json
          p_tx_hash: string
          p_withdrawal_id: string
          p_worker_id: string
        }
        Returns: Json
      }
      process_confirmed_deposit: {
        Args: { p_deposit_id: string }
        Returns: undefined
      }
      process_deposit: {
        Args: {
          p_amount: number
          p_asset_symbol: string
          p_tx_hash: string
          p_user_id: string
        }
        Returns: Json
      }
      process_deposit_atomic: {
        Args: {
          p_amount: number
          p_asset_symbol: string
          p_block_number?: number
          p_confirmations?: number
          p_destination_address: string
          p_from_address?: string
          p_network_code: string
          p_output_index?: number
          p_provider?: string
          p_token_contract?: string
          p_tx_hash: string
        }
        Returns: Json
      }
      bind_pending_deposit_block_identity: {
        Args: {
          p_block_hash: string
          p_block_number: number
          p_deposit_id: string
          p_lease_token: string
          p_network_code: string
          p_output_index: number
          p_tx_hash: string
        }
        Returns: Json
      }
      bind_tron_gas_funding_wallet_identity: {
        Args: {
          p_deposit_address: string
          p_funding_wallet_address: string
          p_sweep_id: string
          p_worker_id: string
        }
        Returns: Json
      }
      process_deposit_atomic_with_lease: {
        Args: {
          p_amount: number
          p_asset_symbol: string
          p_block_hash: string
          p_block_number: number
          p_confirmations: number
          p_deposit_id: string
          p_destination_address: string
          p_from_address: string
          p_lease_token: string
          p_network_code: string
          p_output_index: number
          p_provider: string
          p_token_contract: string
          p_tx_hash: string
        }
        Returns: Json
      }
      process_external_withdrawal: {
        Args: {
          p_amount: number
          p_asset: string
          p_destination: string
          p_user_id: string
        }
        Returns: Json
      }
      process_failed_withdrawal: {
        Args: {
          p_actual_gas_amount?: number
          p_error_reason: string
          p_gas_asset?: string
          p_is_verified_unbroadcast?: boolean
          p_withdrawal_id: string
        }
        Returns: Json
      }
      process_failed_withdrawal_with_confirmation_lease: {
        Args: {
          p_actual_gas_amount: number
          p_confirmation_worker_id: string
          p_error_reason: string
          p_gas_asset: string
          p_is_verified_unbroadcast: boolean
          p_tx_hash: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      process_failed_withdrawal_with_dispatch_lease: {
        Args: {
          p_actual_gas_amount: number
          p_error_reason: string
          p_gas_asset: string
          p_is_verified_unbroadcast: boolean
          p_withdrawal_id: string
          p_worker_id: string
        }
        Returns: Json
      }
      process_incoming_deposit: {
        Args: {
          p_amount: number
          p_asset: string
          p_network: string
          p_output_index?: number
          p_to_address: string
          p_txid: string
        }
        Returns: Json
      }
      process_user_deposit:
        | {
            Args: {
              p_address: string
              p_amount: number
              p_asset: string
              p_chain: string
              p_tx_hash: string
              p_user_id: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_amount: number
              p_asset: string
              p_chain?: string
              p_from_address?: string
              p_to_address?: string
              p_tx_hash: string
              p_user_id: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_amount: number
              p_chain: string
              p_tx_hash: string
              p_user_id: string
            }
            Returns: undefined
          }
        | {
            Args: {
              p_address: string
              p_amount: number
              p_asset: string
              p_chain: string
              p_confirmations?: number
              p_tx_hash: string
              p_user_id: string
              p_wallet_id: string
            }
            Returns: Json
          }
      provision_user_wallets_atomic:
        | {
            Args: {
              p_btc_address: string
              p_evm_address: string
              p_ltc_address: string
              p_tron_address: string
              p_user_id: string
              p_wallet_index: number
            }
            Returns: Json
          }
        | {
            Args: {
              p_btc_address: string
              p_btc_xpub_fingerprint: string
              p_evm_address: string
              p_evm_xpub_fingerprint: string
              p_ltc_address: string
              p_ltc_xpub_fingerprint: string
              p_tron_address: string
              p_tron_xpub_fingerprint: string
              p_user_id: string
              p_wallet_index: number
            }
            Returns: Json
          }
      raise_trade_dispute: {
        Args: { p_reason?: string; p_trade_id: string; p_user_id?: string }
        Returns: Json
      }
      reconcile_trade_escrow_ledger: {
        Args: { p_trade_id: string }
        Returns: Json
      }
      record_ad_offline_open_attempt: {
        Args: { p_ad_id: string; p_idempotency_key: string }
        Returns: Json
      }
      record_confirmed_sweep_finality_observation: {
        Args: {
          p_block_hash?: string
          p_block_number?: number
          p_confirmations?: number
          p_details?: Json
          p_execution_status?: string
          p_observation_status: string
          p_reason_code?: string
          p_sweep_id: string
          p_tx_hash: string
          p_worker_id: string
        }
        Returns: Json
      }
      record_evm_gas_funding_nonce_incident: {
        Args: {
          p_expected_nonce: number
          p_expected_tx_hash: string
          p_network: string
          p_observed_latest_nonce: number
          p_observed_pending_nonce: number
          p_reason?: string
          p_sweep_id: string
          p_wallet_address: string
        }
        Returns: Json
      }
      record_evm_gas_funding_receipt: {
        Args: {
          p_block_hash: string
          p_block_number: number
          p_confirmations: number
          p_effective_gas_price: number
          p_gas_used: number
          p_receipt_status: number
          p_sweep_id: string
          p_tx_hash: string
          p_worker_id: string
        }
        Returns: Json
      }
      record_evm_withdrawal_nonce_incident: {
        Args: {
          p_expected_nonce: number
          p_expected_tx_hash: string
          p_network: string
          p_observed_latest_nonce: number
          p_observed_pending_nonce: number
          p_reason?: string
          p_wallet_address: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      record_evm_withdrawal_nonce_incident_with_confirmation_lease: {
        Args: {
          p_confirmation_worker_id: string
          p_expected_nonce: number
          p_expected_tx_hash: string
          p_network: string
          p_observed_latest_nonce: number
          p_observed_pending_nonce: number
          p_reason: string
          p_wallet_address: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      record_evm_withdrawal_receipt_proof: {
        Args: {
          p_block_hash: string
          p_block_number: number
          p_chain_id: number
          p_confirmations: number
          p_effective_gas_price: number
          p_gas_used: number
          p_network: string
          p_receipt_status: number
          p_signer_address: string
          p_transaction_nonce: number
          p_tx_hash: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      record_evm_withdrawal_receipt_proof_with_confirmation_lease: {
        Args: {
          p_block_hash: string
          p_block_number: number
          p_chain_id: number
          p_confirmation_worker_id: string
          p_confirmations: number
          p_effective_gas_price: number
          p_gas_used: number
          p_network: string
          p_payout_amount_units: number
          p_payout_event_index: number
          p_payout_from_address: string
          p_payout_kind: string
          p_payout_to_address: string
          p_payout_token_contract_address: string
          p_receipt_status: number
          p_signer_address: string
          p_transaction_nonce: number
          p_tx_hash: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      record_kyc_failure:
        | {
            Args: {
              p_is_resubmit?: boolean
              p_session_id: string
              p_user_id: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_decision_reason: string
              p_nodes_to_resubmit: Json
              p_session_id: string
              p_status: Database["public"]["Enums"]["kyc_status_enum"]
              p_user_id: string
            }
            Returns: {
              new_attempts: number
              new_status: Database["public"]["Enums"]["kyc_status_enum"]
            }[]
          }
      record_onchain_withdrawal_broadcast:
        | {
            Args: { p_tx_hash: string; p_withdrawal_id: string }
            Returns: Json
          }
        | {
            Args: {
              p_tx_hash: string
              p_withdrawal_id: string
              p_worker_id: string
            }
            Returns: Json
          }
      record_platform_ledger_entry: {
        Args: {
          p_amount: number
          p_asset_code: string
          p_direction: string
          p_entry_type: string
          p_idempotency_key: string
          p_metadata?: Json
          p_network_code: string
          p_ref_id: string
          p_ref_table: string
          p_related_user_id: string
          p_tx_hash: string
        }
        Returns: string
      }
      record_sweep_recovery_attempt: {
        Args: { p_reason?: string; p_sweep_id: string; p_worker_id: string }
        Returns: Json
      }
      record_tron_withdrawal_receipt_proof: {
        Args: {
          p_actual_gas_amount: number
          p_block_hash: string
          p_block_number: number
          p_confirmations: number
          p_gas_asset: string
          p_payout_amount_units?: number
          p_payout_call_data?: string
          p_payout_event_index?: number
          p_payout_from_hex?: string
          p_payout_to_address?: string
          p_payout_to_hex?: string
          p_payout_token_contract_hex?: string
          p_receipt_result: string
          p_tx_hash: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      record_tron_withdrawal_receipt_proof_with_confirmation_lease: {
        Args: {
          p_actual_gas_amount: number
          p_block_hash: string
          p_block_number: number
          p_confirmation_worker_id: string
          p_confirmations: number
          p_gas_asset: string
          p_payout_amount_units: number
          p_payout_call_data: string
          p_payout_event_index: number
          p_payout_from_hex: string
          p_payout_to_address: string
          p_payout_to_hex: string
          p_payout_token_contract_hex: string
          p_receipt_result: string
          p_tx_hash: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      record_utxo_sweep_conflict_proofs: {
        Args: { p_proofs: Json; p_sweep_id: string; p_worker_id: string }
        Returns: Json
      }
      record_utxo_sweep_finality_proof: {
        Args: {
          p_block_hash: string
          p_block_height: number
          p_primary_source: string
          p_primary_tip_height: number
          p_secondary_source: string
          p_secondary_tip_height: number
          p_sweep_id: string
          p_tx_hash: string
          p_worker_id: string
        }
        Returns: Json
      }
      record_utxo_withdrawal_receipt_proof_lease: {
        Args: {
          p_amount_units: number
          p_block_hash: string
          p_block_header_hex: string
          p_block_height: number
          p_confirmation_worker_id: string
          p_confirmations: number
          p_destination_address: string
          p_fee_units: number
          p_merkle_branch: Json
          p_merkle_position: number
          p_merkle_root: string
          p_network: string
          p_output_index: number
          p_tx_hash: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      record_wallet_cron_run: {
        Args: {
          p_failure_code?: string
          p_job_name: string
          p_started_at: string
          p_status: string
          p_summary: Json
        }
        Returns: number
      }
      recover_admin_2fa_atomic: {
        Args: {
          p_admin_email: string
          p_admin_id: string
          p_expected_recovery_hash: string
          p_now: string
        }
        Returns: boolean
      }
      refund_custodial_withdrawal: {
        Args: { p_reason?: string; p_withdrawal_id: string }
        Returns: Json
      }
      refund_disputed_escrow: {
        Args: {
          asset: string
          net: Database["public"]["Enums"]["chain_network"]
          refund_amount: number
          seller_user_id: string
        }
        Returns: undefined
      }
      refund_p2p_escrow: {
        Args: {
          p_amount: number
          p_asset: string
          p_seller_id: string
          p_trade_id: string
        }
        Returns: undefined
      }
      refund_reverted_custodial_withdrawal: {
        Args: {
          p_error_reason: string
          p_tx_hash: string
          p_withdrawal_id: string
        }
        Returns: Json
      }
      refund_trade_escrow_to_seller: {
        Args: { p_admin_id: string; p_reason: string; p_trade_id: string }
        Returns: Json
      }
      register_pending_deposit: {
        Args: {
          p_amount: number
          p_asset_symbol: string
          p_block_number?: number
          p_confirmations?: number
          p_destination_address: string
          p_from_address?: string
          p_network_code: string
          p_output_index?: number
          p_provider?: string
          p_token_contract?: string
          p_tx_hash: string
        }
        Returns: Json
      }
      reject_withdrawal_pending_approval: {
        Args: { p_admin_id: string; p_reason: string; p_withdrawal_id: string }
        Returns: Json
      }
      release_escrow:
        | {
            Args: {
              p_amount: number
              p_asset_symbol: string
              p_buyer_id: string
              p_seller_id: string
            }
            Returns: Json
          }
        | { Args: { p_caller_id: string; p_trade_id: string }; Returns: Json }
      release_escrow_funds: {
        Args: {
          asset: string
          buyer_user_id: string
          net: Database["public"]["Enums"]["chain_network"]
          release_amount: number
        }
        Returns: undefined
      }
      release_escrow_to_buyer: {
        Args: { p_trade_id: string }
        Returns: undefined
      }
      release_hot_wallet_lock: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      release_pending_deposit_confirmation_claim: {
        Args: { p_deposit_id: string; p_owner_token: string }
        Returns: boolean
      }
      release_seller_escrow: {
        Args: {
          p_buyer_id: string
          p_crypto_amount: number
          p_escrow_fee: number
          p_seller_id: string
        }
        Returns: boolean
      }
      release_trade_escrow: {
        Args: { p_caller_id?: string; p_trade_id: string }
        Returns: Json
      }
      release_unbroadcast_sweep_for_retry: {
        Args: {
          p_error_message?: string
          p_sweep_id: string
          p_worker_id: string
        }
        Returns: Json
      }
      release_wallet_cron_lease: {
        Args: { p_worker_id: string }
        Returns: boolean
      }
      release_withdrawal_worker_lock: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      request_custodial_withdrawal: {
        Args: {
          p_amount: number
          p_asset_symbol: string
          p_fee: number
          p_idempotency_key: string
          p_network: string
          p_to_address: string
          p_user_id: string
        }
        Returns: Json
      }
      request_withdrawal: {
        Args: {
          p_amount: number
          p_asset?: string
          p_fee: number
          p_network: string
          p_to_address: string
          p_usd_equivalent?: number
          p_user_id: string
        }
        Returns: Json
      }
      request_withdrawal_idempotent: {
        Args: {
          p_amount: number
          p_asset: string
          p_fee: number
          p_idempotency_key: string
          p_network: string
          p_to_address: string
          p_usd_equivalent: number
          p_user_id: string
        }
        Returns: Json
      }
      reserve_utxos_for_sweep:
        | {
            Args: {
              p_lease_seconds?: number
              p_network: string
              p_sweep_id: string
              p_utxos: Json
            }
            Returns: Json
          }
        | {
            Args: {
              p_lease_seconds?: number
              p_network: string
              p_sweep_id: string
              p_utxos: Json
              p_worker_id: string
            }
            Returns: Json
          }
      reserve_utxos_for_withdrawal: {
        Args: {
          p_lease_seconds?: number
          p_network: string
          p_utxos: Json
          p_withdrawal_id: string
          p_worker_id: string
        }
        Returns: Json
      }
      reset_admin_2fa_rate_limit: {
        Args: { p_admin_id: string }
        Returns: boolean
      }
      reset_user_2fa_rate_limit: {
        Args: { p_user_id: string }
        Returns: boolean
      }
      resolve_system_alert: {
        Args: { p_admin_id: string; p_alert_id: string }
        Returns: undefined
      }
      resolve_trade_dispute: {
        Args: {
          p_caller_id?: string
          p_dispute_id: string
          p_resolution: string
          p_winner_id?: string
        }
        Returns: Json
      }
      revoke_device_session: { Args: { p_session_id: string }; Returns: Json }
      revoke_support_admin_emergency: {
        Args: {
          p_admin_id: string
          p_reason?: string
          p_session_id: string
          p_support_admin_id: string
        }
        Returns: Json
      }
      rotate_admin_2fa_recovery_atomic: {
        Args: {
          p_admin_email: string
          p_admin_id: string
          p_expected_recovery_hash: string
          p_new_recovery_hash: string
          p_now: string
        }
        Returns: boolean
      }
      schedule_withdrawal_confirmation_check: {
        Args: {
          p_next_check_at: string
          p_tx_hash: string
          p_withdrawal_id: string
        }
        Returns: boolean
      }
      seed_sweep_finality_baseline_before_confirmation: {
        Args: {
          p_block_hash: string
          p_block_number: number
          p_confirmations: number
          p_execution_status: string
          p_sweep_id: string
          p_tx_hash: string
          p_worker_id: string
        }
        Returns: Json
      }
      set_my_presence: { Args: { p_is_online?: boolean }; Returns: boolean }
      submit_trade_feedback: {
        Args: {
          p_comment?: string
          p_rating: string
          p_to_user: string
          p_trade_id: string
        }
        Returns: Json
      }
      support_admin_restrict_user: {
        Args: {
          p_emergency_session_id: string
          p_reason: string
          p_support_admin_id: string
          p_target_user_id: string
        }
        Returns: Json
      }
      support_admin_set_global_withdrawals: {
        Args: {
          p_emergency_session_id: string
          p_enabled: boolean
          p_reason: string
          p_support_admin_id: string
        }
        Returns: Json
      }
      support_admin_submit_dispute_recommendation: {
        Args: {
          p_buyer_percent: number
          p_dispute_id: string
          p_emergency_session_id: string
          p_reason: string
          p_support_admin_id: string
        }
        Returns: Json
      }
      support_admin_trade_chat_write: {
        Args: {
          p_action: string
          p_emergency_session_id: string
          p_message?: string
          p_support_admin_id: string
          p_trade_id: string
        }
        Returns: Json
      }
      sync_didit_kyc_status: {
        Args: {
          p_decision?: Json
          p_session_id: string
          p_status: string
          p_user_id: string
        }
        Returns: Json
      }
      toggle_user_block: {
        Args: { p_active_trade_id?: string; p_target_user_id: string }
        Returns: Json
      }
      try_cast_uuid: { Args: { p_val: string }; Returns: string }
      update_delegation_status: {
        Args: {
          p_error_message?: string
          p_expected_status: string
          p_new_status: string
          p_sweep_id: string
          p_worker_id: string
        }
        Returns: Json
      }
      update_gas_funding_operation_status: {
        Args: {
          p_error_message?: string
          p_new_status: string
          p_sweep_id: string
          p_tx_hash?: string
          p_worker_id: string
        }
        Returns: Json
      }
      update_sweep_operation_status: {
        Args: {
          p_amount_swept?: number
          p_error_message?: string
          p_expected_status: string
          p_extend_lease_seconds?: number
          p_new_status: string
          p_sweep_id: string
          p_tx_hash?: string
          p_worker_id: string
        }
        Returns: Json
      }
      update_user_last_active: { Args: { user_id: string }; Returns: undefined }
      update_user_presence: { Args: { user_id: string }; Returns: undefined }
      user_activity_heartbeat: {
        Args: { p_user_id: string }
        Returns: undefined
      }
      validate_internal_transfer_participants: {
        Args: {
          p_asset: string
          p_recipient_identifier: string
          p_sender_id: string
        }
        Returns: Json
      }
      validate_wallet_cron_token: {
        Args: { p_token: string }
        Returns: boolean
      }
      verify_admin_login: {
        Args: { p_user_uuid?: string; user_uuid?: string }
        Returns: {
          error_msg: string
          is_valid: boolean
          role_val: string
          suspended_val: boolean
        }[]
      }
      verify_and_lock_pre_broadcast_cleanup: {
        Args: { p_sweep_id: string; p_worker_id: string }
        Returns: Json
      }
      verify_deposit_confirmation_worker_signature: {
        Args: {
          p_request_id: string
          p_signature: string
          p_task: string
          p_timestamp: string
        }
        Returns: boolean
      }
      verify_sweep_ownership: {
        Args: {
          p_expected_status: string
          p_sweep_id: string
          p_worker_id: string
        }
        Returns: Json
      }
      verify_utxo_merkle_inclusion_proof: {
        Args: {
          p_block_hash: string
          p_block_header_hex: string
          p_merkle_branch: Json
          p_merkle_position: number
          p_merkle_root: string
          p_tx_hash: string
        }
        Returns: boolean
      }
    }
    Enums: {
      ad_type: "BUY" | "SELL"
      ban_withdrawal_policy_enum:
        | "immediate"
        | "three_months"
        | "permanent_freeze"
      blockchain_network: "BITCOIN" | "ETHEREUM" | "BSC" | "TRON" | "LITECOIN"
      chain_network:
        | "ethereum"
        | "arbitrum"
        | "base"
        | "polygon"
        | "bitcoin"
        | "ERC20"
        | "BEP20"
        | "TRC20"
      crypto_asset: "BTC" | "ETH" | "LTC" | "TRX" | "USDT"
      deposit_status:
        | "pending"
        | "awaiting_confirmation"
        | "approved"
        | "declined"
        | "expired"
        | "PENDING"
      dispute_status: "open" | "resolved" | "cancelled"
      kyc_status_enum:
        | "NOT_STARTED"
        | "PENDING_REVIEW"
        | "APPROVED"
        | "DECLINED"
        | "RESUBMIT"
        | "SUPPORT_REQUIRED"
        | "EXPIRED"
        | "RESUBMIT_REQUIRED"
        | "ABANDONED"
      ticket_status: "Open" | "In Progress" | "Closed"
      trade_status:
        | "active"
        | "paid"
        | "released"
        | "cancelled"
        | "expired"
        | "disputed"
        | "PENDING"
        | "pending"
        | "EXPIRED"
        | "PAID"
        | "completed"
        | "COMPLETED"
        | "RELEASED"
        | "DISPUTED"
        | "CANCELLED"
        | "buyer_marked_paid"
        | "BUYER_MARKED_PAID"
        | "payment_sent"
        | "PAYMENT_SENT"
        | "dispute"
        | "DISPUTE"
        | "mark_paid"
        | "MARK_PAID"
        | "canceled"
        | "CANCELED"
        | "ACTIVE"
        | "created"
        | "CREATED"
        | "escrow_locked"
        | "ESCROW_LOCKED"
      tx_status: "pending" | "confirmed" | "failed"
      tx_type: "deposit" | "withdrawal"
      user_account_status: "active" | "suspended" | "on_hold" | "banned"
      user_kyc_status: "unverified" | "pending" | "verified" | "rejected"
      user_role: "user" | "admin" | "moderator"
      user_status_enum:
        | "active"
        | "suspended"
        | "banned"
        | "deleted"
        | "inactive"
        | "restricted"
      wallet_status: "active" | "frozen" | "suspended"
      withdrawal_status:
        | "processing"
        | "pending_approval"
        | "queued"
        | "completed"
        | "failed"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      ad_type: ["BUY", "SELL"],
      ban_withdrawal_policy_enum: [
        "immediate",
        "three_months",
        "permanent_freeze",
      ],
      blockchain_network: ["BITCOIN", "ETHEREUM", "BSC", "TRON", "LITECOIN"],
      chain_network: [
        "ethereum",
        "arbitrum",
        "base",
        "polygon",
        "bitcoin",
        "ERC20",
        "BEP20",
        "TRC20",
      ],
      crypto_asset: ["BTC", "ETH", "LTC", "TRX", "USDT"],
      deposit_status: [
        "pending",
        "awaiting_confirmation",
        "approved",
        "declined",
        "expired",
        "PENDING",
      ],
      dispute_status: ["open", "resolved", "cancelled"],
      kyc_status_enum: [
        "NOT_STARTED",
        "PENDING_REVIEW",
        "APPROVED",
        "DECLINED",
        "RESUBMIT",
        "SUPPORT_REQUIRED",
        "EXPIRED",
        "RESUBMIT_REQUIRED",
        "ABANDONED",
      ],
      ticket_status: ["Open", "In Progress", "Closed"],
      trade_status: [
        "active",
        "paid",
        "released",
        "cancelled",
        "expired",
        "disputed",
        "PENDING",
        "pending",
        "EXPIRED",
        "PAID",
        "completed",
        "COMPLETED",
        "RELEASED",
        "DISPUTED",
        "CANCELLED",
        "buyer_marked_paid",
        "BUYER_MARKED_PAID",
        "payment_sent",
        "PAYMENT_SENT",
        "dispute",
        "DISPUTE",
        "mark_paid",
        "MARK_PAID",
        "canceled",
        "CANCELED",
        "ACTIVE",
        "created",
        "CREATED",
        "escrow_locked",
        "ESCROW_LOCKED",
      ],
      tx_status: ["pending", "confirmed", "failed"],
      tx_type: ["deposit", "withdrawal"],
      user_account_status: ["active", "suspended", "on_hold", "banned"],
      user_kyc_status: ["unverified", "pending", "verified", "rejected"],
      user_role: ["user", "admin", "moderator"],
      user_status_enum: [
        "active",
        "suspended",
        "banned",
        "deleted",
        "inactive",
        "restricted",
      ],
      wallet_status: ["active", "frozen", "suspended"],
      withdrawal_status: [
        "processing",
        "pending_approval",
        "queued",
        "completed",
        "failed",
      ],
    },
  },
} as const
