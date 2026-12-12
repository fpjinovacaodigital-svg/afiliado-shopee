import type { IncomingMessage, ServerResponse } from 'http';
import {
  CAKTO_API_BASE,
  getCaktoAccessToken,
  getCaktoServerConfig,
  isValidUuid,
  mapCaktoHttpError,
  orderStates,
  parseMoneyToCents,
  sanitizeTrackingMetadata,
  validateCustomerInput,
} from '../_lib/cakto.js';

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders?: Record<string, string>) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  }
  res.end(JSON.stringify(payload));
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Método não permitido.' });
  }

  const cfg = getCaktoServerConfig();
  if (!cfg.transparentEnabled || !cfg.configured) {
    return sendJson(res, 503, {
      code: 'CHECKOUT_STANDBY',
      message: 'Checkout direto em modo de espera. Finalize pela opção segura da Cakto.',
      missingServerVars: cfg.missing,
    });
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch {
    return sendJson(res, 400, { error: 'Requisição inválida.' });
  }

  const idempotencyKey =
    (typeof req.headers['x-idempotency-key'] === 'string' ? req.headers['x-idempotency-key'] : '') ||
    (typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '');
  if (!isValidUuid(idempotencyKey)) {
    return sendJson(res, 400, { error: 'Chave de idempotência inválida. Recarregue e tente novamente.' });
  }

  const customerCheck = validateCustomerInput((body.customer as Record<string, unknown>) || body);
  if (!customerCheck.ok || !customerCheck.customer) {
    return sendJson(res, 400, { error: customerCheck.error || 'Dados inválidos.' });
  }

  const tracking = sanitizeTrackingMetadata(body.tracking);
  const offerId = process.env.CAKTO_OFFER_ID!.trim();

  try {
    const accessToken = await getCaktoAccessToken();
    const caktoPayload: Record<string, unknown> = {
      paymentMethod: 'pix',
      customer: customerCheck.customer,
      items: [
        {
          offerId,
          quantity: 1,
          offerType: 'main',
        },
      ],
      pixExpiresIn: 900,
    };

    if (Object.keys(tracking).length > 0) {
      caktoPayload.metadata = tracking;
    }

    const caktoResp = await fetch(`${CAKTO_API_BASE}/payments/`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'X-Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(caktoPayload),
    });

    if (!caktoResp.ok) {
      const mapped = mapCaktoHttpError(caktoResp.status, caktoResp.headers.get('retry-after'));
      console.error('[cakto-pix] Payment error', {
        status: caktoResp.status,
        idempotencyKey,
      });
      const hdrs = mapped.retryAfterSeconds ? { 'Retry-After': String(mapped.retryAfterSeconds) } : undefined;
      return sendJson(res, mapped.httpStatus, { error: mapped.message }, hdrs);
    }

    const data = (await caktoResp.json()) as Record<string, unknown>;
    const pixObj = (data.pix as Record<string, unknown>) || {};
    const orderId = String(data.id ?? data.orderId ?? '');
    const status = String(data.status ?? 'waiting_payment');
    const qrCode = String(pixObj.qrCode ?? data.qrCode ?? '');
    const expirationDate = String(pixObj.expirationDate ?? data.expirationDate ?? '');
    const amountCents = parseMoneyToCents(data.amount) ?? 4700;

    if (!qrCode) {
      console.error('[cakto-pix] Missing qrCode in Cakto response', { orderId, status });
      return sendJson(res, 502, {
        error: 'A Cakto não retornou o código Pix. Tente novamente ou use o link de contingência.',
      });
    }

    if (orderId) {
      orderStates.set(orderId, {
        orderId,
        status,
        lastEvent: 'pix_gerado',
        updatedAt: new Date().toISOString(),
        accessAction: 'pending',
      });
    }

    return sendJson(res, 201, {
      orderId,
      status,
      qrCode,
      expirationDate,
      amountCents,
    });
  } catch (err) {
    console.error('[cakto-pix] Unexpected failure', {
      code: err instanceof Error ? err.message : 'unknown',
    });
    return sendJson(res, 502, {
      error: 'Erro temporário ao gerar o Pix. Tente novamente em instantes.',
    });
  }
}
