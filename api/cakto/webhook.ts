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
  'smart_installment_paid',
  'smart_installment_refused',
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

async function processSingleOrderEvent(
  event: string,
  data: Record<string, unknown>
): Promise<Record<string, unknown>> {
  // Ramo separado para checkout_abandonment (sem data.id, status, amount ou customer)
  if (event === 'checkout_abandonment') {
    const email = String(data.customerEmail ?? '').trim().toLowerCase();
    const offer = (data.offer as Record<string, unknown>) || {};
    const offerId = String(offer.id ?? '');
    const createdAt = String(data.createdAt ?? '');
    const dedupeKey = `checkout_abandonment:${email}:${offerId}:${createdAt}`;

    if (processedWebhookKeys.has(dedupeKey)) {
      return { duplicate: true, event };
    }
    processedWebhookKeys.add(dedupeKey);
    // Nunca loga e-mail completo nem corpo cru
    console.info('[cakto-webhook] checkout_abandonment recorded', { offerId, createdAt });
    return { event, recorded: true };
  }

  const orderId = String(data.id ?? '');
  if (!orderId) {
    return { warning: 'missing_order_id', event };
  }

  const parentOrder =
    typeof data.parent_order === 'string' && data.parent_order.trim()
      ? data.parent_order.trim()
      : undefined;

  const dedupeKey = `${event}:${orderId}`;
  if (processedWebhookKeys.has(dedupeKey)) {
    return { duplicate: true, event, orderId };
  }
  processedWebhookKeys.add(dedupeKey);

  const amountCents = parseMoneyToCents(data.amount);
  const rawStatus = String(data.status ?? '').toLowerCase();
  const refusalCategory =
    typeof data.refusal_category === 'string' && data.refusal_category.trim()
      ? data.refusal_category.trim()
      : undefined;
  const nowIso = new Date().toISOString();

  // Pix expirado: antes de recuperação, checa se purchase_approved já chegou ou se o pedido consta pago na Cakto
  if (event === 'pix_expirado') {
    const current = orderStates.get(orderId);
    if (current?.status === 'paid' || processedWebhookKeys.has(`purchase_approved:${orderId}`)) {
      return { event, orderId, note: 'already_paid_skipped_recovery' };
    }

    const cfg = getCaktoServerConfig();
    if (cfg.configured) {
      try {
        const token = await getCaktoAccessToken();
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 2500);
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
              parentOrderId: parentOrder,
              status: 'paid',
              lastEvent: 'purchase_approved',
              updatedAt: nowIso,
              accessAction: 'grant_email_via_cakto',
              allPartsPaid: true,
            });
            return { event, orderId, reconciledStatus: 'paid' };
          }
        }
      } catch {
        // Não bloqueia 200 OK na janela de 8s
      }
    }

    orderStates.set(orderId, {
      orderId,
      parentOrderId: parentOrder,
      status: 'expired',
      lastEvent: event,
      updatedAt: nowIso,
      accessAction: 'pending',
      allPartsPaid: false,
    });
    return { event, orderId, status: 'expired' };
  }

  // Compra aprovada: só libera acesso quando status do pedido completo está paid/approved (nunca parcial)
  if (event === 'purchase_approved') {
    const isCompletePaid = !rawStatus || rawStatus === 'paid' || rawStatus === 'approved';
    const existing = orderStates.get(orderId);
    orderStates.set(orderId, {
      orderId,
      parentOrderId: parentOrder,
      status: isCompletePaid ? 'paid' : rawStatus,
      lastEvent: event,
      updatedAt: nowIso,
      accessAction: isCompletePaid ? 'grant_email_via_cakto' : 'pending',
      isMultipayment: existing?.isMultipayment,
      allPartsPaid: isCompletePaid,
      parts:
        isCompletePaid && existing?.parts
          ? existing.parts.map((p) => ({ ...p, status: 'paid' }))
          : existing?.parts,
    });
    console.info('[cakto-webhook] purchase_approved', {
      orderId,
      parentOrder: parentOrder || null,
      amountCents,
      complete: isCompletePaid,
    });
    return {
      event,
      orderId,
      accessAction: isCompletePaid ? 'grant_email_via_cakto' : 'pending',
    };
  }

  // Parcelas 2+ do Parcelamento Inteligente (mantém registro sem duplicar liberação inicial)
  if (event === 'smart_installment_paid' || event === 'smart_installment_refused') {
    orderStates.set(orderId, {
      orderId,
      parentOrderId: parentOrder,
      status: event === 'smart_installment_paid' ? 'paid' : 'refused',
      lastEvent: event,
      updatedAt: nowIso,
      accessAction: 'pending',
      refusalCategory,
    });
    console.info('[cakto-webhook] smart_installment installment event', {
      event,
      orderId,
      parentOrder: parentOrder || null,
      amountCents,
    });
    return { event, orderId };
  }

  // Reembolso e chargeback: marca revogação pendente no pedido e no pedido principal (sem dado de cartão)
  if (
    event === 'refund' ||
    event === 'refund_requested' ||
    event === 'chargeback' ||
    event === 'dispute_defense_requested'
  ) {
    orderStates.set(orderId, {
      orderId,
      parentOrderId: parentOrder,
      status: event,
      lastEvent: event,
      updatedAt: nowIso,
      accessAction: 'revoke_pending',
      allPartsPaid: false,
    });
    if (parentOrder) {
      const parentState = orderStates.get(parentOrder);
      if (parentState) {
        orderStates.set(parentOrder, {
          ...parentState,
          status: event,
          lastEvent: event,
          updatedAt: nowIso,
          accessAction: 'revoke_pending',
          allPartsPaid: false,
        });
      }
    }
    console.warn('[cakto-webhook] access revocation flagged', {
      event,
      orderId,
      parentOrder: parentOrder || null,
    });
    return { event, orderId, accessAction: 'revoke_pending' };
  }

  if (event === 'purchase_email_failed') {
    orderStates.set(orderId, {
      orderId,
      parentOrderId: parentOrder,
      status: 'email_failed',
      lastEvent: event,
      updatedAt: nowIso,
      accessAction: 'email_failed_alert',
    });
    console.warn('[cakto-webhook] purchase_email_failed', { orderId });
    return { event, orderId, accessAction: 'email_failed_alert' };
  }

  // pix_gerado / purchase_refused
  orderStates.set(orderId, {
    orderId,
    parentOrderId: parentOrder,
    status: event === 'purchase_refused' ? 'refused' : 'waiting_payment',
    lastEvent: event,
    updatedAt: nowIso,
    accessAction: 'pending',
    refusalCategory,
    allPartsPaid: false,
  });
  return { event, orderId, refusalCategory: refusalCategory || null };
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

  // Suporta Webhook V1 (data objeto) e Webhook V2 (data array de pedidos)
  const rawData = payload.data;
  if (Array.isArray(rawData)) {
    const results: Array<Record<string, unknown>> = [];
    for (const item of rawData) {
      if (item && typeof item === 'object') {
        results.push(await processSingleOrderEvent(event, item as Record<string, unknown>));
      }
    }
    return sendJson(res, 200, { received: true, event, count: results.length, results });
  }

  const singleData =
    rawData && typeof rawData === 'object' ? (rawData as Record<string, unknown>) : {};
  const result = await processSingleOrderEvent(event, singleData);
  return sendJson(res, 200, { received: true, ...result });
}
