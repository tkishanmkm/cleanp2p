# WAYONES OAuth login and first-time signup — 2026-12-01

## Requested behavior

Google and Discord buttons on both `/login` and `/signup` use the same Supabase OAuth redirect. An existing provider identity signs in. A first-time provider identity is created by Supabase Auth and routed through mandatory first-login onboarding. OAuth does not require the email/password hCaptcha challenge or a separately typed provider email.

## Application changes

- Simplified `handleOAuthSignIn` in `src/components/auth/auth-form.tsx`: both modes directly call `signInWithOAuth` for Google/Discord.
- Removed OAuth-only requirements for a typed email, hCaptcha token, and signup-mode CAPTCHA permit request. The email/password path still requires hCaptcha and its existing registration proof.
- Updated the verification label to make clear that hCaptcha is for email/password authentication only; Google and Discord skip it.
- Preserved first-login onboarding. The callback sends incomplete profiles to `/onboarding`; onboarding still requires legal name, DOB/age policy, security setup, explicit Terms acceptance and Privacy Notice acceptance before protected app features and wallet provisioning become available.

## Supabase migration applied

- Applied migration: `20261201143527_allow_verified_oauth_signup_without_captcha`.
- The `auth.users` BEFORE INSERT guard still checks the platform signup, emergency and maintenance flags.
- Only `google` and `discord` OAuth provider identities are permitted by this provider branch.
- A provider-confirmed email remains mandatory (`email_confirmed_at IS NOT NULL`).
- OAuth no longer needs an email-hash row in `oauth_registration_permits`.
- Email/password registration still requires its existing one-time registration proof and hCaptcha flow.
- Verified after migration: trigger remains attached; trigger function remains postgres-owned SECURITY DEFINER with empty `search_path`; OAuth CAPTCHA permit error marker is absent; provider email verification check remains present.

## New-user signup controls

Read-only database state in `paxonesflow` at verification:
- `public.system_settings.prevent_new_signups = false`
- `public.system_settings.emergency_mode = false`
- `public.system_settings.maintenance_mode = false`

Therefore the application-level global signup gate is open. The separate hosted Supabase Auth Dashboard setting **Allow new users to sign up** was not readable through the available project/database inspection tools and still needs a manual confirmation. If it is disabled, existing users may sign in but new OAuth users cannot be created.

Google and Discord provider enablement/client credentials are also Dashboard configuration, not stored in the application migration. Confirm both providers are enabled.

## Domain and callback

No purchased custom domain is required. The current production callback origin used by the application is `https://wayones.onrender.com`. Add/retain `https://wayones.onrender.com/auth/callback` in Supabase Auth's allowed redirect URLs, and keep the Supabase Auth provider callback URI registered with Google/Discord as shown in Supabase's provider setup. Local development should use the localhost callback on the local project URL configuration.

## Verification

- Auth/OAuth/registration/first-login contract tests: **13/13 passed**.
- TypeScript typecheck: **passed**.
- Next.js production build: **passed**, compiled, checked types, generated 34/34 pages, and completed build traces.
- Lint/build emitted existing repository warnings; no lint/build error stopped the build.
- No test OAuth account was created in production; no customer account or wallet was inserted as a test.

## Deployment status

The Supabase migration is applied. The application source changes are local and uncommitted; they are not yet live on Render/GitHub until reviewed and pushed to `main`. The current deployed login page will keep its previous frontend behavior until that code is deployed.

## Remaining operator check

Open Supabase Dashboard → Authentication → Sign In / Providers and verify:
1. **Allow new users to sign up** is ON.
2. Google provider is enabled and its client credentials are saved.
3. Discord provider is enabled and its client credentials are saved.
4. Site URL / allowed redirect URLs include the current Render origin and `/auth/callback`.

Do not disable Supabase Auth CAPTCHA globally to achieve this behavior; the email/password registration and login flow still uses hCaptcha.
