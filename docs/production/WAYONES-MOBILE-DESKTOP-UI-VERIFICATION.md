# WAYONES — Mobile, Tablet & Desktop UI Verification Report

**Audit Date:** 2026-12-16  
**Framework & Tools Verified:** Playwright `1.65.1` (headless Chromium `1248`) + `@axe-core/playwright` (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`), backed by `next dev` + isolated local mock Supabase/Auth HTTP server (`127.0.0.1:54321`).

---

## 1. Accessibility & Responsive Bugs Found and Fixed in This Audit

1. **Privacy Notice & Footer Dark-Mode Contrast Failures (`WCAG 2.1 AA 1.4.3`):**
   - **Defect Found:** Automated `axe-core` scan of `/privacy` caught **16 serious `color-contrast` violations** (`3.59:1`–`4.18:1`, below the `4.5:1` threshold for normal text) caused by `text-slate-500` (`#64748b`) against dark surfaces (`#0f1423`, `#151a2d`, `#07090e`).
   - **Fix Applied:** Upgraded 12 affected elements in `src/app/policy/page.tsx` to `text-slate-600 dark:text-slate-400` and 2 elements in `src/components/layout/footer.tsx` to `text-slate-700 dark:text-slate-400`.
   - **Verification:** Re-ran Playwright WCAG check -> **0 violations** across `/login`, `/signup`, `/privacy`, and `/terms`.
2. **Cold Next.js Dev Compilation Timeout (`e2e/authenticated-workflows.spec.ts:235`):**
   - **Defect Found:** Quality-gate run timed out at `120_000ms` on route 11/12 during fresh Next.js route compilation inside `agentic-quality-gate.ps1`.
   - **Fix Applied:** Increased sequential route-walk timeout budget from `120_000` to `180_000` with zero relaxed assertions (`status < 500`, `body` visible, `0` page errors).
3. **XSS Removal in Settings 2FA QR Code & 320px Mobile Overflow (`src/app/settings/page.tsx`):**
   - Removed unused `dangerouslySetInnerHTML={{ __html: qrCodeSvg }}` branch so QR setup renders strictly via React `<QRCode />`.
   - Fixed intermittent `325px` overflow on `/settings` at `320x640` (`full-app-ui-wcag-audit.spec.ts:254`) by adding root `w-full max-w-full overflow-x-hidden`, `min-w-0 flex-1` on settings list item rows, `flex-wrap gap-2` on header label row, and `min-w-0 max-w-full` on category tab pills.
4. **Dark-Mode `--primary` Token & `/faq` WCAG 2.1 AA Contrast (`src/app/globals.css`, `src/app/faq/page.tsx`):**
   - **Defect Found:** Extended axe-core audit (`e2e/full-app-ui-wcag-audit.spec.ts`) caught `.text-primary` failing `color-contrast` on `/faq` because `.dark` `--primary: 250 80% 60%` yielded `3.44:1` on dark `#09090b` background.
   - **Fix Applied:** Updated `.dark` theme tokens in `src/app/globals.css` (`--primary: 250 92% 75%`, `--primary-foreground: 240 10% 3.9%`, `--ring: 250 92% 75%`, plus matching `--sidebar-*` tokens), achieving `6.68:1` on dark backgrounds and `6.02:1` on `bg-primary/10` pills while keeping light `:root` unchanged (`5.78:1`).
5. **Marketplace (`/buy` & `/sell`) Screen-Reader `button-name` & Contrast Fixes (`src/app/(dashboard)/buy/page.tsx`, `src/app/(dashboard)/sell/page.tsx`):**
   - **Defect Found:** Extended axe-core scan of `/buy` reported 4 critical `button-name` violations (`#tour-crypto-select`, sort `SelectTrigger`, `#tour-filter-btn`, refresh icon button) and 4 serious `color-contrast` violations (`bg-emerald-500`, `bg-rose-500`, `bg-white/20`, `text-purple-100/90`).
   - **Fix Applied:** Added localized `aria-label` attributes (`t('marketplacePage.allCoins')`, `t('marketplacePage.filterOffers')`, `t('uiText.refresh')`, `t('marketplacePage.sort')`), upgraded active pills/buttons to `bg-emerald-700`/`bg-rose-700`, changed the `ALL` header badge to `bg-[#452cc4] text-white`, and set price banner copy to `text-white`. Verified zero violations in both `test:i18n` and Playwright axe-core.

---

## 2. Viewport Matrix Coverage (`e2e/responsive-viewports-matrix.spec.ts`, `legal-responsive.spec.ts`, `authenticated-workflows.spec.ts`)

Every viewport mandated in Section 6.M passed horizontal-overflow validation (`scrollWidth <= clientWidth + 1`):

| Viewport (W × H) | Tested Routes | Overflow Status | Notes |
|---|---|---|---|
| `320 × 640` | `/`, `/login`, `/signup`, `/privacy`, `/terms`, `/faq` | **PASS (0 overflow)** | Mobile small-screen baseline |
| `360 × 800` | `/`, `/login`, `/signup`, `/privacy`, `/terms`, `/faq` | **PASS (0 overflow)** | Android standard phone |
| `375 × 812` | `/`, `/login`, `/signup`, `/privacy`, `/terms`, `/faq`, `/dashboard`, `/wallets`, `/buy`, `/settings`, Arabic RTL `/login` | **PASS (0 overflow)** | iOS compact + RTL mirroring verified |
| `390 × 844` | `/`, `/login`, `/signup`, `/privacy`, `/terms`, `/faq` | **PASS (0 overflow)** | Modern iOS standard |
| `430 × 932` | `/`, `/login`, `/signup`, `/privacy`, `/terms`, `/faq` | **PASS (0 overflow)** | Large phone |
| `768 × 1024` | `/`, `/login`, `/signup`, `/privacy`, `/terms`, `/faq`, `/dashboard`, `/wallets`, `/buy`, `/settings` | **PASS (0 overflow)** | Tablet portrait |
| `1024 × 768` | `/`, `/login`, `/signup`, `/privacy`, `/terms`, `/faq` | **PASS (0 overflow)** | Tablet landscape / compact laptop |
| `1280 × 800` | `/`, `/login`, `/signup`, `/privacy`, `/terms`, `/faq`, `/dashboard`, `/wallets`, `/buy`, `/settings` | **PASS (0 overflow)** | Standard laptop |
| `1440 × 900` | `/`, `/login`, `/signup`, `/privacy`, `/terms`, `/faq` | **PASS (0 overflow)** | Desktop |
| `1920 × 1080` | `/`, `/login`, `/signup`, `/privacy`, `/terms`, `/faq` | **PASS (0 overflow)** | Full HD widescreen |

---

## 3. Additional UI Verification Results

- **Full Playwright Suite inside `agentic-quality-gate.ps1` (`local-audit-logs/agentic-quality-gate-20261216-213704.md`):** **21/21 PASS** (covering `e2e/full-app-ui-wcag-audit.spec.ts` **4/4** across `/contact`, `/merchants`, `/support`, `/faq`, `/adminnarayan/login`, 12+ customer pages at `320x640`/`768x1024`/`1440x900`, core customer axe-core WCAG 2.1 A/AA checks on `/dashboard`, `/wallets`, `/transfer`, `/buy`, `/trades`, `/settings`, and Hindi/French/Spanish/Arabic RTL switching, alongside all 17 existing specs).
- **Static i18n & UI Contracts (`bun run test:i18n`):** **PASS** (`34/34` `i18n-language-switch`, template, corrupt-translation, priority-coverage, button-slot, presence, layout-contract checks).
- **Terminology Check:** Preserved WAYONES branding and "coin" customer-facing labels (`tests/` i18n & UI contract checks PASS).
- **Honest UI Scope Limitation:** Authenticated wallet/trade screens were exercised against the isolated mock Supabase server (`127.0.0.1:54321`), not live production customer sessions or live deposit/withdrawal broadcasts.
