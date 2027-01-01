import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import dns from 'dns';
import net from 'net';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const app = express();
const PORT = Number(process.env.PORT || 3000);

app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

// Lightweight in-memory rate limiter per IP for outbound proxy endpoints
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function rateLimit(maxPerMinute: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const entry = rateBuckets.get(ip);
    if (!entry || now > entry.resetAt) {
      rateBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
      return next();
    }
    if (entry.count >= maxPerMinute) {
      return res.status(429).json({
        success: false,
        message: 'Too many requests. Please wait a moment and try again.',
      });
    }
    entry.count += 1;
    return next();
  };
}

// Helper: Current date & time in a specific IANA timezone (default Asia/Kolkata)
function getZonedNow(timezone = 'Asia/Kolkata') {
  const now = new Date();
  let tz = 'Asia/Kolkata';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(now);
    tz = timezone;
  } catch {
    tz = 'Asia/Kolkata';
  }
  const dateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now); // YYYY-MM-DD

  const timeParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const hh = timeParts.find((p) => p.type === 'hour')?.value ?? '00';
  const mm = timeParts.find((p) => p.type === 'minute')?.value ?? '00';
  const ss = timeParts.find((p) => p.type === 'second')?.value ?? '00';

  const isoOffset = `${dateStr}T${hh}:${mm}:${ss}${tz === 'Asia/Kolkata' ? '+05:30' : ''}`;
  const currentMinutes = Number(hh) * 60 + Number(mm);

  return { dateStr, timeStr: `${hh}:${mm}`, fullTimeStr: `${hh}:${mm}:${ss}`, isoOffset, currentMinutes, timezone: tz };
}

function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function parseCutoffMinutes(hhmm: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm || '');
  if (!match) return 22 * 60;
  return Number(match[1]) * 60 + Number(match[2]);
}

