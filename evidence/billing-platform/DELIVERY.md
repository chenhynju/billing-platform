# Billing Platform — local delivery, 2026-10-19

This is an independent source copy at `D:\appspace\billing-platform\F-U01`, with private origin `https://github.com/chenhynju/billing-platform`. Source TeamSpace code, local edits and historical documents were preserved in the copy. Source directory was not modified. Historical evidence is not acceptance of this new product.

## Changes and tradeoffs

The inherited `/billing` was a customer storefront (current plan/seat quota, sandbox purchase and an unsigned browser webhook simulator). It is now an operator console with catalog configuration, customer subscriptions, metered usage, coupons, invoices/refunds and reconciliation. Every admin route requires a live platform-admin database flag plus a verified membership in the selected client organization; an organization Owner alone is rejected by both server and UI. It does not claim knowledge of Codex's private implementation.

Fixed inherited build/runtime gaps: missing Prisma provider/customer/checkout/group fields, unregistered Stripe module, missing request augmentation, and lifecycle scanning real-provider subscriptions. Published plans are immutable; editable drafts use revision compare-and-swap to prevent editing during Stripe validation from publishing unchecked parameters. Unique code/price conflicts return a business conflict.

Amounts are integer minor units for new financial operations. Refund balance is reserved under organization row lock before Stripe I/O. Durable payload-bound operation keys survive network uncertainty. Mandatory financial audit failure rolls back the financial intent. Provider events use official raw-body verification, deduplication and current-state reconciliation; event receipt, subscription/entitlement/invoice/refund projections and audit share a transaction. Pending/unknown is never reported as paid/refunded. Unknown creations older than 23h stop automatic retry and require reconciliation/manual review.

Metered first release supports monthly, per-unit integer prices, sum meters and explicit upstream billable quantities. Discount first release supports a first-invoice percentage promotion code with cap/expiry. Multi-payment invoice refund allocation, tax calculation, tiered pricing and arbitrary cross-currency settlement are not implemented.

## Executed validation

| Validation | Result | Scope |
| --- | --- | --- |
| Locked dependency install | PASS | Node 22.20.0, pnpm 11.25.0, independent node_modules |
| Prisma validation/generation | PASS | Restored source model + billing model |
| Nest API build | PASS | Actual `build` script |
| API tests | 32/32 PASS | Provider fixtures + billing invariants |
| Web TypeScript | PASS | Includes draft editor and operator UI |
| Web lint | PASS | One inherited IM `<img>` advisory; billing hooks warnings fixed |
| Next.js build | PASS | Windows standard local output via `NEXT_LOCAL_BUILD=true`; Linux standalone is a CI gate |
| Web tenant-state tests | 2/2 PASS | Tenant cache invalidation and late response protection |
| Isolated Postgres + HTTP + signed webhook | 51/51 PASS | [Machine-readable results](postgres-http-acceptance.json) |
| Fresh initial migration | PASS | Separate synthetic database; `prisma migrate deploy`, no source/production DB |
| Browser operator login/configure/publish/edit | PASS | Actual local UI → Nest → Postgres; Stripe fixture, not an external price validation |
| Browser coupon create | PASS | Persisted ACTIVE coupon using synthetic provider |
| Browser refund and reconciliation | PASS | Synthetic invoice paid USD100, refunded USD70 → USD90, successful operation persisted and invoice projection updated |
| Browser organization Owner denial | PASS | Page says platform admin only; no billing menu |

Commands from actual scripts:

```powershell
pnpm --filter @teamspace/api exec prisma validate
pnpm --filter @teamspace/api exec prisma generate
pnpm --filter @teamspace/api run build
pnpm --filter @teamspace/api run test
pnpm --filter @teamspace/api run test:billing
pnpm --filter @teamspace/web run lint
pnpm --filter @teamspace/web exec tsc --noEmit
$env:NEXT_LOCAL_BUILD='true'
pnpm --filter @teamspace/web run build
pnpm --filter @teamspace/web run test
```

## Evidence boundaries

**PASS**: local business persistence, transaction/locking/rollback, non-superuser/no-BYPASSRLS isolation, HTTP validation/authorization, official SDK signature verification with generated fixture signatures, browser workflows.

**NOT_RUN**: real Stripe test-account Checkout/payment, real Meter invoice issuance, live coupon redemption races, real pending/failed refund settlement, Stripe Portal end-to-end, production migration/deployment and load/large-account reconciliation. These require independent provider configuration and acceptance; the copied source project's old live/sandbox evidence does not satisfy them.

The browser/API demo explicitly displays `Stripe 合成替身`. Private source `.env` files were quarantined in ignored `.source-local-backup/`; this copy uses independent local configuration and ports. Inherited auto-deployment workflows are disabled. No production credentials, roles, schema or funds were changed.

## Review pointers

- [Domain service](../../apps/api/src/modules/billing/platform-billing.service.ts)
- [Admin API](../../apps/api/src/modules/billing/platform-billing.controller.ts)
- [Stripe synchronization](../../apps/api/src/modules/billing/stripe.service.ts)
- [Operator UI](../../apps/web/src/app/(app)/billing/page.tsx)
- [Schema](../../apps/api/prisma/schema.prisma), [initial migration](../../apps/api/prisma/migrations/202610190001_billing_platform/migration.sql)
- [Acceptance runner](../../apps/api/scripts/acceptance-billing.cjs)

![Operator console / explicit fixture environment](billing-refund.jpg)
![Refund projection after reconciliation](billing-refund-result.jpg)
![Organization Owner refused](billing-owner-denied.jpg)


## Preserved TeamSpace / RuoYi-Vue foundation

The product retains TeamSpace multi-tenancy, organizations/workspaces, invitations, roles/menus/departments/posts, data scopes, audit, collaboration groups and resource permissions. Its design inspiration is the Chinese open-source rapid development tool RuoYi-Vue. Ordinary tenants retain their original dashboard; platform operators enter billing. The original organization/resource management modules and navigation remain available according to permissions.

The latest acceptance uses the **complete AppModule**, replacing only the Stripe provider boundary. The result is **51/51 PASS**: previous billing checks plus 19 workspace/resource/Owner checks. It verifies restricted project/task/file access, cross-organization rejection, grant READ-only behavior, revocation, authorized/denied WebSocket room access, sequential and concurrent last-effective-owner protection, and preserved role/department endpoints.

The full AppModule dependency graph was also initialized successfully. Existing TeamSpace historical evidence remains separate from these current results.

## GitHub CI verification

Independent Linux CI passed on source commit `737ac9c`: https://github.com/chenhynju/billing-platform/actions/runs/39254287227 . The workflow ran API/Web lint, Linux build (including standalone), API/Web tests, fresh migration and full-application isolated acceptance. This closes the Linux build gate; real Stripe payments and production remain NOT_RUN.
