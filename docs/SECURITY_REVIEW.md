# Website security review

Reviewed on 28 November 2026. The owner approved live remediation. Administrator role protection, payment-ledger access restrictions, and service-only fulfillment are now applied to production. The administrator password has been rotated and verified. Frontend and Edge Function publication remain blocked by provider access errors. The website still has production security blockers.

The assessment covered frontend and backend source, both Supabase Edge Functions, live database policies and grants, storage bucket configuration, dependency advisories, and isolated attack simulations. Database regression tests ran inside transactions that were rolled back. Live payment-provider settlement and a complete deployed-site penetration test remain unverified.

## Findings and fixes

| Severity | Finding | Prepared fix and current status |
| --- | --- | --- |
| Critical | Live self-profile UPDATE permissions allow changes to the administrator role. The signup trigger also trusts user-editable role metadata. | Restrict profile updates to name, phone, and avatar. Protect identity fields with a trigger. Resolve signup roles from server-controlled metadata. Role and signup protection are live. The final profile-column grants are staged until the matching frontend is deployed. |
| Critical | Live payment-ledger policies permit public SELECT, INSERT, and UPDATE. Public callers can also execute the privileged fulfillment RPC. Together these allow fabricated purchases and membership activation. | Remove the permissive policies, allow authenticated reads through ownership RLS, and reserve payment writes and fulfillment for trusted servers. Validate gateway and buyer under the fulfillment row lock. Payment-ledger isolation and service-only fulfillment are live. A service-only compatibility bridge resolves existing accounts for orders from the current deployed checkout. The final API release will remove that bridge and require authenticated order ownership. |
| Critical | The legacy Express Google endpoint accepts decoded, unverified JWTs and arbitrary client-supplied profile data. | Require a Google-signed ID token with the configured audience and verified email through Google's authentication library. Reject supplied profile-only identities. Local regression tests reject both forged-token and arbitrary-profile attempts. The Vercel frontend currently uses Supabase OAuth, while this flaw affects deployments exposing the Express endpoint. |
| Critical | Tracked source contains database credentials, an administrator-password bypass, and payment-provider test secrets. Deleted values remain in Git history. | Remove credential literals and password bypasses. Require environment configuration and production signing secrets. The administrator password was rotated, its legacy backend hash synchronized, new-password sign-in verified, and refresh sessions revoked. The replacement is saved only in the ignored admin.txt file. Database and affected provider credentials still require coordinated rotation. |
| High | Edge order lookup and verification previously lacked ownership checks. Checkout accepted an arbitrary email and could associate purchases with that account. | Require verified Supabase identity, bind purchases to the identity ID and email, and scope order queries to that ID. Cross-user requests return 404 in isolated tests. These changes require Edge deployment. |
| High | Payment fulfillment had a non-atomic fallback, synthetic payment IDs, incomplete amount checks, and weak order binding. | Require authoritative provider payment IDs, ledger gateway matching, exact paise amounts, INR currency, and successful atomic fulfillment. Browser success flags cannot grant access. Provider-verification code still needs a staging transaction before enabling live checkout. |
| High | Express webhooks acknowledged delivery before fulfillment and recorded successful processing before database writes finished. A transient failure could lose paid access permanently. | Await fulfillment and record completion afterward. Failure returns an error so the provider can retry. Failed notifications cannot overwrite an already-successful transaction. Regression tests verify failed processing remains retryable. |
| High | The live songs bucket is public. Full paid backing-track URLs are present in catalog data and the frontend bundle. A JavaScript preview timer cannot protect those files. | Still open. Paid originals need private storage, server-authorized short-lived signed URLs, and separate public preview files. Existing public URLs and cached copies need retirement. This needs a coordinated media and application migration that preserves free devotional playback. |
| Medium | Missing production JWT, session, and download secrets silently used shared source defaults. Download-token expiry and signatures were weakly checked. | Production startup requires configured signing secrets. Download signatures use constant-time comparison and finite expiry checks. Serving rechecks the current purchase, membership, publication, and rights state. Signed download URLs remain bearer credentials until expiry. Private original storage is still required. |
| Medium | Checkout could create unlimited provider orders. The browser's Content Security Policy permits inline scripts and eval. | Add a persistent per-account limit of 10 checkout attempts per 15 minutes, authentication throttling for Express, and no-store headers on sensitive responses. Remove script unsafe-inline and unsafe-eval, restrict framing, objects, and base URLs, and include Cashfree's documented frame origins. |
| Medium | Installed Vite and a build-time selector parser had published security advisories. | Update Vite to 6.4.5 and the vulnerable parser dependency. Current npm audits report zero known vulnerabilities for the root, frontend, and backend installations. |