function formatCutoff12h(hhmm: string): string {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm || '');
  if (!match) return hhmm;
  const h = Number(match[1]);
  const m = match[2];
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12).padStart(2, '0')}:${m} ${suffix}`;
}

function isPrivateOrBlockedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const norm = ip.toLowerCase();
    if (norm === '::1' || norm === '::' || norm.startsWith('fc') || norm.startsWith('fd') || norm.startsWith('fe80')) {
      return true;
    }
    if (norm.startsWith('::ffff:')) {
      return isPrivateOrBlockedIp(norm.replace('::ffff:', ''));
    }
  }
  return false;
}

async function validateExternalWebhookUrl(rawUrl: string): Promise<{ ok: boolean; reason?: string; parsed?: URL }> {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { ok: false, reason: 'Webhook URL is required.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'Invalid URL format.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: 'Only HTTPS or HTTP webhook URLs are allowed.' };
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname === '0.0.0.0' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return { ok: false, reason: 'Local/internal webhook hostnames are blocked for security.' };
  }
  if (net.isIP(hostname) && isPrivateOrBlockedIp(hostname)) {
    return { ok: false, reason: 'Private or loopback IP addresses are blocked for security.' };
  }
  try {
    const results = await dns.promises.lookup(hostname, { all: true });
    for (const r of results) {
      if (isPrivateOrBlockedIp(r.address)) {
        return { ok: false, reason: 'Webhook hostname resolves to a restricted private IP address.' };
      }
    }
  } catch {
    // Allow DNS failures to surface cleanly as network delivery errors or reject unreachable hosts
  }
  return { ok: true, parsed };
}

function signPayload(bodyStr: string): { signature: string | null; hasSecret: boolean } {
  const secret = process.env.N8N_WEBHOOK_SECRET || '';
  if (!secret) return { signature: null, hasSecret: false };
  const hmac = crypto.createHmac('sha256', secret).update(bodyStr).digest('hex');
  return { signature: `sha256=${hmac}`, hasSecret: true };
}

async function fetchWithSafeRedirects(
  initialUrl: string,
  init: { method: 'POST' | 'GET'; headers: Record<string, string>; body?: string },
  timeoutMs = 8000,
  maxHops = 2
): Promise<globalThis.Response> {
  let currentUrl = initialUrl;
  let method: 'POST' | 'GET' = init.method;
  let body: string | undefined = init.body;

  for (let hop = 0; hop <= maxHops; hop++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let resp: globalThis.Response;
    try {
      resp = await fetch(currentUrl, {
        method,
        headers: method === 'GET' ? { Accept: init.headers.Accept || 'application/json,text/plain;q=0.9' } : init.headers,
        body: method === 'GET' ? undefined : body,
        signal: controller.signal,
        redirect: 'manual',
      });
    } finally {
      clearTimeout(timeout);
    }

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location || hop === maxHops) {
        return resp;
      }
      const nextUrl = new URL(location, currentUrl).toString();
      const check = await validateExternalWebhookUrl(nextUrl);
      if (!check.ok || !check.parsed) {
        throw new Error(check.reason || 'Redirect target blocked for security.');
      }
      currentUrl = check.parsed.toString();
      // Standard HTTP semantics (critical for Google Apps Script 302 -> script.googleusercontent.com)
      if (resp.status === 301 || resp.status === 302 || resp.status === 303) {
        method = 'GET';
        body = undefined;
      }
      continue;
    }

    return resp;
  }

  throw new Error('Too many redirects while calling webhook.');
}

function formatWebhookError(status: number, body: string, targetUrl = ''): string {
  const snippet = body.slice(0, 260);
  const isGoogleScript = /script\.google\.com|script\.googleusercontent\.com/i.test(targetUrl);
  const isHtml = /<!doctype html|<html|window\['ppConfig'\]/i.test(body);

  if (status === 404 && /is not registered|execute workflow/i.test(body)) {
    return 'HTTP 404: This n8n webhook is not registered or active yet. Use the Production URL (/webhook/...) and switch the workflow to Active in n8n — or click "Execute workflow" in n8n right before testing a /webhook-test/ URL.';
  }
  if (isGoogleScript && status === 404) {
    if (/\/dev(\?|$)/i.test(targetUrl)) {
      return 'HTTP 404: That Apps Script URL ends in /dev (test link). Paste the deployed Web app URL ending in /exec from Deploy → Manage deployments.';
    }
    return 'HTTP 404: Google Apps Script deployment not found. Open your Sheet → Extensions → Apps Script → Deploy → Manage deployments, confirm an active Web app deployment exists (Execute as: Me, Who has access: Anyone), copy its exact /exec URL, paste it below, click Save Settings & Sheet, and test again.';
  }
  if (isGoogleScript && (status === 401 || status === 403 || isHtml)) {
    return `HTTP ${status}: Google Apps Script blocked the request. Redeploy the Web app with "Execute as: Me" and "Who has access: Anyone", then paste the active /exec URL and save.`;
  }
  return `HTTP ${status}: ${snippet}`;
}

function normalizeGoogleAppsScriptUrl(rawUrl: string): string {
  let cleaned = String(rawUrl || '').trim().replace(/^["']+|["']+$/g, '').trim();
  if (/^https:\/\/script\.google\.com\/macros\/u\/\d+\/s\//i.test(cleaned)) {
    cleaned = cleaned.replace(/\/macros\/u\/\d+\/s\//i, '/macros/s/');
  }
  if (/^https:\/\/script\.google\.com\/.*\/exec\/+$/i.test(cleaned)) {
    cleaned = cleaned.replace(/\/+$/, '');
  }
  return cleaned;
}

async function postJsonWithRetries(
  url: string,
  payload: Record<string, unknown>,
  maxAttempts = 3,
  eventId?: string
) {
  const bodyStr = JSON.stringify(payload);
  const { signature, hasSecret } = signPayload(bodyStr);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Shreeji-Event-Id': eventId || String(payload.event_id || ''),
    'X-Shreeji-Source': 'shreeji-order-portal',
  };
  if (hasSecret && signature) {
    headers['X-Shreeji-Signature'] = signature;
    headers['X-Shreeji-Secret'] = process.env.N8N_WEBHOOK_SECRET || '';
  }

  let lastStatus = 0;
  let lastBody = '';
  let lastError = '';
  let attemptCount = 0;

  const isGoogleScript = /script\.google\.com|script\.googleusercontent\.com/i.test(url);
  const timeoutMs = isGoogleScript ? 20000 : 10000;

  for (let i = 1; i <= maxAttempts; i++) {
    attemptCount = i;
    try {
      const resp = await fetchWithSafeRedirects(
        url,
        { method: 'POST', headers, body: bodyStr },
        timeoutMs,
        2
      );
      lastStatus = resp.status;
      const text = await resp.text();
      lastBody = text.slice(0, 1800);
      if (resp.ok) {
        const looksLikeHtml = /^\s*(<!doctype html|<html)/i.test(lastBody);
        if (isGoogleScript && looksLikeHtml) {
          lastError = 'Google Apps Script returned a sign-in/error page instead of JSON. Redeploy the Web App with "Execute as: Me" and "Who has access: Anyone".';
          break;
        }
        return {
          success: true,
          httpStatus: lastStatus,
          responseBody: lastBody || JSON.stringify({ success: true }),
          errorMessage: '',
          attemptCount,
        };
      }
      lastError = formatWebhookError(resp.status, lastBody, url);
      // Do not retry non-retryable 4xx client errors (400, 401, 403, 404, etc.)
      if (resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429) {
        break;
      }
    } catch (err) {
      const isAbort = err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message));
      lastError = isAbort
        ? isGoogleScript
          ? `Google Apps Script timed out after ${Math.round(timeoutMs / 1000)}s. Please retry sync from All Orders.`
          : `Webhook timed out after ${Math.round(timeoutMs / 1000)}s.`
        : err instanceof Error
          ? err.message
          : String(err);
      // On Apps Script timeouts, do not immediately retry into a potentially held ScriptLock / duplicate write
      if (isAbort && isGoogleScript) {
        break;
      }
    }
    if (i < maxAttempts) {
      await new Promise((r) => setTimeout(r, (isGoogleScript ? 1200 : 400) * i));
    }
  }

  return {
    success: false,
    httpStatus: lastStatus,
    responseBody: lastBody,
    errorMessage: lastError || 'Webhook delivery failed.',
    attemptCount,
  };
}

// ---------------------------------------------------------------------------
// API Routes
// ---------------------------------------------------------------------------

// Health & server-side configuration availability (never returns secret values)
app.get('/api/config/status', (_req: Request, res: Response) => {
  const now = getZonedNow('Asia/Kolkata');
  res.json({
    ok: true,
    serverTime: now,
    env: {
      webhookSecretConfigured: Boolean(process.env.N8N_WEBHOOK_SECRET),
      googleSheetsWebhookConfigured: Boolean(process.env.GOOGLE_SHEETS_WEBHOOK_URL),
    },
  });
});

// Server-side Asia/Kolkata cutoff validation
app.post('/api/time/check-cutoff', (req: Request, res: Response) => {
  const {
    action = 'place',
    orderDate,
    timezone = 'Asia/Kolkata',
    placementCutoff = '22:00',
    updateCutoff = '21:00',
    cancelCutoff = '20:00',
    orderStatus = 'Submitted',
    blockEditStatuses = ['Processing', 'Dispatched', 'Delivered', 'Cancelled', 'Rejected'],
    allowedOrderDaysAhead = 7,
    clientValidity = null,
  } = req.body || {};

  const now = getZonedNow(String(timezone));
  const tomorrow = addDaysYmd(now.dateStr, 1);

  const isNonAdminClient = Boolean(clientValidity && typeof clientValidity === 'object' && clientValidity.role !== 'Admin');
  const hhmmRe = /^(\d{2}):(\d{2})$/;

  const customPlacementCutoff = isNonAdminClient ? String(clientValidity.customPlacementCutoff || '').trim() : '';
  const customUpdateCutoff = isNonAdminClient ? String(clientValidity.customUpdateCutoff || '').trim() : '';
  const customCancelCutoff = isNonAdminClient ? String(clientValidity.customCancelCutoff || '').trim() : '';
  const customDaysRaw = isNonAdminClient ? Number(clientValidity.customAllowedDaysAhead) : NaN;

  const effectivePlacementCutoff = hhmmRe.test(customPlacementCutoff) ? customPlacementCutoff : String(placementCutoff);
  const effectiveUpdateCutoff = hhmmRe.test(customUpdateCutoff) ? customUpdateCutoff : String(updateCutoff);
  const effectiveCancelCutoff = hhmmRe.test(customCancelCutoff) ? customCancelCutoff : String(cancelCutoff);
  const effectiveDaysAhead =
    Number.isFinite(customDaysRaw) && customDaysRaw >= 1 && customDaysRaw <= 60
      ? Math.floor(customDaysRaw)
      : Math.max(1, Math.min(60, Number(allowedOrderDaysAhead) || 7));

  const maxDate = addDaysYmd(now.dateStr, effectiveDaysAhead);

  const targetDate = typeof orderDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(orderDate) ? orderDate : tomorrow;
  const cutoffStr = action === 'update' ? effectiveUpdateCutoff : action === 'cancel' ? effectiveCancelCutoff : effectivePlacementCutoff;
  const cutoffMins = parseCutoffMinutes(String(cutoffStr));
  const label = action === 'update' ? 'order update' : action === 'cancel' ? 'order cancellation' : 'order placement';

  // Per-client action enable/disable toggles (Admin controlled)
  if (isNonAdminClient) {
    if (action === 'place' && clientValidity.allowPlaceOrder === false) {
      return res.json({
        allowed: false,
        reason: 'Order placement is currently disabled for your account by Shreeji administration.',
        deadline: formatCutoff12h(String(cutoffStr)),
        serverTime: now,
        tomorrow,
        maxDate,
      });
    }
    if (action === 'update' && clientValidity.allowUpdateOrder === false) {
      return res.json({
        allowed: false,
        reason: 'Order updates are disabled for your account by Shreeji administration.',
        deadline: formatCutoff12h(String(cutoffStr)),
        serverTime: now,
        tomorrow,
        maxDate,
      });
    }
    if (action === 'cancel' && clientValidity.allowCancelOrder === false) {
      return res.json({
        allowed: false,
        reason: 'Order cancellation is disabled for your account by Shreeji administration.',
        deadline: formatCutoff12h(String(cutoffStr)),
        serverTime: now,
        tomorrow,
        maxDate,
      });
    }
  }

  // Operational status lock for update/cancel
  if ((action === 'update' || action === 'cancel') && Array.isArray(blockEditStatuses) && blockEditStatuses.includes(orderStatus)) {
    return res.json({
      allowed: false,
      reason: `Cannot ${action} an order with status "${orderStatus}". Contact Shreeji dispatch.`,
      deadline: formatCutoff12h(String(cutoffStr)),
      serverTime: now,
      tomorrow,
      maxDate,
    });
  }

  // Date window checks
  if (targetDate < now.dateStr) {
    return res.json({
      allowed: false,
      reason: `The ${label} deadline for ${targetDate} has already passed.`,
      deadline: formatCutoff12h(String(cutoffStr)),
      serverTime: now,
      tomorrow,
      maxDate,
    });
  }

  if (targetDate === now.dateStr) {
    return res.json({
      allowed: false,
      reason: `Same-day ${label} is closed after the previous day's ${formatCutoff12h(String(cutoffStr))} ${now.timezone} cutoff.`,
      deadline: formatCutoff12h(String(cutoffStr)),
      serverTime: now,
      tomorrow,
      maxDate,
    });
  }

  if (action === 'place' && targetDate > maxDate) {
    return res.json({
      allowed: false,
      reason: `Orders can only be placed up to ${effectiveDaysAhead} days in advance.`,
      deadline: maxDate,
      serverTime: now,
      tomorrow,
      maxDate,
    });
  }

  // Cutoff check for tomorrow's orders (must be placed/updated/cancelled before today's cutoff in Asia/Kolkata)
  if (targetDate === tomorrow && now.currentMinutes > cutoffMins) {
    return res.json({
      allowed: false,
      reason: `Today's ${label} cutoff of ${formatCutoff12h(String(cutoffStr))} (${now.timezone}) has passed for ${targetDate}.`,
      deadline: formatCutoff12h(String(cutoffStr)),
      serverTime: now,
      tomorrow,
      maxDate,
    });
  }

  // Per-client AERB NOC & assigned ordering validity/window checks (server-side Asia/Kolkata)
  if (isNonAdminClient && (action === 'place' || action === 'update')) {
    const nocNumber = String(clientValidity.aerbNocNumber || '').trim();
    const nocValidUntil = String(clientValidity.aerbNocValidUntil || '').trim();
    const orderValidUntil = String(clientValidity.orderValidUntil || '').trim();
    const windowStart = String(clientValidity.orderWindowStart || '').trim();
    const windowEnd = String(clientValidity.orderWindowEnd || '').trim();

    if (action === 'place' && (!nocNumber || !/^\d{4}-\d{2}-\d{2}$/.test(nocValidUntil))) {
      return res.json({
        allowed: false,
        reason: 'Your AERB NOC number and validity date must be registered by Shreeji administration before placing orders.',
        deadline: formatCutoff12h(String(cutoffStr)),
        serverTime: now,
        tomorrow,
        maxDate,
      });
    }
    if (nocValidUntil && /^\d{4}-\d{2}-\d{2}$/.test(nocValidUntil) && nocValidUntil < now.dateStr) {
      return res.json({
        allowed: false,
        reason: `Your AERB NOC expired on ${nocValidUntil}. Please renew your NOC to ${action === 'update' ? 'update' : 'place'} orders.`,
        deadline: nocValidUntil,
        serverTime: now,
        tomorrow,
        maxDate,
      });
    }
    if (orderValidUntil && /^\d{4}-\d{2}-\d{2}$/.test(orderValidUntil) && orderValidUntil < now.dateStr) {
      return res.json({
        allowed: false,
        reason: `Your client ordering validity expired on ${orderValidUntil}. Contact Shreeji administration.`,
        deadline: orderValidUntil,
        serverTime: now,
        tomorrow,
        maxDate,
      });
    }
    if (action === 'place') {
      const startMatch = hhmmRe.exec(windowStart);
      const endMatch = hhmmRe.exec(windowEnd);
      if (startMatch || endMatch) {
        const startMins = startMatch ? Number(startMatch[1]) * 60 + Number(startMatch[2]) : null;
        const rawEndMins = endMatch ? Number(endMatch[1]) * 60 + Number(endMatch[2]) : null;
        const endMins = rawEndMins === 0 && windowEnd === '00:00' ? 1440 : rawEndMins;
        if ((startMins !== null && now.currentMinutes < startMins) || (endMins !== null && now.currentMinutes > endMins)) {
          return res.json({
            allowed: false,
            reason: `Your assigned order placement window is ${startMatch ? formatCutoff12h(windowStart) : '12:00 AM'} – ${endMatch ? formatCutoff12h(windowEnd) : '11:59 PM'} (${now.timezone}).`,
            deadline: endMatch ? formatCutoff12h(windowEnd) : formatCutoff12h(String(cutoffStr)),
            serverTime: now,
            tomorrow,
            maxDate,
          });
        }
      }
    }
  }

  return res.json({
    allowed: true,
    reason: '',
    deadline: formatCutoff12h(String(cutoffStr)),
    serverTime: now,
    tomorrow,
    maxDate,
  });
});

