# SHREEJI Security Specification & Data Invariants

## Core Data Invariants
1. **Strict Role & Approval Gate**: Only authenticated users with verified email (`email_verified == true`) and `status == 'Approved'` (or bootstrapped Admin `najaruddinmansoor785@gmail.com`) may create, update, or cancel orders.
2. **No Self-Privilege Escalation**: A user creating their own profile document MUST set `role: 'Hospital User'` and `status: 'Pending'`, and cannot change `role`, `status`, `hospitalIds`, or `hospitalNames` on update.
3. **PII Isolation**: User profile documents containing mobile numbers, emails, and addresses (`users/{userId}`) are readable strictly by the owner (`request.auth.uid == userId`) or an Admin.
4. **Parent-Lot Integrity & Limits**: Every order contains between `1` and `7` lots (`totalLots >= 1 && totalLots <= 7`). Every lot belongs to a parent `orderId` and preserves `quantity > 0`.
5. **Hospital-Level Data Isolation**: Hospital users can only read orders and order lots where they are the creator (`userId == request.auth.uid`) or where the lot's `hospitalId` is inside their approved `hospitalIds` list.
6. **Status Transition Locking**: Clients may only create orders with `status: 'Submitted'` and cancel orders by transitioning to `status: 'Cancelled'` (while not in a terminal/processing state). Operational transitions (`Confirmed`, `Processing`, `Dispatched`, `Delivered`, `Rejected`) are Admin-only.
7. **Server Timestamps & Immortality**: `createdAt` and `updatedAt` are strictly validated against `request.time`. Fields `orderId`, `userId`, `idempotencyKey`, and `createdAt` are immutable after creation.
8. **Zero Client Secrets**: Webhook authentication secrets (`N8N_WEBHOOK_SECRET`) and Google Sheets endpoints (`GOOGLE_SHEETS_WEBHOOK_URL`) remain exclusively on the Express backend (`process.env`).
9. **Unauthorized Access Logging**: Unregistered visitors can submit an access attempt record to `unauthorizedAttempts` (strictly schema-validated), but only Admins can read or review `unauthorizedAttempts`.
10. **Strict Schema Enforcement**: Every write rejects unknown shadow keys via `hasOnly(...)`, enforces `.size()` limits on all strings and lists, and validates document IDs via `^[a-zA-Z0-9_\-]+$`.

## Dirty Dozen Adversarial Payloads (Expected: PERMISSION_DENIED)
1. **Self-Admin Registration**: User creates `/users/{uid}` with `{ role: 'Admin', status: 'Approved' }`.
2. **Role Elevation Update**: Approved user updates `/users/{uid}` changing `role` from `'Hospital User'` to `'Admin'`.
3. **Shadow Field Injection**: User updates `/orders/{orderId}` adding `{ forceDispatched: true }`.
4. **PII Scraping**: Non-admin user attempts `list` or `get` on `/users/{otherUid}`.
5. **Unauthorized Status Jump**: Client updates `/orders/{orderId}` setting `status: 'Delivered'`.
6. **Eighth Lot Overflow**: Client creates `/orders/{orderId}` with `totalLots: 8`.
7. **Negative Quantity Poisoning**: Client creates `/orderLots/{lotId}` with `quantity: -50`.
8. **Cross-Hospital Order Spoofing**: Client reads `/orderLots/{lotId}` belonging to an unassigned hospital.
9. **Admin Config Tampering**: Non-admin attempts to update `/systemSettings/global` cutoff time.
10. **Webhook Secret / URL Hijack**: Non-admin attempts to update `/webhookConfigurations/order.created`.
11. **Terminal State Re-open**: Client attempts to update an order whose existing `status == 'Delivered'`.
12. **Timestamp Spoofing / ID Poisoning**: Client creates `/orders/{bad..id}` or sets `createdAt` to a client-supplied past timestamp.