Code also requires successful purchase status before the player or checkout presents paid access. The retired legacy payment endpoints return HTTP 410, closing their alternative verification paths and recursive order-dispatch bug. Checkout now requires sign-in.

## Files containing the fixes

- [Administrator permissions migration](../supabase/migrations/20261128141925_secure_admin_panel.sql)
- [Database security migration](../supabase/migrations/20261128150841_security_hardening.sql)
- [Primary Edge Function](../supabase/functions/hyper-responder/index.ts) and [API Edge Function](../supabase/functions/api/index.ts)
- [Authentication routes](../backend/src/routes/auth.routes.ts), [token resolution](../backend/src/middleware/auth.ts), and [production secrets](../backend/src/security.ts)
- [Payment routes](../backend/src/routes/payment.routes.ts), [atomic fulfillment client](../backend/src/services/fulfillment.service.ts), and [download checks](../backend/src/routes/download.routes.ts)
- [Root deployment headers](../vercel.json) and [frontend deployment headers](../frontend/vercel.json)

## Verification

The security regression suite passed 101 checks.

- 23 database checks cover role escalation, password-hash access, cross-user isolation, public payment mutation, service-only fulfillment, repeated fulfillment, gateway mismatches, persistent checkout limits, and compatibility with existing-account legacy checkout orders. [Database tests](../scripts/verify_security_database.cjs)
- 26 Edge Function checks cover anonymous and cross-user requests, invalid signatures, amount mismatches, provider failures, throttling, and fulfillment failures across both function copies. [Edge tests](../scripts/verify_security_edge.cjs)
- 10 authentication checks cover forged and expired tokens, deleted accounts, database outages, and roles inflated in tokens or user metadata. [Authentication tests](../scripts/verify_security_auth.cjs)
- 13 backend route checks cover forged Google identities, order ownership, invalid callbacks, retry behavior, and retired endpoints. [Route tests](../scripts/verify_security_routes.cjs)
- 16 password recovery browser regression checks verify recovery-intent preservation during active sessions, suppression of `/account` redirects and OAuth callbacks, password mismatch validation, successful password updates via Supabase Auth, sign-in with replacement password, and expired recovery link handling. [Password recovery tests](../scripts/verify_password_recovery.cjs)
- 13 live email recovery checks against Supabase Auth (`mrehomunxqccvcwpkwxd`) exercise authenticated password changes, credential rotation, new password sign-in, rejection of old password, and fixture cleanup. [Live recovery tests](../scripts/verify_live_email_recovery.cjs)

The existing administrator suite also passed 18 database checks, 8 Edge authorization checks, and 21 browser checks. Browser checks use mocked Supabase responses and the production bundle with the prepared security headers. Backend and frontend production builds passed. Responsive mobile layout verification passed 125 checks across 9 device viewports.

## Live release status

The live database release applied the [administrator migration](../supabase/migrations/20261128141925_secure_admin_panel.sql), [security hardening](../supabase/migrations/20261128150841_security_hardening.sql), and [temporary checkout compatibility migration](../supabase/migrations/20261128154712_preserve_legacy_checkout.sql). Every public application table retained its record count. Payments, purchases, and memberships remain at zero.

The [final profile security migration](../supabase/migrations/20261128154717_finalize_profile_security.sql) is deliberately staged until the matching frontend and Edge Functions are live. It removes password-hash reads from browser clients and removes the temporary checkout compatibility bridge.

Live checks passed administrator sign-in, database administrator authorization, mobile homepage rendering without horizontal overflow, and payment configuration availability. Browser checks confirmed the deployed administrator page still has existing catalog field errors and missing admin endpoint responses. The prepared frontend changes address those failures and await deployment.

Vercel returned HTTP 403 for the connected team's project and provided a one-time team authorization link. Supabase returned HTTP 403 for listing the hosted project's Edge Functions. GitHub publication also lacks local credentials. Provider authorization is required to continue publication. The database password provides SQL access and cannot authorize Edge Function deployment.

