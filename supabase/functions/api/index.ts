// @ts-nocheck
declare const Deno: any;

import { createClient } from 'npm:@supabase/supabase-js@2.118.0';

// Initialize Supabase Client with Service Role Key for secure DB mutations
const supabaseUrl = Deno.env.get('SUPABASE_URL') || 'https://mrehomunxqccvcwpkwxd.supabase.co';
const supabaseServiceKey = Deno.env.get('SUPABASE_SECRET_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
if (!supabaseServiceKey) throw new Error('A Supabase server secret key is required.');
const supabase = createClient(supabaseUrl, supabaseServiceKey, { auth: { persistSession: false, autoRefreshToken: false } });

// CORS Headers
const corsHeaders = {
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-webhook-signature, x-webhook-timestamp',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
};

// Gateways Configuration
const CASHFREE_APP_ID = Deno.env.get('CASHFREE_APP_ID') || '';
const CASHFREE_SECRET_KEY = Deno.env.get('CASHFREE_SECRET_KEY') || '';
const CASHFREE_ENV = (Deno.env.get('CASHFREE_ENV') || 'PROD').toUpperCase();

const INSTAMOJO_API_KEY = Deno.env.get('INSTAMOJO_API_KEY') || Deno.env.get('INSTAMOJO_CLIENT_ID') || '';
const INSTAMOJO_AUTH_TOKEN = Deno.env.get('INSTAMOJO_AUTH_TOKEN') || Deno.env.get('INSTAMOJO_CLIENT_SECRET') || '';
const INSTAMOJO_SALT = Deno.env.get('INSTAMOJO_SALT') || '';

const PRICING = {
  vipPassRupees: Number(Deno.env.get('VIP_PASS_PRICE_RUPEES')) || 299,
  vipPassPaise: (Number(Deno.env.get('VIP_PASS_PRICE_RUPEES')) || 299) * 100,
  trackRupees: Number(Deno.env.get('TRACK_PRICE_RUPEES')) || 99,
  trackPaise: (Number(Deno.env.get('TRACK_PRICE_RUPEES')) || 99) * 100,
};

// Cryptographic helpers
async function verifyCashfreeSignature(signature: string, timestamp: string, rawBody: string): Promise<boolean> {
  if (!signature || !timestamp || !CASHFREE_SECRET_KEY) return false;
  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(CASHFREE_SECRET_KEY),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const signatureBytes = Uint8Array.from(atob(signature), c => c.charCodeAt(0));
    return await crypto.subtle.verify('HMAC', key, signatureBytes, encoder.encode(timestamp + rawBody));
  } catch (err) {
    console.error('Cashfree signature verification error:', err);
    return false;
  }
}

async function verifyInstamojoMac(postData: Record<string, string>): Promise<boolean> {
  const salt = INSTAMOJO_SALT;
  if (!salt || !postData || !postData.mac) return false;
  try {
    const keys = Object.keys(postData)
      .filter((k) => k.toLowerCase() !== 'mac')
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    const message = keys.map((k) => postData[k]).join('|');

    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(salt),
      { name: 'HMAC', hash: 'SHA-1' },
      false,
      ['verify']
    );
    if (!/^[a-f0-9]{40}$/i.test(postData.mac)) return false;
    const signatureBytes = Uint8Array.from(postData.mac.match(/.{2}/g)!, byte => parseInt(byte, 16));
    return await crypto.subtle.verify('HMAC', key, signatureBytes, encoder.encode(message));
  } catch (err) {
    console.error('Instamojo MAC verification error:', err);
    return false;
  }
}

async function requestUser(req: Request) {
  const match = (req.headers.get('authorization') || '').match(/^Bearer (.+)$/i);
  if (!match) return null;
  const { data, error } = await supabase.auth.getUser(match[1]);
  return error ? null : data.user;
}

