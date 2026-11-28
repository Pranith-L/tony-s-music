-- End-user requests cannot invoke the trusted payment fulfillment service.
REVOKE ALL ON FUNCTION public.fulfill_order_atomic(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fulfill_order_atomic(text, text, text, text, text) TO service_role;
ALTER FUNCTION public.fulfill_order_atomic(text, text, text, text, text) SET search_path = '';

-- The browser can read its own ledger through RLS. Only trusted servers write orders.
DROP POLICY IF EXISTS payment_tx_select_public ON public."PaymentTransaction";
DROP POLICY IF EXISTS payment_tx_insert_public ON public."PaymentTransaction";
DROP POLICY IF EXISTS payment_tx_update_public ON public."PaymentTransaction";
REVOKE ALL ON public."PaymentTransaction" FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public."PaymentTransaction" TO authenticated;
GRANT ALL ON public."PaymentTransaction" TO service_role;

-- Email confirmation must be performed by Supabase Auth.
DROP TRIGGER IF EXISTS on_auth_user_before_insert ON auth.users;

-- Trigger functions are invoked by their triggers, never by Data API callers.
REVOKE ALL ON FUNCTION public.handle_new_auth_user() FROM PUBLIC, anon, authenticated;
DO $$
BEGIN
  IF to_regprocedure('public.auto_confirm_auth_user()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.auto_confirm_auth_user() FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regprocedure('public.rls_auto_enable()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
  END IF;
END;
$$;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
CREATE TABLE IF NOT EXISTS private.payment_request_limits (
  user_id text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  requests integer NOT NULL CHECK (requests BETWEEN 1 AND 10)
);
ALTER TABLE private.payment_request_limits ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.consume_payment_request_limit(p_user_id text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_allowed boolean;
BEGIN
  IF p_user_id IS NULL OR length(p_user_id) = 0 THEN
    RAISE EXCEPTION 'A verified user is required' USING ERRCODE = '22023';
  END IF;
  INSERT INTO private.payment_request_limits AS limits (user_id, window_start, requests)
  VALUES (p_user_id, now(), 1)
  ON CONFLICT (user_id) DO UPDATE SET
    window_start = CASE WHEN limits.window_start < now() - interval '15 minutes' THEN now() ELSE limits.window_start END,
    requests = CASE WHEN limits.window_start < now() - interval '15 minutes' THEN 1 ELSE limits.requests + 1 END
  WHERE limits.window_start < now() - interval '15 minutes' OR limits.requests < 10
  RETURNING true INTO v_allowed;
  RETURN coalesce(v_allowed, false);
END;
$$;
REVOKE ALL ON FUNCTION public.consume_payment_request_limit(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_payment_request_limit(text) TO service_role;

-- Validate payment identity under the fulfillment row lock.
CREATE OR REPLACE FUNCTION public.fulfill_order_atomic(
  p_order_id TEXT,
  p_gateway TEXT,
  p_gateway_order_id TEXT,
  p_gateway_payment_id TEXT,
  p_payment_method TEXT DEFAULT NULL
)
RETURNS JSONB AS $$
DECLARE
  v_tx RECORD;
  v_user_id TEXT;
  v_hundred_years TIMESTAMPTZ;
  v_existing_sub_id TEXT;
  v_existing_purchase_id TEXT;
BEGIN
  -- 1. Fetch and Lock Transaction row
  SELECT * INTO v_tx 
  FROM public."PaymentTransaction" 
  WHERE "orderId" = p_order_id 
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Order not found in transaction ledger: ' || p_order_id
    );
  END IF;

  IF p_gateway IS DISTINCT FROM v_tx.gateway OR
     p_gateway_payment_id IS NULL OR length(p_gateway_payment_id) = 0 OR
     (v_tx."gatewayOrderId" IS NOT NULL AND p_gateway_order_id IS DISTINCT FROM v_tx."gatewayOrderId") OR
     v_tx.currency IS DISTINCT FROM 'INR' OR v_tx."amountPaise" <= 0 THEN
    RAISE EXCEPTION 'Payment does not match the recorded order' USING ERRCODE = '22023';
  END IF;

  -- 2. Idempotency Check: if already SUCCESS, return success immediately
  IF v_tx.status = 'SUCCESS' THEN
    RETURN jsonb_build_object(
      'success', true,
      'orderId', p_order_id,
      'alreadyFulfilled', true,
      'itemType', v_tx."itemType",
      'userId', v_tx."userId",
      'message', 'Order was already fulfilled successfully.'
    );
  END IF;

  v_user_id := v_tx."userId";
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'An authenticated buyer is required' USING ERRCODE = '22023';
  END IF;

  -- 4. Mark Transaction as SUCCESS
  UPDATE public."PaymentTransaction"
  SET
    status = 'SUCCESS',
    gateway = COALESCE(p_gateway, gateway),
    "gatewayOrderId" = COALESCE(p_gateway_order_id, "gatewayOrderId"),
    "gatewayPaymentId" = COALESCE(p_gateway_payment_id, "gatewayPaymentId"),
    "paymentMethod" = COALESCE(p_payment_method, "paymentMethod"),
    "updatedAt" = NOW()
  WHERE "orderId" = p_order_id;

  -- 5. Fulfill VIP Pass Subscription (₹299 One-Time Lifetime Pass)
  IF v_tx."itemType" = 'VIP_PASS' AND v_user_id IS NOT NULL THEN
    v_hundred_years := NOW() + INTERVAL '100 years';

    SELECT id INTO v_existing_sub_id 
    FROM public."Subscription" 
    WHERE "userId" = v_user_id 
    LIMIT 1;

    IF v_existing_sub_id IS NOT NULL THEN
      UPDATE public."Subscription"
      SET
        status = 'ACTIVE',
        "planName" = 'Tony''s VIP Lifetime Pass',
        "amountPaise" = COALESCE(v_tx."amountPaise", 29900),
        "currentPeriodStart" = NOW(),
        "currentPeriodEnd" = v_hundred_years,
        gateway = p_gateway,
        "gatewayOrderId" = p_gateway_order_id,
        "gatewayPaymentId" = p_gateway_payment_id,
        "updatedAt" = NOW()
      WHERE id = v_existing_sub_id;
    ELSE
      INSERT INTO public."Subscription" (
        id,
        "userId",
        "planName",
        status,
        "amountPaise",
        "currentPeriodStart",
        "currentPeriodEnd",
        gateway,
        "gatewayOrderId",
        "gatewayPaymentId",
        "createdAt",
        "updatedAt"
      )
      VALUES (
        gen_random_uuid()::text,
        v_user_id,
        'Tony''s VIP Lifetime Pass',
        'ACTIVE',
        COALESCE(v_tx."amountPaise", 29900),
        NOW(),
        v_hundred_years,
        p_gateway,
        p_gateway_order_id,
        p_gateway_payment_id,
        NOW(),
        NOW()
      );
    END IF;

  -- 6. Fulfill Single Backing Track Purchase (₹99 Studio Track)
  ELSIF v_tx."itemType" = 'TRACK' AND v_user_id IS NOT NULL AND v_tx."trackId" IS NOT NULL THEN
    SELECT id INTO v_existing_purchase_id 
    FROM public."Purchase" 
    WHERE "userId" = v_user_id AND "trackId" = v_tx."trackId" 
    LIMIT 1;

    IF v_existing_purchase_id IS NOT NULL THEN
      UPDATE public."Purchase"
      SET
        status = 'SUCCESS',
        gateway = p_gateway,
        "gatewayOrderId" = p_gateway_order_id,
        "gatewayPaymentId" = p_gateway_payment_id
      WHERE id = v_existing_purchase_id;
    ELSE
      INSERT INTO public."Purchase" (
        id,
        "userId",
        "trackId",
        "amountPaise",
        status,
        gateway,
        "gatewayOrderId",
        "gatewayPaymentId",
        "createdAt"
      )
      VALUES (
        gen_random_uuid()::text,
        v_user_id,
        v_tx."trackId",
        COALESCE(v_tx."amountPaise", 9900),
        'SUCCESS',
        p_gateway,
        p_gateway_order_id,
        p_gateway_payment_id,
        NOW()
      );
    END IF;

    -- Upsert Entitlement
    INSERT INTO public."Entitlement" (
      id,
      "userId",
      "trackId",
      "entitlementType",
      "createdAt"
    )
    VALUES (
      gen_random_uuid()::text,
      v_user_id,
      v_tx."trackId",
      'PURCHASE',
      NOW()
    )
    ON CONFLICT ("userId", "trackId", "entitlementType") DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'orderId', p_order_id,
    'itemType', v_tx."itemType",
    'userId', v_user_id,
    'message', CASE 
      WHEN v_tx."itemType" = 'VIP_PASS' THEN 'Tony''s One-Time VIP Lifetime Pass activated successfully.'
      ELSE 'Studio backing track purchase verified and access unlocked.'
    END
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