[Database release script](../scripts/deploy_security_database.cjs) applies only the selected release phase inside a transaction, records applied migrations, and checks record counts. [Administrator rotation script](../scripts/rotate_admin_password.cjs) contains no embedded credentials and uses the ignored credential file.

## Production completion requirements

1. Restore provider deployment access, publish the matching frontend and Edge updates, and then apply the final profile security migration. Existing deployed code may use broad profile SELECT queries, so deploying only the password-hash column restriction can break profile loading. The new checkout code also requires the payment-limit RPC. Coordinate the release and verify sign-in, administrator access, and checkout afterward.
2. Rotate the exposed database password and affected provider secrets. Update every dependent deployment and maintenance environment. Revoke affected sessions and review authentication and database access logs. Rotation is required even after removing values from the current source.
3. Move paid originals to private storage and deliver them through server-authorized signed URLs. Produce public preview clips and retire exposed original URLs. Previously downloaded files cannot be recalled.
4. Confirm email verification is enabled in Supabase Auth. The migration removes the custom auto-confirmation trigger, while the dashboard Auth configuration controls whether confirmation is required.
5. Run a staging payment through the actual provider, replay its signed webhook, and confirm a single ledger payment grants the intended access exactly once. Confirm an expired or revoked entitlement loses download access.
6. Complete the password-recovery screen identified in the [production readiness audit](./PRODUCTION_READINESS_AUDIT.md). Resolved and verified: Addressed the recovery-state handling bug where navigating to `/auth?mode=reset` with an active session redirected to `/account`. Added `PASSWORD_RECOVERY` event handling in `frontend/src/context/AuthContext.tsx`, synchronous recovery mode initialization, and guarded auto-redirect and OAuth callback effects in `frontend/src/pages/Auth.tsx`. Implemented password mismatch validation, minimum 6-character length enforcement, credential updates via Supabase Auth `updateUser`, and expired token detection. Verified with 16 automated browser regression tests in `scripts/verify_password_recovery.cjs` and a separate hosted authenticated password-change script. Email recovery-link delivery and consumption remain unverified.

The Express deployment requires independent JWT_SECRET, SESSION_SECRET, and DOWNLOAD_TOKEN_SECRET values of at least 32 bytes. An independent 32-byte cryptographic SESSION_SECRET has been generated and configured in `backend/.env`, satisfying the requirement alongside existing JWT and download secrets. ADMIN_INITIAL_PASSWORD is required only for an intentional database seed, which remains destructive.

The bulk migration helper reruns older migrations. Use a migration-aware deployment path for this release and verify which versions are already applied before executing changes against production.

## Technical references

Google requires signature, audience, issuer, expiry, and email verification checks for backend sign-in. The implementation uses its authentication library. [Google backend authentication](https://developers.google.com/identity/sign-in/web/backend-auth)

Cashfree documents the SDK script, connection, and frame origins used in the updated policy. [Cashfree JavaScript SDK](https://github.com/cashfree/cashfree-js)

Supabase column privileges supplement RLS when sensitive fields share a user-readable table. [Supabase column security](https://supabase.com/docs/guides/database/postgres/column-level-security)


### Independent follow-up review

The live password script exercises password changes using a password-login session. Email delivery, recovery-link consumption, and recovery-session creation still require an end-to-end check. Rate-limited email requests fail verification. Cleanup is restricted to the generated fixture ID.

Playback history now uses actual previously played tracks. Clearing history removes the displayed history in both player panels, and replacing a queue no longer records unplayed songs. Error descriptions from URLSearchParams are displayed without a second URI decode.

The fullscreen lyrics renderer displays scrollable stanzas without timestamp-driven highlighting or automatic synchronization. Timed lyrics require a separate implementation and timing data. The original eight screenshots were unavailable in this review, so screenshot-by-screenshot visual equivalence remains unverified.

Follow-up verification passed both production builds and 262 automated checks, including 16 recovery browser checks with a percent-encoded error description, 21 admin browser checks, 127 responsive/player checks with history persistence and clearing, 23 database security checks, 18 admin database checks, 10 authentication checks, 13 backend route checks, 26 Edge Function checks, and 8 admin Edge checks. Database fixtures and migrations were rolled back. The live password-change script was syntax-checked only during this review. Actual email-link recovery remains unverified.