function jsonError(message: string, status: number) {
  return new Response(JSON.stringify({ success: false, error: message }), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

// Provider signatures/status checks precede this trusted, atomic operation.
async function fulfillOrder(orderId: string, gateway: string, gatewayOrderId: string, gatewayPaymentId: string,
  amountPaise: number, currency: string, paymentMethod?: string) {
  const { data: tx, error: lookupError } = await supabase.from('PaymentTransaction').select('*').eq('orderId', orderId).maybeSingle();
  if (lookupError) throw new Error('Unable to read payment ledger');
  if (!tx) return false;
  if (!tx.userId || tx.gateway !== gateway || !gatewayPaymentId ||
    !Number.isSafeInteger(amountPaise) || tx.amountPaise !== amountPaise ||
    currency !== tx.currency || currency !== 'INR' ||
    (tx.gatewayOrderId && gatewayOrderId && tx.gatewayOrderId !== gatewayOrderId)) {
    throw new Error('Payment does not match the original order');
  }
  const { data, error } = await supabase.rpc('fulfill_order_atomic', {
    p_order_id: orderId, p_gateway: gateway, p_gateway_order_id: gatewayOrderId,
    p_gateway_payment_id: gatewayPaymentId, p_payment_method: paymentMethod || null,
  });
  if (error || !data?.success) throw new Error('Payment access could not be granted');
  return true;
}

// Main Deno Request Handler
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  const url = new URL(req.url);
  // Universal path matching: strips /functions/v1/<any-function-name> and optional /api prefix
  const rawPath = url.pathname.replace(/^\/functions\/v1\/[^/]+/, '').replace(/^\/api/, '');
  const path = rawPath.replace(/\/+$/, '') || '/';

  const hasCashfreeSig = req.headers.has('x-webhook-signature');
  const contentType = req.headers.get('content-type') || '';

  // 1. Instamojo Webhook (Direct path OR auto-detected by application/x-www-form-urlencoded POST)
  if (
    path.includes('/instamojo') ||
    path.includes('/instamoj') ||
    (!hasCashfreeSig && req.method === 'POST' && contentType.includes('application/x-www-form-urlencoded'))
  ) {
    try {
      const formData = await req.formData();
      const postData: Record<string, string> = {};
      for (const [key, val] of formData.entries()) {
        postData[key] = String(val);
      }

      if (!postData.mac) return jsonError('Invalid webhook signature', 403);
      if (postData.mac) {
        const isValid = await verifyInstamojoMac(postData);
        if (!isValid) {
          return new Response(JSON.stringify({ error: 'Invalid Instamojo MAC signature' }), {
            status: 403,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }

        const paymentId = postData.payment_id;
        const paymentRequestId = postData.payment_request_id;
        const status = postData.status;
        const eventId = `im_evt_${paymentId}_${status}`;

        if (status === 'Credit' && paymentRequestId && paymentId) {
          const { data, error } = await supabase.from('PaymentTransaction').select('orderId')
            .eq('gatewayOrderId', paymentRequestId).maybeSingle();
          if (error) throw new Error('Unable to resolve payment order');
          if (data?.orderId) await fulfillOrder(data.orderId, 'INSTAMOJO', paymentRequestId, paymentId,
            Math.round(Number(postData.amount) * 100), 'INR');
        }

        return new Response(JSON.stringify({ status: 'ok', eventId, received: true }), {
          status: 200,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
    } catch (err: any) {
      return new Response(JSON.stringify({ error: 'The request could not be completed. Please try again.' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
  }

  // 2. Cashfree Webhook
  if (path.includes('/cashfree') || hasCashfreeSig) {
    try {
      const signature = req.headers.get('x-webhook-signature') || '';
      const timestamp = req.headers.get('x-webhook-timestamp') || '';
      const rawBody = await req.text();

      const isValid = await verifyCashfreeSignature(signature, timestamp, rawBody);
      if (!isValid) {
        return new Response(JSON.stringify({ error: 'Invalid Cashfree signature' }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const payload = JSON.parse(rawBody || '{}');
      const eventType = payload.type || 'PAYMENT_WEBHOOK';
      const data = payload.data || {};
      const orderData = data.order || {};
      const paymentData = data.payment || {};
      const orderId = orderData.order_id;
      const paymentId = paymentData.cf_payment_id;
      const eventId = `cf_evt_${orderId}_${paymentId}_${eventType}`;

      if (orderId && paymentId && paymentData.payment_status === 'SUCCESS') {
        await fulfillOrder(orderId, 'CASHFREE', String(orderData.cf_order_id || ''), String(paymentId),
          Math.round(Number(paymentData.payment_amount) * 100), paymentData.payment_currency || orderData.order_currency);
      }

      return new Response(JSON.stringify({ status: 'ok', eventId, received: true }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } catch (err: any) {
      return new Response(JSON.stringify({ error: 'The request could not be completed. Please try again.' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
  }

  // 3. Health check or Root Ping
  if (path === '/' || path === '/health' || path === '') {
    return new Response(
      JSON.stringify({
        status: 'online',
        service: 'Tony Prakash Music API (Supabase Edge Backend)',
        function: 'hyper-responder',
        timestamp: new Date().toISOString(),
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // 4. Payments Config
  if (path.includes('/payments/config')) {
    return new Response(
      JSON.stringify({
        paymentsPaused: false,
        gateways: {
          cashfree: {
            enabled: Boolean(CASHFREE_APP_ID && CASHFREE_SECRET_KEY),
            environment: CASHFREE_ENV,
          },
          instamojo: {
            enabled: Boolean(INSTAMOJO_API_KEY && INSTAMOJO_AUTH_TOKEN),
            environment: 'PRODUCTION',
          },
        },
        pricing: PRICING,
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // 5. Create Unified Order
  if (path.includes('/payments/create-unified-order') && req.method === 'POST') {
    try {
      const identity = await requestUser(req);
      if (!identity?.email) return jsonError('Sign in before purchasing', 401);

      const body = await req.json();
      const { itemType, trackId, gateway, customerName, customerPhone } = body;
      const customerEmail = identity.email;
      if (!['VIP_PASS', 'TRACK'].includes(itemType) || !['CASHFREE', 'INSTAMOJO'].includes(gateway)) {
        return jsonError('Invalid product or gateway', 400);
      }
      const { data: allowed, error: limitError } = await supabase.rpc('consume_payment_request_limit', { p_user_id: identity.id });
      if (limitError) return jsonError('Checkout is temporarily unavailable', 503);
      if (!allowed) return jsonError('Too many checkout attempts. Try again later.', 429);
      if (itemType === 'TRACK') {
        if (typeof trackId !== 'string') return jsonError('A track is required', 400);
        const { data: track, error } = await supabase.from('Track').select('id').eq('id', trackId)
          .eq('status', 'PUBLISHED').eq('rightsConfirmed', true).maybeSingle();
        if (error) return jsonError('Unable to validate the selected track', 503);
        if (!track) return jsonError('Track is unavailable', 404);
      }
      const { data: buyer, error: buyerError } = await supabase.from('User').select('id').eq('id', identity.id).maybeSingle();
      if (buyerError || !buyer) return jsonError('Your account profile is unavailable. Please sign in again.', 409);

      const isVip = itemType === 'VIP_PASS';
      let amountRupees = isVip ? PRICING.vipPassRupees : PRICING.trackRupees;
      // Instamojo enforces a strict platform minimum of ₹9.00
      if (gateway === 'INSTAMOJO' && amountRupees < 9) {
        amountRupees = 9;
      }
      const amountPaise = amountRupees * 100;
      const orderId = `tp_${isVip ? 'vip' : 'trk'}_${crypto.randomUUID()}`;

      // Insert transaction into PostgreSQL
      const { error: insertError } = await supabase.from('PaymentTransaction').insert({
        id: crypto.randomUUID(),
        userId: identity.id,
        orderId,
        gateway,
        itemType,
        trackId: itemType === 'TRACK' ? trackId : null,
        amountPaise,
        currency: 'INR',
        status: 'PENDING',
        customerName,
        customerEmail,
        customerPhone,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      if (insertError) return jsonError('Unable to save your order. Please try again.', 503);

      if (gateway === 'CASHFREE') {
        const cfUrl = CASHFREE_ENV === 'PROD' ? 'https://api.cashfree.com/pg/orders' : 'https://sandbox.cashfree.com/pg/orders';
        const cfRes = await fetch(cfUrl, {
          method: 'POST',
          headers: {
            'x-client-id': CASHFREE_APP_ID,
            'x-client-secret': CASHFREE_SECRET_KEY,
            'x-api-version': '2023-08-01',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            order_id: orderId,
            order_amount: amountRupees,
            order_currency: 'INR',
            customer_details: {
              customer_id: `cust_${Date.now()}`,
              customer_name: customerName || 'Customer',
              customer_email: customerEmail || 'customer@tonyprakash.com',
              customer_phone: customerPhone?.replace(/[^0-9]/g, '').slice(-10) || '9876543210',
            },
            order_meta: {
              return_url: `https://tony-prakash-music.vercel.app/payment-return?order_id={order_id}&gateway=cashfree`,
              notify_url: `https://mrehomunxqccvcwpkwxd.supabase.co/functions/v1/hyper-responder/payments/cashfree-webhook`,
            },
            order_note: isVip ? "Tony's VIP Pass" : 'Studio Minus-One Track',
          }),
        });

        const cfData = await cfRes.json();
        if (!cfRes.ok || !cfData.payment_session_id || !cfData.cf_order_id) {
          await supabase.from('PaymentTransaction').update({ status: 'FAILED', updatedAt: new Date().toISOString() }).eq('orderId', orderId);
          return jsonError('The payment provider could not create your checkout. Please try again.', 502);
        }
        const { error: updateError } = await supabase.from('PaymentTransaction')
          .update({ gatewayOrderId: String(cfData.cf_order_id), updatedAt: new Date().toISOString() }).eq('orderId', orderId);
        if (updateError) return jsonError('Unable to prepare your checkout', 503);
        return new Response(
          JSON.stringify({
            success: true,
            orderId,
            cfOrderId: cfData.cf_order_id,
            paymentSessionId: cfData.payment_session_id,
            amount: amountRupees,
          }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      } else if (gateway === 'INSTAMOJO') {
        let phone = customerPhone?.replace(/[^0-9]/g, '').slice(-10) || '';
        if (!phone || phone.length !== 10 || /^(\d)\1{9}$/.test(phone)) phone = '9876543210';

        const imFormData = new URLSearchParams({
          amount: String(amountRupees),
          purpose: isVip ? "VIP Lifetime Pass" : "Studio Minus-One Track",
          buyer_name: customerName || 'Customer',
          email: customerEmail || 'customer@tonyprakash.com',
          phone,
          redirect_url: `https://tony-prakash-music.vercel.app/payment-return?order_id=${encodeURIComponent(orderId)}&gateway=instamojo`,
          webhook: `https://mrehomunxqccvcwpkwxd.supabase.co/functions/v1/hyper-responder/payments/instamojo-webhook`,
          allow_repeated_payments: 'false',
          send_email: 'false',
          send_sms: 'false',
        });

        const imRes = await fetch('https://www.instamojo.com/api/1.1/payment-requests/', {
          method: 'POST',
          headers: {
            'X-Api-Key': INSTAMOJO_API_KEY,
            'X-Auth-Token': INSTAMOJO_AUTH_TOKEN,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: imFormData.toString(),
        });

        const imData = await imRes.json();
        const paymentReq = imData.payment_request || imData;

        if (!imRes.ok || !imData.success || !paymentReq?.longurl) {
          let errorMessage = 'Instamojo failed to create payment link.';
          if (imData.message) {
            if (typeof imData.message === 'object') {
              errorMessage = Object.entries(imData.message)
                .map(([field, errs]) => `${field}: ${Array.isArray(errs) ? errs.join(', ') : errs}`)
                .join('; ');
            } else {
              errorMessage = String(imData.message);
            }
          }
          console.error('Instamojo creation failed:', errorMessage, imData);
          return new Response(
            JSON.stringify({ success: false, error: errorMessage }),
            { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }

        const { error: updateError } = await supabase.from('PaymentTransaction')
          .update({ gatewayOrderId: paymentReq.id, updatedAt: new Date().toISOString() }).eq('orderId', orderId);
        if (updateError) return jsonError('Unable to prepare your checkout', 503);

        return new Response(
          JSON.stringify({
            success: true,
            orderId,
            paymentRequestId: paymentReq.id,
            paymentUrl: paymentReq.longurl,
            amount: amountRupees,
          }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    } catch (err: any) {
      return new Response(
        JSON.stringify({ success: false, error: 'The request could not be completed. Please try again.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
  }

  // 6. Verify Unified Payment
  if (path.includes('/payments/verify-unified-payment') && req.method === 'POST') {
    try {
      const identity = await requestUser(req);
      if (!identity) return jsonError('Authentication required', 401);
      const body = await req.json();
      const { orderId, gateway } = body;

      if (typeof orderId !== 'string' || !orderId || orderId.length > 200) {
        return new Response(JSON.stringify({ success: false, message: 'Order ID is required' }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // 1. Check local database record first
      const { data: tx, error: transactionError } = await supabase
        .from('PaymentTransaction')
        .select('*')
        .eq('orderId', orderId)
        .eq('userId', identity.id)
        .maybeSingle();
      if (transactionError) return jsonError('Unable to check your order', 503);
      if (!tx) return jsonError('Order not found', 404);
      if (gateway && gateway !== tx.gateway) return jsonError('Gateway does not match the order', 400);

      if (tx.status === 'SUCCESS') {
        return new Response(JSON.stringify({
          success: true,
          status: 'SUCCESS',
          message: 'Payment confirmed successfully!',
          orderId,
          itemType: tx.itemType,
        }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // 2. Direct Cashfree Gateway Status Fallback
      if (tx.gateway === 'CASHFREE' && CASHFREE_APP_ID && CASHFREE_SECRET_KEY) {
        try {
          const cfUrl = CASHFREE_ENV === 'PROD'
            ? `https://api.cashfree.com/pg/orders/${orderId}`
            : `https://sandbox.cashfree.com/pg/orders/${orderId}`;

          const cfRes = await fetch(cfUrl, {
            headers: {
              'x-client-id': CASHFREE_APP_ID,
              'x-client-secret': CASHFREE_SECRET_KEY,
              'x-api-version': '2023-08-01',
            },
          });

          if (cfRes.ok) {
            const cfData = await cfRes.json();
            if (cfData.order_status === 'PAID') {
              const paymentResponse = await fetch(`${cfUrl}/payments`, {
                headers: { 'x-client-id': CASHFREE_APP_ID, 'x-client-secret': CASHFREE_SECRET_KEY, 'x-api-version': '2023-08-01' },
              });
              if (!paymentResponse.ok) return jsonError('Unable to verify the payment', 502);
              const payments = await paymentResponse.json();
              const paid = Array.isArray(payments) ? payments.find(payment => payment.payment_status === 'SUCCESS' &&
                Math.round(Number(payment.payment_amount) * 100) === tx.amountPaise && payment.payment_currency === tx.currency) : null;
              if (!paid?.cf_payment_id || cfData.order_id !== orderId) return jsonError('Payment does not match the order', 409);
              await fulfillOrder(orderId, 'CASHFREE', String(cfData.cf_order_id || ''), String(paid.cf_payment_id),
                Math.round(Number(cfData.order_amount) * 100), cfData.order_currency);

              return new Response(JSON.stringify({
                success: true,
                status: 'SUCCESS',
                message: 'Payment confirmed successfully!',
                orderId,
                itemType: tx?.itemType || 'VIP_PASS',
              }), {
                headers: { ...corsHeaders, 'Content-Type': 'application/json' },
              });
            }
          }
        } catch (cfErr) {
          console.error('Direct Cashfree lookup error:', cfErr);
        }
      }

      // 3. Direct Instamojo Gateway Status Fallback
      const paymentReqId = tx.gatewayOrderId;
      if (tx.gateway === 'INSTAMOJO' && paymentReqId && INSTAMOJO_API_KEY && INSTAMOJO_AUTH_TOKEN) {
        try {
          const imRes = await fetch(`https://www.instamojo.com/api/1.1/payment-requests/${paymentReqId}/`, {
            headers: {
              'X-Api-Key': INSTAMOJO_API_KEY,
              'X-Auth-Token': INSTAMOJO_AUTH_TOKEN,
            },
          });

          if (imRes.ok) {
            const imData = await imRes.json();
            const pr = imData.payment_request || imData;
            if (pr.status === 'Completed') {
              const paymentId = pr.payments?.find(payment => payment.status === 'Credit')?.payment_id;
              if (!paymentId) return jsonError('No successful payment found for this order', 409);
              console.log(`Direct Instamojo verification confirmed order ${orderId} is Completed! Fulfilling now...`);
              await fulfillOrder(orderId, 'INSTAMOJO', String(paymentReqId), String(paymentId), Math.round(Number(pr.amount) * 100), 'INR');

              return new Response(JSON.stringify({
                success: true,
                status: 'SUCCESS',
                message: 'Payment confirmed successfully!',
                orderId,
                itemType: tx?.itemType || 'VIP_PASS',
              }), {
                headers: { ...corsHeaders, 'Content-Type': 'application/json' },
              });
            }
          }
        } catch (imErr) {
          console.error('Direct Instamojo lookup error:', imErr);
        }
      }

      // 4. If transaction exists but not yet marked SUCCESS and not yet confirmed by gateway API
      if (tx) {
        return new Response(JSON.stringify({
          success: false,
          status: tx.status,
          message: 'Payment is being processed by the bank. Please hold on a moment...',
          orderId,
        }), {
          status: 200,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // 5. If order row hasn't synced yet (network race condition), return PENDING 200 (never 404)
      return new Response(JSON.stringify({
        success: false,
        status: 'PENDING',
        message: 'Order status is synchronizing, please wait...',
        orderId,
      }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } catch (err: any) {
      return new Response(JSON.stringify({ success: false, error: 'The request could not be completed. Please try again.' }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
  }

  // 7. Order Status Lookup
  if (path.includes('/payments/order/') && req.method === 'GET') {
    try {
      const identity = await requestUser(req);
      if (!identity) return jsonError('Authentication required', 401);
      const orderId = path.split('/payments/order/')[1]?.replace(/\/+$/, '');
      const { data: tx, error } = await supabase
        .from('PaymentTransaction')
        .select('*')
        .eq('orderId', orderId)
        .eq('userId', identity.id)
        .single();

      if (!tx || error) {
        return new Response(JSON.stringify({ error: 'Order not found' }), {
          status: 404,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      return new Response(
        JSON.stringify({
          orderId: tx.orderId,
          gateway: tx.gateway,
          itemType: tx.itemType,
          amountPaise: tx.amountPaise,
          amountRupees: (tx.amountPaise || 0) / 100,
          status: tx.status,
          customerName: tx.customerName,
          customerEmail: tx.customerEmail,
          trackId: tx.trackId,
          createdAt: tx.createdAt,
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    } catch (err: any) {
      return new Response(JSON.stringify({ error: 'The request could not be completed. Please try again.' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
  }

  // 8. Admin Payments Dashboard
  if (path.includes('/admin/payments') && req.method === 'GET') {
    try {
      const authorization = req.headers.get('authorization') || '';
      const match = authorization.match(/^Bearer (.+)$/i);
      if (!match) {
        return new Response(JSON.stringify({ error: 'Authentication required' }), {
          status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { data: identity, error: authError } = await supabase.auth.getUser(match[1]);
      if (authError || !identity.user) {
        return new Response(JSON.stringify({ error: 'Invalid or expired session' }), {
          status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { data: profile, error: profileError } = await supabase.from('User')
        .select('role').eq('id', identity.user.id).single();
      if (profileError || profile?.role !== 'ADMIN') {
        return new Response(JSON.stringify({ error: 'Administrator privileges required' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const { data: transactions } = await supabase
        .from('PaymentTransaction')
        .select('*')
        .order('createdAt', { ascending: false });

      const txList = transactions || [];
      const successfulTx = txList.filter((t: any) => t.status === 'SUCCESS');
      const pendingTx = txList.filter((t: any) => t.status === 'PENDING');
      const failedTx = txList.filter((t: any) => t.status === 'FAILED' || t.status === 'CANCELLED');

      const totalRevenuePaise = successfulTx.reduce((acc: number, t: any) => acc + (t.amountPaise || 0), 0);
      const cashfreeSuccess = successfulTx.filter((t: any) => t.gateway === 'CASHFREE');
      const instamojoSuccess = successfulTx.filter((t: any) => t.gateway === 'INSTAMOJO');

      const summary = {
        totalSuccessful: successfulTx.length,
        totalRevenuePaise,
        totalRevenueRupees: totalRevenuePaise / 100,
        pendingPayments: pendingTx.length,
        failedPayments: failedTx.length,
        byGateway: {
          cashfree: {
            count: cashfreeSuccess.length,
            revenueRupees: cashfreeSuccess.reduce((acc: number, t: any) => acc + (t.amountPaise || 0), 0) / 100,
          },
          instamojo: {
            count: instamojoSuccess.length,
            revenueRupees: instamojoSuccess.reduce((acc: number, t: any) => acc + (t.amountPaise || 0), 0) / 100,
          },
          razorpay: { count: 0, revenueRupees: 0 },
        },
      };

      return new Response(
        JSON.stringify({
          summary,
          transactions: txList,
          purchases: [],
          subscriptions: [],
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    } catch (err: any) {
      return new Response(JSON.stringify({ error: 'The request could not be completed. Please try again.' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
  }

  return new Response(JSON.stringify({ error: 'Endpoint not found', path }), {
    status: 404,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
});