// Outbound n8n webhook dispatcher (handles order.created, order.updated, order.cancelled, unauthorized.access, order.reminder)
app.post('/api/webhooks/dispatch', rateLimit(30), async (req: Request, res: Response) => {
  const { targetUrl, payload, retries = 3 } = req.body || {};

  if (!targetUrl || typeof targetUrl !== 'string') {
    return res.status(400).json({
      success: false,
      httpStatus: 0,
      errorMessage: 'No webhook URL configured for this event.',
      attemptCount: 0,
    });
  }

  const check = await validateExternalWebhookUrl(targetUrl);
  if (!check.ok || !check.parsed) {
    return res.status(400).json({
      success: false,
      httpStatus: 0,
      errorMessage: check.reason || 'Webhook URL validation failed.',
      attemptCount: 0,
    });
  }

  if (!payload || typeof payload !== 'object') {
    return res.status(400).json({
      success: false,
      httpStatus: 0,
      errorMessage: 'Webhook payload object is required.',
      attemptCount: 0,
    });
  }

  const eventId = typeof payload.event_id === 'string' && payload.event_id
    ? payload.event_id
    : `EVT-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  const result = await postJsonWithRetries(
    check.parsed.toString(),
    { ...payload, event_id: eventId },
    Math.max(1, Math.min(3, Number(retries) || 3)),
    eventId
  );

  return res.status(result.success ? 200 : 502).json({
    ...result,
    eventId,
  });
});

// Google Sheets synchronization endpoint (posts both ORDERS and ORDER LOTS payloads to configured Apps Script / n8n endpoint)
app.post('/api/sheets/sync', rateLimit(30), async (req: Request, res: Response) => {
  const {
    webhookUrl,
    googleSheetId,
    ordersSheetName = 'ORDERS',
    lotsSheetName = 'ORDER LOTS',
    clientsSheetName = 'CLIENTS',
    hospitalsSheetName = 'HOSPITALS',
    orderRow,
    lotRows,
    hospitalRows,
    mode = 'sync',
  } = req.body || {};

  const targetUrl = normalizeGoogleAppsScriptUrl(process.env.GOOGLE_SHEETS_WEBHOOK_URL || webhookUrl || '');
  if (!targetUrl) {
    return res.status(200).json({
      success: false,
      status: 'Not Configured',
      message: 'Paste your Google Apps Script Web App URL (ends in /exec) below — use the built-in Apps Script setup box to copy & deploy it in 2 minutes.',
    });
  }

  if (/docs\.google\.com\/spreadsheets/i.test(targetUrl)) {
    return res.status(mode === 'test' ? 200 : 400).json({
      success: false,
      status: 'Failed',
      message: 'That is a Google Sheet link, not an Apps Script URL. Put the Sheet link in "Google Sheet ID or URL" and paste the deployed Apps Script URL (ending in /exec) in the Webhook URL field.',
    });
  }

  if (/script\.google\.com\/home\/projects\//i.test(targetUrl)) {
    return res.status(mode === 'test' ? 200 : 400).json({
      success: false,
      status: 'Failed',
      message: 'That is the Apps Script editor link, not the deployed Web App URL. Click Deploy → Manage deployments and copy the Web app URL ending in /exec.',
    });
  }

  const check = await validateExternalWebhookUrl(targetUrl);
  if (!check.ok || !check.parsed) {
    return res.status(mode === 'test' ? 200 : 400).json({
      success: false,
      status: 'Failed',
      message: check.reason || 'Invalid Google Sheets sync URL.',
    });
  }

  const eventName =
    mode === 'test'
      ? 'sheets.test'
      : mode === 'recount'
        ? 'sheets.recount_lots'
        : mode === 'push_hospitals'
          ? 'sheets.push_hospitals'
          : 'sheets.sync';

  const isAdminCheckMode = mode === 'test' || mode === 'recount' || mode === 'push_hospitals';
  const now = getZonedNow('Asia/Kolkata');
  const payload = {
    event: eventName,
    event_id: `SHS-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    timestamp: now.isoOffset,
    timezone: 'Asia/Kolkata',
    spreadsheet_id: String(googleSheetId || ''),
    sheets: {
      orders_tab: String(ordersSheetName),
      lots_tab: String(lotsSheetName),
      clients_tab: String(clientsSheetName),
      hospitals_tab: String(hospitalsSheetName),
      summary_tab: 'LOT SUMMARY',
    },
    order_row: mode === 'recount' || mode === 'push_hospitals' ? null : orderRow || null,
    lot_rows: mode === 'recount' || mode === 'push_hospitals' ? [] : Array.isArray(lotRows) ? lotRows : [],
    hospital_rows: mode === 'push_hospitals' && Array.isArray(hospitalRows) ? hospitalRows.slice(0, 500) : [],
  };

  const result = await postJsonWithRetries(
    check.parsed.toString(),
    payload,
    isAdminCheckMode ? 1 : 2,
    payload.event_id
  );
  let customMessage = result.success ? 'Synchronized with Google Sheets endpoint.' : result.errorMessage;
  if (result.success && result.responseBody) {
    try {
      const parsedResp = JSON.parse(result.responseBody);
      if (parsedResp && parsedResp.ok === false) {
        const errMsg = String(parsedResp.error || 'Apps Script reported an error.');
        console.warn('[sheets/sync] Apps Script ok:false', mode, result.httpStatus, errMsg);
        return res.status(isAdminCheckMode ? 200 : 502).json({
          success: false,
          status: 'Failed',
          httpStatus: result.httpStatus,
          message: errMsg,
          syncedAt: now.isoOffset,
        });
      }
      if (parsedResp && parsedResp.message) {
        customMessage = String(parsedResp.message);
      }
      if (isAdminCheckMode && parsedResp && parsedResp.version !== '1.8') {
        return res.status(200).json({
          success: false,
          status: 'Failed',
          httpStatus: result.httpStatus,
          message: 'Your Google Sheet is still running an older Apps Script version. Copy the latest v1.8 Apps Script (syncs Mode of Transport on HOSPITALS & ORDER LOTS, plus Destination/ city before Hospital Name), paste it in Extensions → Apps Script, Save, then Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy.',
          syncedAt: now.isoOffset,
        });
      }
    } catch {
      // Plain text 200 OK response from custom n8n endpoint is acceptable
    }
  }
  if (!result.success) {
    console.warn('[sheets/sync] Delivery failed', mode, result.httpStatus, customMessage);
  }
  const httpCode = result.success || isAdminCheckMode ? 200 : 502;
  return res.status(httpCode).json({
    success: result.success,
    status: result.success ? 'Synced' : 'Failed',
    httpStatus: result.httpStatus,
    message: customMessage || (result.success ? 'Synchronized with Google Sheets endpoint.' : 'Google Sheets sync failed.'),
    syncedAt: now.isoOffset,
  });
});

