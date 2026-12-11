import type { IncomingMessage, ServerResponse } from 'http';
import {
  CAKTO_API_BASE,
  getCaktoAccessToken,
  getCaktoServerConfig,
  orderStates,
  parseMoneyToCents,
  processedWebhookKeys,
  verifyCaktoWebhookSignature,
} from '../_lib/cakto.js';

// Preserva corpo cru byte a byte na Vercel antes de qualquer parse JSON
export const config = {
  api: {
    bodyParser: false,
  },
};

const SUPPORTED_EVENTS = new Set([
  'purchase_approved',
  'purchase_refused',
  'pix_gerado',
  'pix_expirado',
  'refund',
  'refund_requested',
  'chargeback',
  'dispute_defense_requested',
  'purchase_email_failed',
  'checkout_abandonment',
]);

async function readRawBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  const webhookSecret = process.env.CAKTO_WEBHOOK_SECRET?.trim();
  if (!webhookSecret) {
    console.error('[cakto-webhook] CAKTO_WEBHOOK_SECRET not configured');
    return sendJson(res, 503, { error: 'Webhook secret not configured' });
  }

  const rawBody = await readRawBody(req);
  const tsHeader =
    typeof req.headers['x-cakto-timestamp'] === 'string'
      ? req.headers['x-cakto-timestamp']
      : undefined;
  const sigHeader =
    typeof req.headers['x-cakto-signature'] === 'string'
      ? req.headers['x-cakto-signature']
      : undefined;

  const sigCheck = verifyCaktoWebhookSignature(rawBody, tsHeader, sigHeader, webhookSecret);
  if (!sigCheck.valid) {
    console.warn('[cakto-webhook] Rejected invalid signature', { reason: sigCheck.reason });
    return sendJson(res, 401, { error: 'Invalid webhook signature' });
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
  } catch {
    return sendJson(res, 400, { error: 'Invalid JSON payload' });
  }

  const event = String(payload.event ?? '');
  if (!SUPPORTED_EVENTS.has(event)) {
    return sendJson(res, 200, { received: true, ignored: true, event });
  }

  const data = (payload.data as Record<string, unknown>) || {};

  // Ramo separado para checkout_abandonment (sem data.id, status, amount ou customer)
  if (event === 'checkout_abandonment') {
    const email = String(data.customerEmail ?? '').trim().toLowerCase();
    const offer = (data.offer as Record<string, unknown>) || {};
    const offerId = String(offer.id ?? '');
    const createdAt = String(data.createdAt ?? '');
    const dedupeKey = `checkout_abandonment:${email}:${offerId}:${createdAt}`;

    if (processedWebhookKeys.has(dedupeKey)) {
      return sendJson(res, 200, { received: true, duplicate: true, event });
    }
    processedWebhookKeys.add(dedupeKey);
    // Não registra e-mail completo nem corpo cru em log
    console.info('[cakto-webhook] checkout_abandonment recorded', { offerId, createdAt });
    return sendJson(res, 200, { received: true, event });
  }

  const orderId = String(data.id ?? '');
  if (!orderId) {
    return sendJson(res, 200, { received: true, warning: 'missing_order_id', event });
  }

  const dedupeKey = `${event}:${orderId}`;
  if (processedWebhookKeys.has(dedupeKey)) {
    return sendJson(res, 200, { received: true, duplicate: true, event, orderId });
  }
  processedWebhookKeys.add(dedupeKey);

  const amountCents = parseMoneyToCents(data.amount);
  const nowIso = new Date().toISOString();

  // Pix expirado: antes de qualquer ação de recuperação, confere se purchase_approved já chegou
  if (event === 'pix_expirado') {
    const current = orderStates.get(orderId);
    if (current?.status === 'paid' || processedWebhookKeys.has(`purchase_approved:${orderId}`)) {
      return sendJson(res, 200, {
        received: true,
        event,
        orderId,
        note: 'already_paid_skipped_recovery',
      });
    }

    // Consulta rápida à API se configurado (com timeout curto para manter resposta < 8s)
    const cfg = getCaktoServerConfig();
    if (cfg.configured) {
      try {
        const token = await getCaktoAccessToken();
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 3000);
        const check = await fetch(`${CAKTO_API_BASE}/orders/${encodeURIComponent(orderId)}/`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (check.ok) {
          const orderData = (await check.json()) as Record<string, unknown>;
          if (orderData.status === 'paid' || orderData.status === 'approved') {
            orderStates.set(orderId, {
              orderId,
              status: 'paid',
              lastEvent: 'purchase_approved',
              updatedAt: nowIso,
              accessAction: 'grant_email_via_cakto',
            });
            return sendJson(res, 200, { received: true, event, orderId, reconciledStatus: 'paid' });
          }
        }
      } catch {
        // Não bloqueia o 200 OK dentro da janela de 8s
      }
    }

    orderStates.set(orderId, {
      orderId,
      status: 'expired',
      lastEvent: event,
      updatedAt: nowIso,
      accessAction: 'pending',
    });
    return sendJson(res, 200, { received: true, event, orderId });
  }

  if (event === 'purchase_approved') {
    orderStates.set(orderId, {
      orderId,
      status: 'paid',
      lastEvent: event,
      updatedAt: nowIso,
      accessAction: 'grant_email_via_cakto',
    });
    console.info('[cakto-webhook] purchase_approved', { orderId, amountCents });
    return sendJson(res, 200, { received: true, event, orderId, accessAction: 'grant_email_via_cakto' });
  }

  if (
    event === 'refund' ||
    event === 'refund_requested' ||
    event === 'chargeback' ||
    event === 'dispute_defense_requested'
  ) {
    orderStates.set(orderId, {
      orderId,
      status: event,
      lastEvent: event,
      updatedAt: nowIso,
      accessAction: 'revoke_pending',
    });
    console.warn('[cakto-webhook] access revocation flagged', { event, orderId });
    return sendJson(res, 200, { received: true, event, orderId, accessAction: 'revoke_pending' });
  }

  if (event === 'purchase_email_failed') {
    orderStates.set(orderId, {
      orderId,
      status: 'email_failed',
      lastEvent: event,
      updatedAt: nowIso,
      accessAction: 'email_failed_alert',
    });
    console.warn('[cakto-webhook] purchase_email_failed', { orderId });
    return sendJson(res, 200, { received: true, event, orderId });
  }

  // pix_gerado / purchase_refused
  orderStates.set(orderId, {
    orderId,
    status: event === 'purchase_refused' ? 'refused' : 'waiting_payment',
    lastEvent: event,
    updatedAt: nowIso,
    accessAction: 'pending',
  });
  return sendJson(res, 200, { received: true, event, orderId });
}
