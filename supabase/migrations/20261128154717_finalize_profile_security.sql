-- Apply after the matching frontend uses explicit safe profile columns.
-- Profile data is readable through RLS, with password hashes excluded at the grant layer.
REVOKE SELECT ON public."User" FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, email, name, phone, avatar, provider, role, "createdAt", "updatedAt")
  ON public."User" TO authenticated;
REVOKE INSERT, DELETE, UPDATE ON public."User" FROM PUBLIC, anon, authenticated;
GRANT UPDATE (name, phone, avatar) ON public."User" TO authenticated;


-- Complete account binding after the matching Edge checkout is deployed.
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