// RFC 4180 CSV parser (handles quoted fields, escaped quotes, CRLF/LF)
function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    const next = csvText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.length > 0));
}

function normalizeHeaderKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normalizeImportedDate(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  let m = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/.exec(s);
  if (m) {
    const dd = m[1].padStart(2, '0');
    const mm = m[2].padStart(2, '0');
    return `${m[3]}-${mm}-${dd}`;
  }
  m = /^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/.exec(s);
  if (m) {
    const mm = m[2].padStart(2, '0');
    const dd = m[3].padStart(2, '0');
    return `${m[1]}-${mm}-${dd}`;
  }
  return '';
}

function normalizeImportedTime(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return '';
  const m = /^(\d{1,2}):(\d{2})/.exec(s);
  if (!m) return '';
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return '';
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function csvToObjects(csvText: string): Record<string, string>[] {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return [];
  const headers = rows[0].map(normalizeHeaderKey);
  return rows.slice(1).map((r) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h) obj[h] = (r[idx] || '').trim();
    });
    return obj;
  });
}

function pickField(row: Record<string, string>, aliases: string[]): string {
  for (const key of aliases) {
    if (row[key]) return row[key];
  }
  return '';
}

function mapImportedHospitals(rawRows: Record<string, string>[]) {
  return rawRows
    .map((r) => {
      const name = pickField(r, ['name', 'hospitalname', 'hospital']).slice(0, 160);
      if (!name || name.length < 2) return null;
      const activeRaw = pickField(r, ['active', 'isactive', 'enabled', 'status']).toLowerCase();
      const active =
        activeRaw === 'false' || activeRaw === 'no' || activeRaw === '0' || activeRaw === 'inactive'
          ? false
          : true;
      return {
        name,
        code: pickField(r, ['code', 'hospitalcode', 'id']).slice(0, 32),
        address: pickField(r, ['address', 'hospitaladdress']).slice(0, 300),
        city: pickField(r, ['city']).slice(0, 80),
        state: pickField(r, ['state']).slice(0, 80),
        modeOfTransport: pickField(r, ['modeoftransport', 'transportmode', 'transport', 'deliverymode', 'dispatchmode', 'mode']).slice(0, 80),
        contactPerson: pickField(r, ['contactperson', 'contact', 'person', 'manager']).slice(0, 120),
        contactPhone: pickField(r, ['contactphone', 'phone', 'mobile', 'mobilenumber']).replace(/[^\d+\-\s]/g, '').slice(0, 20),
        active,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .slice(0, 500);
}

function mapImportedClients(rawRows: Record<string, string>[]) {
  return rawRows
    .map((r) => {
      const fullName = pickField(r, ['fullname', 'name', 'clientname', 'personname', 'contactperson']).slice(0, 120);
      const mobile = pickField(r, ['mobile', 'mobilenumber', 'phone', 'phonenumber', 'contact']).replace(/[^\d+\-\s]/g, '').slice(0, 20);
      const digits = mobile.replace(/\D/g, '');
      if (!fullName || fullName.length < 2 || digits.length < 7) return null;
      const statusRaw = pickField(r, ['status', 'accountstatus']).toLowerCase();
      const status =
        statusRaw === 'pending'
          ? 'Pending'
          : statusRaw === 'rejected'
          ? 'Rejected'
          : statusRaw === 'suspended'
          ? 'Suspended'
          : 'Approved';
      const roleRaw = pickField(r, ['role', 'usertype']).toLowerCase();
      // Never auto-elevate imported rows to Admin via spreadsheet sync
      const role = roleRaw === 'client' ? 'Client' : 'Hospital User';
      const hospitalsRaw = pickField(r, ['hospitals', 'hospitalnames', 'hospitalname', 'assignedhospitals', 'hospital']);
      const hospitalNames = hospitalsRaw
        .split(/[;,|]/)
        .map((h) => h.trim().slice(0, 160))
        .filter((h) => h.length >= 2)
        .slice(0, 30);
      return {
        fullName,
        mobile,
        email: pickField(r, ['email', 'emailid', 'emailaddress']).slice(0, 160),
        designation: pickField(r, ['designation', 'title']).slice(0, 100),
        organization: pickField(r, ['organization', 'company', 'centre', 'center']).slice(0, 160),
        hospitalNames,
        hospitalAddress: pickField(r, ['hospitaladdress', 'address']).slice(0, 300),
        city: pickField(r, ['city']).slice(0, 80),
        state: pickField(r, ['state']).slice(0, 80),
        status,
        role,
        aerbNocNumber: pickField(r, ['aerbnocnumber', 'aerbnoc', 'nocnumber', 'nocno', 'noc']).slice(0, 80),
        aerbNocValidUntil: normalizeImportedDate(
          pickField(r, ['aerbnocvaliduntil', 'nocvaliduntil', 'nocvalidity', 'nocexpiry', 'nocexpirydate', 'aerbnocvalidity', 'nocvalidupto'])
        ),
        orderValidUntil: normalizeImportedDate(
          pickField(r, ['ordervaliduntil', 'ordervalidity', 'orderexpiry', 'clientvalidity', 'accessvaliduntil', 'ordervalidupto'])
        ),
        orderWindowStart: normalizeImportedTime(
          pickField(r, ['orderwindowstart', 'orderstarttime', 'allowedstarttime', 'windowstart'])
        ),
        orderWindowEnd: normalizeImportedTime(
          pickField(r, ['orderwindowend', 'orderendtime', 'allowedendtime', 'windowend'])
        ),
        allowPlaceOrder: (() => {
          const v = pickField(r, ['allowplaceorder', 'canplaceorder', 'alloworder']).toLowerCase();
          if (!v) return undefined;
          return !(v === 'false' || v === 'no' || v === '0' || v === 'blocked' || v === 'off');
        })(),
        customPlacementCutoff: normalizeImportedTime(
          pickField(r, ['customplacecutoff', 'customplacementcutoff', 'placecutoff', 'placementcutoff'])
        ),
        customAllowedDaysAhead: (() => {
          const raw = pickField(r, ['custommaxdaysahead', 'customalloweddaysahead', 'maxdaysahead', 'daysahead']);
          if (!raw) return undefined;
          const n = Math.floor(Number(raw));
          return Number.isFinite(n) && n >= 1 && n <= 60 ? n : undefined;
        })(),
        allowUpdateOrder: (() => {
          const v = pickField(r, ['allowupdateorder', 'canupdateorder', 'allowupdate']).toLowerCase();
          if (!v) return undefined;
          return !(v === 'false' || v === 'no' || v === '0' || v === 'blocked' || v === 'off');
        })(),
        customUpdateCutoff: normalizeImportedTime(
          pickField(r, ['customupdatecutoff', 'updatecutoff'])
        ),
        allowCancelOrder: (() => {
          const v = pickField(r, ['allowcancelorder', 'cancancelorder', 'allowcancel']).toLowerCase();
          if (!v) return undefined;
          return !(v === 'false' || v === 'no' || v === '0' || v === 'blocked' || v === 'off');
        })(),
        customCancelCutoff: normalizeImportedTime(
          pickField(r, ['customcancelcutoff', 'cancelcutoff'])
        ),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .slice(0, 500);
}

async function fetchGoogleSheetCsv(sheetId: string, tabName: string): Promise<{ ok: boolean; text?: string; error?: string }> {
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tabName)}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const resp = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      redirect: 'follow',
      headers: { Accept: 'text/csv,text/plain;q=0.9' },
    });
    clearTimeout(timeout);
    if (!resp.ok) {
      return { ok: false, error: `Could not read tab "${tabName}" (HTTP ${resp.status}). Ensure the Google Sheet is shared as "Anyone with the link can view".` };
    }
    const finalHost = (() => {
      try {
        return new URL(resp.url).hostname.toLowerCase();
      } catch {
        return '';
      }
    })();
    if (finalHost && finalHost !== 'docs.google.com' && !finalHost.endsWith('.googleusercontent.com')) {
      return { ok: false, error: `Tab "${tabName}" redirected to a sign-in page. Set the Google Sheet sharing to "Anyone with the link can view" or Publish to web.` };
    }
    const text = (await resp.text()).slice(0, 1_000_000);
    if (text.trimStart().startsWith('<!DOCTYPE') || text.trimStart().startsWith('<html')) {
      return { ok: false, error: `Tab "${tabName}" returned a webpage instead of CSV. Make sure the Google Sheet is shared publicly as viewer or published to the web.` };
    }
    return { ok: true, text };
  } catch (err) {
    clearTimeout(timeout);
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to fetch Google Sheet CSV.' };
  }
}

// Import / synchronize Clients and Hospitals from a Google Sheet (CSV export restricted strictly to docs.google.com)
app.post('/api/sheets/import', rateLimit(15), async (req: Request, res: Response) => {
  const {
    googleSheetId = '',
    clientsSheetName = 'CLIENTS',
    hospitalsSheetName = 'HOSPITALS',
    fetchMode = 'csv',
    webhookUrl = '',
    clientsCsv = '',
    hospitalsCsv = '',
  } = req.body || {};

  const sheetIdMatch = /\/spreadsheets\/d\/([a-zA-Z0-9_\-]+)/.exec(String(googleSheetId).trim());
  const cleanSheetId = (sheetIdMatch ? sheetIdMatch[1] : String(googleSheetId).trim()).slice(0, 160);
  const warnings: string[] = [];
  const now = getZonedNow('Asia/Kolkata');

  if (fetchMode === 'csv-upload') {
    const hText = typeof hospitalsCsv === 'string' ? hospitalsCsv.slice(0, 1_500_000) : '';
    const cText = typeof clientsCsv === 'string' ? clientsCsv.slice(0, 1_500_000) : '';
    if (!hText.trim() && !cText.trim()) {
      return res.status(400).json({ success: false, message: 'No CSV content received.' });
    }
    const hospitals = hText.trim() ? mapImportedHospitals(csvToObjects(hText)) : [];
    const clients = cText.trim() ? mapImportedClients(csvToObjects(cText)) : [];
    if (hText.trim() && hospitals.length === 0) warnings.push('No valid hospital rows found in the uploaded CSV.');
    if (cText.trim() && clients.length === 0) warnings.push('No valid client rows found in the uploaded CSV (requires Full Name and Mobile).');
    return res.json({
      success: true,
      hospitals,
      clients,
      warnings,
      syncedAt: now.isoOffset,
    });
  }

  if (fetchMode === 'webhook') {
    const targetUrl = normalizeGoogleAppsScriptUrl(process.env.GOOGLE_SHEETS_WEBHOOK_URL || webhookUrl || '');
    if (/docs\.google\.com\/spreadsheets/i.test(targetUrl)) {
      return res.status(400).json({
        success: false,
        message: 'Paste your deployed Apps Script Web App URL (ending in /exec), not the Google Sheet link.',
      });
    }
    if (/script\.google\.com\/home\/projects\//i.test(targetUrl)) {
      return res.status(400).json({
        success: false,
        message: 'That is the Apps Script editor link, not the deployed Web App URL. Copy the active /exec URL from Deploy → Manage deployments.',
      });
    }
    const check = await validateExternalWebhookUrl(targetUrl);
    if (!check.ok || !check.parsed) {
      return res.status(400).json({
        success: false,
        message: check.reason || 'Valid Google Sheets webhook / Apps Script URL is required.',
      });
    }
    try {
      const resp = await fetchWithSafeRedirects(
        check.parsed.toString(),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event: 'sheets.pull_masters',
            spreadsheet_id: cleanSheetId,
            clients_tab: String(clientsSheetName || 'CLIENTS').slice(0, 80),
            hospitals_tab: String(hospitalsSheetName || 'HOSPITALS').slice(0, 80),
          }),
        },
        20000,
        2
      );
      const rawText = (await resp.text()).slice(0, 2_000_000);
      if (!resp.ok) {
        return res.status(502).json({ success: false, message: formatWebhookError(resp.status, rawText, targetUrl) });
      }
      if (/^\s*(<!doctype html|<html)/i.test(rawText)) {
        return res.status(502).json({
          success: false,
          message: 'Apps Script returned a Google sign-in page instead of data. Redeploy the Apps Script with "Execute as: Me" and "Who has access: Anyone".',
        });
      }
      const data = JSON.parse(rawText);
      if (data && data.ok === false) {
        return res.status(502).json({
          success: false,
          message: String(data.error || 'Apps Script failed to read sheet tabs.'),
        });
      }
      const rawHosp = Array.isArray(data?.hospitals) ? data.hospitals : [];
      const rawClients = Array.isArray(data?.clients) ? data.clients : [];
      const normObjs = (arr: Record<string, unknown>[]) =>
        arr.slice(0, 500).map((item) => {
          const out: Record<string, string> = {};
          if (item && typeof item === 'object') {
            Object.entries(item).forEach(([k, v]) => {
              out[normalizeHeaderKey(k)] = v === null || v === undefined ? '' : String(v).trim();
            });
          }
          return out;
        });
      return res.json({
        success: true,
        hospitals: mapImportedHospitals(normObjs(rawHosp)),
        clients: mapImportedClients(normObjs(rawClients)),
        warnings,
        syncedAt: now.isoOffset,
      });
    } catch (err) {
      return res.status(502).json({
        success: false,
        message: err instanceof Error ? err.message : 'Failed to pull from Google Sheets Apps Script.',
      });
    }
  }

  if (!cleanSheetId || !/^[a-zA-Z0-9_\-]+$/.test(cleanSheetId)) {
    return res.status(400).json({
      success: false,
      message: 'Enter a valid Google Sheet ID or URL first in Admin Panel → Cutoffs & Sheets.',
    });
  }

  const hTab = String(hospitalsSheetName || 'HOSPITALS').trim().slice(0, 80);
  const cTab = String(clientsSheetName || 'CLIENTS').trim().slice(0, 80);

  const [hRes, cRes] = await Promise.all([
    fetchGoogleSheetCsv(cleanSheetId, hTab),
    fetchGoogleSheetCsv(cleanSheetId, cTab),
  ]);

  if (!hRes.ok) warnings.push(hRes.error || `Could not read "${hTab}" tab.`);
  if (!cRes.ok) warnings.push(cRes.error || `Could not read "${cTab}" tab.`);

  if (!hRes.ok && !cRes.ok) {
    return res.status(400).json({
      success: false,
      message: warnings[0] || 'Unable to read Google Sheet tabs. Confirm sharing settings and tab names.',
      warnings,
    });
  }

  const hospitals = hRes.ok && hRes.text ? mapImportedHospitals(csvToObjects(hRes.text)) : [];
  const clients = cRes.ok && cRes.text ? mapImportedClients(csvToObjects(cRes.text)) : [];

  return res.json({
    success: true,
    hospitals,
    clients,
    warnings,
    syncedAt: now.isoOffset,
  });
});

// Downloadable sample n8n workflow JSON
app.get('/api/docs/n8n-workflow', (_req: Request, res: Response) => {
  const candidates = [
    path.resolve(__dirname, 'docs', 'n8n-sample-workflow.json'),
    path.resolve(process.cwd(), 'docs', 'n8n-sample-workflow.json'),
  ];
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (filePath) {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="shreeji-n8n-workflow.json"');
    return res.sendFile(filePath);
  }
  return res.status(404).json({ error: 'Sample workflow file not found.' });
});

// Downloadable / viewable Google Apps Script (.gs) for direct Google Sheet sync
app.get('/api/docs/google-apps-script', (req: Request, res: Response) => {
  const candidates = [
    path.resolve(__dirname, 'docs', 'google-apps-script.gs'),
    path.resolve(process.cwd(), 'docs', 'google-apps-script.gs'),
  ];
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (filePath) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (req.query.inline !== '1') {
      res.setHeader('Content-Disposition', 'attachment; filename="shreeji-google-apps-script.gs"');
    }
    return res.sendFile(filePath);
  }
  return res.status(404).json({ error: 'Google Apps Script template not found.' });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SHREEJI server running on http://localhost:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  void startServer();
}

export default app;
