-- Restrict new/changed ad payment methods to the published catalogue (maximum five).
-- Existing legacy ads are not rewritten; the guard applies only when a payment-method field is inserted or changed.
CREATE OR REPLACE FUNCTION public.guard_supported_ad_payment_methods()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_row jsonb := pg_catalog.to_jsonb(NEW);
  v_methods jsonb := v_row -> 'payment_methods';
  v_item jsonb;
  v_method text;
  v_count integer;
  v_allowed text[] := ARRAY[
    'Bank Transfer','SEPA Transfer','SWIFT','UPI (Unified Payments Interface)',
    'IMPS (Immediate Payment Service)','NEFT (National Electronic Funds Transfer)',
    'RTGS (Real-Time Gross Settlement)','Interac e-Transfer','PayID','Osko','Pix (Brazil)',
    'SPEI (Mexico)','CoDi (Mexico)','PSE (Colombia)','Transfiya (Colombia)',
    'FPS (Faster Payment System)','Domestic wire transfer','International wire transfer',
    'ACH transfer','EFT (Electronic Funds Transfer)','Direct debit','iDEAL','Bancontact',
    'Giropay','EPS','Sofort','PesaLink','BLIK','Przelewy24','MB WAY','Bizum','Swish',
    'TWINT','Paylib','Wise (formerly TransferWise)','Revolut','PayPal','Skrill','Neteller',
    'Payoneer','Zelle','Venmo','Cash App','Google Pay','Apple Pay','Alipay','WeChat Pay',
    'Mercado Pago','PicPay','AstroPay','Advcash','Perfect Money','Payeer','AirTM','Uphold',
    'Paybis','QIWI','YooMoney (formerly Yandex.Money)','WebMoney','PayU','Verse','Lydia',
    'PostePay','SATISPAY','Trustly','Klarna','Stripe','Binance Pay','Crypto.com Pay',
    'Coinbase Commerce','BitPay','Paxful','Remitly','WorldRemit','Xoom','M-Pesa',
    'Airtel Money','MTN Mobile Money','Orange Money','Vodafone Cash','Tigo Money','MoMo',
    'ZaloPay','ViettelPay','Paytm','PhonePe','GCash','PayMaya','GrabPay','GoPay','OVO',
    'DANA','LinkAja','Touch ''n Go eWallet','Boost','Easypaisa','JazzCash','bKash','Nagad',
    'Rocket','Khalti','eSewa','Wave Money','KBZPay','Tigo Pesa','Halopesa','Azampay',
    'Chipper Cash','JumiaPay','Cash deposit to bank','Cash in person','Western Union',
    'MoneyGram','Ria Money Transfer','Cash by mail','Postal order','Bank draft',
    'Cashier''s check','Amazon Gift Card','iTunes Gift Card','Google Play Gift Card',
    'Steam Gift Card','PlayStation Network Gift Card','Xbox Gift Card','Nintendo eShop Gift Card',
    'eBay Gift Card','Walmart Gift Card','Target Gift Card','Best Buy Gift Card',
    'Sephora Gift Card','Starbucks Gift Card','Netflix Gift Card','Spotify Gift Card',
    'Uber Gift Card','Lyft Gift Card','Airbnb Gift Card','Hotels.com Gift Card',
    'Delta Air Lines Gift Card','Southwest Airlines Gift Card','American Airlines Gift Card',
    'Vanilla Visa/Mastercard Gift Card','Razer Gold Gift Card','Roblox Gift Card',
    'Fortnite V-Bucks Gift Card','Apple Gift Card',
    'IMPS','NEFT / RTGS','SEPA (EU) bank transfer','SEPA Instant','Wire Transfer',
    'Faster Payments (UK)','Interac e-Transfer (Canada)','ACH Transfer (USA)','Direct Deposit',
    'UPI','PayTM','Google Pay (GPay)','Wise (TransferWise)','AdvCash','EcoCash','TrueMoney',
    'Cash in Person','Cash Deposit to Bank','Postal Order','Apple / iTunes Gift Card',
    'Steam Wallet Gift Card','PlayStation Network Card','Xbox Live Gift Card','Razer Gold',
    'Vanilla / Visa / Mastercard Prepaid'
  ];
BEGIN
  IF v_methods IS NULL OR v_methods = 'null'::jsonb OR
     (pg_catalog.jsonb_typeof(v_methods) = 'array' AND pg_catalog.jsonb_array_length(v_methods) = 0) THEN
    IF v_row ? 'payment_method' AND nullif(pg_catalog.btrim(v_row ->> 'payment_method'), '') IS NOT NULL THEN
      v_methods := pg_catalog.jsonb_build_array(v_row ->> 'payment_method');
    END IF;
  ELSIF pg_catalog.jsonb_typeof(v_methods) = 'string' THEN
    v_methods := pg_catalog.jsonb_build_array(v_methods #>> '{}');
  END IF;

  IF v_methods IS NULL OR pg_catalog.jsonb_typeof(v_methods) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Select payment methods from the supported list.' USING ERRCODE = '22023';
  END IF;

  v_count := pg_catalog.jsonb_array_length(v_methods);
  IF v_count < 1 OR v_count > 5 THEN
    RAISE EXCEPTION 'Select between one and five supported payment methods.' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(v_methods) AS items(value)
  LOOP
    IF pg_catalog.jsonb_typeof(v_item) <> 'string' THEN
      RAISE EXCEPTION 'Payment methods must be strings from the supported list.' USING ERRCODE = '22023';
    END IF;
    v_method := pg_catalog.btrim(v_item #>> '{}');
    IF v_method = '' OR NOT EXISTS (
      SELECT 1
      FROM pg_catalog.unnest(v_allowed) AS allowed(method)
      WHERE pg_catalog.lower(allowed.method) = pg_catalog.lower(v_method)
    ) THEN
      RAISE EXCEPTION 'Unsupported payment method. Choose a method from the published list.' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_supported_ad_payment_methods() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_supported_ad_payment_methods() TO postgres;

DROP TRIGGER IF EXISTS trg_guard_supported_ad_payment_methods ON public.ads;
CREATE TRIGGER trg_guard_supported_ad_payment_methods
BEFORE INSERT OR UPDATE OF payment_methods ON public.ads
FOR EACH ROW EXECUTE FUNCTION public.guard_supported_ad_payment_methods();

DROP TRIGGER IF EXISTS trg_guard_supported_p2p_ad_payment_methods ON public.p2p_ads;
CREATE TRIGGER trg_guard_supported_p2p_ad_payment_methods
BEFORE INSERT OR UPDATE OF payment_methods, payment_method ON public.p2p_ads
FOR EACH ROW EXECUTE FUNCTION public.guard_supported_ad_payment_methods();
