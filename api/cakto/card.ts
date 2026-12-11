import type { IncomingMessage, ServerResponse } from 'http';
import {
  CAKTO_API_BASE,
  getCaktoAccessToken,
  getCaktoServerConfig,
  isValidUuid,
  mapCaktoHttpError,
  mapRefusalCategoryMessage,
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

  // PCI-DSS: bloqueia imediatamente qualquer envio de número de cartão ou CVV bruto
  const forbiddenRawCardFields = ['cardNumber', 'number', 'cvv', 'cvc', 'securityCode', 'pan'];
  const cardObj = (body.card as Record<string, unknown>) || {};
  for (const key of forbiddenRawCardFields) {
    if (key in body || key in cardObj) {
      return sendJson(res, 400, {
        error: 'Dados brutos de cartão não são aceitos neste servidor. Utilize o token do SDK oficial.',
      });
    }
  }

  const idempotencyKey =
    (typeof req.headers['x-idempotency-key'] === 'string' ? req.headers['x-idempotency-key'] : '') ||
    (typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '');
  if (!isValidUuid(idempotencyKey)) {
    return sendJson(res, 400, { error: 'Chave de idempotência inválida.' });
  }

  const cardToken = typeof cardObj.token === 'string'
    ? cardObj.token.trim()
    : typeof body.cardToken === 'string'
      ? body.cardToken.trim()
      : '';
  if (!cardToken || cardToken.length < 8) {
    return sendJson(res, 400, { error: 'Token de cartão ausente ou inválido.' });
  }

  const antifraudRef =
    typeof body.antifraud_profiling_attempt_reference === 'string'
      ? body.antifraud_profiling_attempt_reference.trim()
      : '';
  if (!antifraudRef) {
    return sendJson(res, 400, {
      error: 'Referência de verificação antifraude obrigatória ausente. Tente novamente.',
    });
  }

  const customerCheck = validateCustomerInput((body.customer as Record<string, unknown>) || body);
  if (!customerCheck.ok || !customerCheck.customer) {
    return sendJson(res, 400, { error: customerCheck.error || 'Dados inválidos.' });
  }

  const installments = Number(body.installments) || 1;
  if (!Number.isInteger(installments) || installments < 1 || installments > 12) {
    return sendJson(res, 400, { error: 'Quantidade de parcelas inválida.' });
  }

  const offerId = process.env.CAKTO_OFFER_ID!.trim();
  const tracking = sanitizeTrackingMetadata(body.tracking);

  // 3DS opcional quando retornado pelo SDK (preservando xid null no 3DS 2)
  const raw3ds = (body.threeDSecure ?? body.threeDs) as Record<string, unknown> | undefined;
  let threeDSecure: Record<string, unknown> | undefined;
  if (raw3ds && typeof raw3ds === 'object') {
    threeDSecure = {
      cavv: raw3ds.cavv ?? null,
      eci: raw3ds.eci ?? null,
      xid: raw3ds.xid ?? null,
      referenceId: raw3ds.referenceId ?? null,
      version: raw3ds.version ?? null,
      ...(typeof raw3ds.dataOnly === 'boolean' ? { dataOnly: raw3ds.dataOnly } : {}),
    };
  }

  try {
    const accessToken = await getCaktoAccessToken();
    const caktoPayload: Record<string, unknown> = {
      paymentMethod: 'credit_card',
      installments,
      card: { token: cardToken },
      antifraud_profiling_attempt_reference: antifraudRef,
      customer: customerCheck.customer,
      items: [
        {
          offerId,
          quantity: 1,
          offerType: 'main',
        },
      ],
    };

    if (threeDSecure) {
      caktoPayload.threeDSecure = threeDSecure;
    }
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

    const respData = (await caktoResp.json().catch(() => ({}))) as Record<string, unknown>;

    if (!caktoResp.ok) {
      const refusalCategory = respData.refusal_category ?? respData.refusalCategory;
      if (refusalCategory) {
        console.warn('[cakto-card] Payment refused', {
          status: caktoResp.status,
          refusalCategory,
        });
        return sendJson(res, 402, {
          status: 'refused',
          refusal_category: String(refusalCategory),
          error: mapRefusalCategoryMessage(refusalCategory),
        });
      }
      const mapped = mapCaktoHttpError(caktoResp.status, caktoResp.headers.get('retry-after'));
      console.error('[cakto-card] API error', { status: caktoResp.status, idempotencyKey });
      const hdrs = mapped.retryAfterSeconds ? { 'Retry-After': String(mapped.retryAfterSeconds) } : undefined;
      return sendJson(res, mapped.httpStatus, { error: mapped.message }, hdrs);
    }

    const orderId = String(respData.id ?? respData.orderId ?? '');
    const status = String(respData.status ?? 'pending');
    const refusalCategory = respData.refusal_category ?? respData.refusalCategory;
    const amountCents = parseMoneyToCents(respData.amount) ?? 4700;

    if (status === 'refused' || status === 'declined' || refusalCategory) {
      return sendJson(res, 200, {
        orderId,
        status: 'refused',
        refusal_category: String(refusalCategory || 'processing_error'),
        error: mapRefusalCategoryMessage(refusalCategory),
      });
    }

    if (orderId) {
      orderStates.set(orderId, {
        orderId,
        status,
        lastEvent: status === 'paid' || status === 'approved' ? 'purchase_approved' : 'payment_created',
        updatedAt: new Date().toISOString(),
        accessAction: status === 'paid' || status === 'approved' ? 'grant_email_via_cakto' : 'pending',
      });
    }

    return sendJson(res, 200, {
      orderId,
      status,
      amountCents,
    });
  } catch (err) {
    console.error('[cakto-card] Unexpected failure', {
      code: err instanceof Error ? err.message : 'unknown',
    });
    return sendJson(res, 502, {
      error: 'Erro temporário ao processar o cartão. Tente novamente ou pague via Pix.',
    });
  }
}
