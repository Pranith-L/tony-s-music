-- Keep authorization in Postgres for the web admin panel and direct Data API calls.
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public."User"
    WHERE id = (SELECT auth.uid())::text AND role = 'ADMIN'
  );
$$;

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER AS $$
DECLARE
  v_name TEXT;
  v_role TEXT;
  v_avatar TEXT;
  v_provider TEXT;
  v_existing_id TEXT;
BEGIN
  v_name := COALESCE(
    NEW.raw_user_meta_data->>'full_name',
    NEW.raw_user_meta_data->>'name',
    SPLIT_PART(NEW.email, '@', 1)
  );
  v_role := COALESCE(
    NEW.raw_app_meta_data->>'role',
    'USER'
  );
  v_avatar := NEW.raw_user_meta_data->>'avatar_url';
  v_provider := COALESCE(
    NEW.raw_app_meta_data->>'provider',
    'LOCAL'
  );

  -- Safely check if a public."User" already exists by email to prevent duplicate key constraint failure
  SELECT id INTO v_existing_id FROM public."User" WHERE LOWER(email) = LOWER(NEW.email) LIMIT 1;

  IF v_existing_id IS NOT NULL THEN
    UPDATE public."User" SET
      name = COALESCE(v_name, public."User".name),
      avatar = COALESCE(v_avatar, public."User".avatar),
      role = COALESCE(NEW.raw_app_meta_data->>'role', public."User".role),
      provider = COALESCE(v_provider, public."User".provider),
      "updatedAt" = NOW()
    WHERE id = v_existing_id;
  ELSE
    INSERT INTO public."User" (
      id,
      email,
      name,
      avatar,
      role,
      provider,
      "createdAt",
      "updatedAt"
    )
    VALUES (
      NEW.id::text,
      LOWER(NEW.email),
      v_name,
      v_avatar,
      v_role,
      v_provider,
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      email = EXCLUDED.email,
      name = COALESCE(EXCLUDED.name, public."User".name),
      avatar = COALESCE(EXCLUDED.avatar, public."User".avatar),
      role = COALESCE(NEW.raw_app_meta_data->>'role', public."User".role),
      "updatedAt" = NOW();
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;


CREATE OR REPLACE FUNCTION public.protect_user_authorization()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') AND
     ROW(NEW.id, NEW.email, NEW.role, NEW."passwordHash", NEW.provider, NEW."googleId", NEW."facebookId")
     IS DISTINCT FROM
     ROW(OLD.id, OLD.email, OLD.role, OLD."passwordHash", OLD.provider, OLD."googleId", OLD."facebookId") THEN
    RAISE EXCEPTION 'Account identity and roles require a trusted server operation' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_user_authorization ON public."User";
CREATE TRIGGER protect_user_authorization
BEFORE UPDATE ON public."User"
FOR EACH ROW EXECUTE FUNCTION public.protect_user_authorization();

CREATE OR REPLACE FUNCTION public.admin_save_settings(p_settings jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_settings) IS DISTINCT FROM 'object' OR EXISTS (
    SELECT 1 FROM jsonb_each(p_settings) WHERE jsonb_typeof(value) <> 'string'
  ) THEN
    RAISE EXCEPTION 'Settings must be an object of string values' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public."SiteSetting" (id, key, value, "updatedAt")
  SELECT gen_random_uuid()::text, key, value, now() FROM jsonb_each_text(p_settings)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_review_payment(p_type text, p_id text, p_approve boolean)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_purchase public."Purchase"%ROWTYPE;
  v_subscription public."Subscription"%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required' USING ERRCODE = '42501';
  END IF;
  IF p_approve IS NULL THEN
    RAISE EXCEPTION 'An approval decision is required' USING ERRCODE = '22023';
  END IF;
  IF p_type = 'PURCHASE' THEN
    SELECT * INTO v_purchase FROM public."Purchase" WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Purchase not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_purchase.status <> 'PENDING' THEN
      RAISE EXCEPTION 'Only pending purchases can be reviewed' USING ERRCODE = '22023';
    END IF;
    UPDATE public."Purchase" SET status = CASE WHEN p_approve THEN 'SUCCESS' ELSE 'FAILED' END WHERE id = p_id;
    IF p_approve THEN
      INSERT INTO public."Entitlement" (id, "userId", "trackId", "entitlementType", "createdAt")
      VALUES (gen_random_uuid()::text, v_purchase."userId", v_purchase."trackId", 'PURCHASE', now())
      ON CONFLICT ("userId", "trackId", "entitlementType") DO NOTHING;
    END IF;
  ELSIF p_type = 'SUBSCRIPTION' THEN
    SELECT * INTO v_subscription FROM public."Subscription" WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Subscription not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_subscription.status <> 'PENDING' THEN
      RAISE EXCEPTION 'Only pending subscriptions can be reviewed' USING ERRCODE = '22023';
    END IF;
    UPDATE public."Subscription" SET
      status = CASE WHEN p_approve THEN 'ACTIVE' ELSE 'REJECTED' END,
      "currentPeriodStart" = CASE WHEN p_approve THEN now() ELSE "currentPeriodStart" END,
      "currentPeriodEnd" = CASE WHEN p_approve THEN now() + interval '100 years' ELSE "currentPeriodEnd" END,
      "updatedAt" = now()
    WHERE id = p_id;
  ELSE
    RAISE EXCEPTION 'Invalid payment type' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('success', true, 'message', CASE WHEN p_approve THEN 'Payment approved and access granted.' ELSE 'Payment rejected.' END);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_save_settings(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_review_payment(text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_save_settings(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_review_payment(text, text, boolean) TO authenticated;
