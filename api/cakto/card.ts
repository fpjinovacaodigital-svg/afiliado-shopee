import type { IncomingMessage, ServerResponse } from 'http';
import {
  CAKTO_API_BASE,
  getCaktoAccessToken,
  getCaktoServerConfig,
  getLiveOfferAndFeesSnapshot,
  hasForbiddenRawCardFields,
  isLimitOrDeclineRefusal,
  isValidUuid,
  mapCaktoHttpError,
  mapRefusalCategoryMessage,
  MAX_OFFER_INSTALLMENTS,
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

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders?: Record<string, string>
) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  }
  res.end(JSON.stringify(payload));
}

function extractApiValidationMessage(respData: Record<string, unknown>): string | null {
  for (const key of ['installments', 'paymentMethod', 'threeDSecure', 'card', 'detail', 'message']) {
    const val = respData[key];
    if (typeof val === 'string' && val.trim()) return val.trim().slice(0, 220);
    if (Array.isArray(val) && typeof val[0] === 'string' && val[0].trim()) {
      return val[0].trim().slice(0, 220);
    }
  }
  return null;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Método não permitido.' });
  }

  const cfg = getCaktoServerConfig();
  if (!cfg.transparentEnabled || !cfg.configured) {
    return sendJson(res, 503, {
      code: 'CHECKOUT_STANDBY',
      message: 'Checkout direto em modo de espera. Finalize pela opção segura de pagamento.',
      missingServerVars: cfg.missing,
    });
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch {
    return sendJson(res, 400, { error: 'Requisição inválida.' });
  }

  // PCI-DSS: bloqueia recursivamente qualquer número de cartão ou CVV bruto
  if (hasForbiddenRawCardFields(body)) {
    return sendJson(res, 400, {
      error: 'Dados brutos de cartão não são aceitos neste servidor. Utilize o token do SDK oficial.',
    });
  }

  const idempotencyKey =
    (typeof req.headers['x-idempotency-key'] === 'string' ? req.headers['x-idempotency-key'] : '') ||
    (typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '');
  if (!isValidUuid(idempotencyKey)) {
    return sendJson(res, 400, { error: 'Chave de idempotência inválida.' });
  }

  const cardObj = (body.card as Record<string, unknown>) || {};
  const cardToken =
    typeof cardObj.token === 'string'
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

  const requestedMethod =
    body.paymentMethod === 'smart_installment' ? 'smart_installment' : 'credit_card';

  const snapshot = await getLiveOfferAndFeesSnapshot();
  const maxAllowed = Math.min(MAX_OFFER_INSTALLMENTS, snapshot.maxInstallments);
  const installments = Number(body.installments) || (requestedMethod === 'smart_installment' ? 2 : 1);

  if (requestedMethod === 'smart_installment') {
    if (!snapshot.smartInstallment.eligible) {
      return sendJson(res, 400, {
        error: 'O Parcelamento Inteligente não está disponível para esta oferta no momento.',
      });
    }
    if (
      !Number.isInteger(installments) ||
      !snapshot.smartInstallment.allowedInstallments.includes(installments)
    ) {
      return sendJson(res, 400, {
        error: `Parcela inválida para Parcelamento Inteligente. Opções permitidas pela oferta: ${snapshot.smartInstallment.allowedInstallments.join('x, ')}x.`,
      });
    }
    if (body.threeDSecure || body.threeDs) {
      return sendJson(res, 400, {
        error: 'O Parcelamento Inteligente não pode ser enviado com autenticação 3DS.',
      });
    }
  } else {
    if (!Number.isInteger(installments) || installments < 1 || installments > maxAllowed) {
      return sendJson(res, 400, {
        error: `Quantidade de parcelas inválida. Esta oferta permite de 1x até ${maxAllowed}x.`,
      });
    }
  }

  const offerId = process.env.CAKTO_OFFER_ID!.trim();
  const tracking = sanitizeTrackingMetadata(body.tracking);

  // 3DS opcional apenas para cartão padrão (PROIBIDO em smart_installment conforme docs.cakto.com.br)
  const raw3ds =
    requestedMethod === 'credit_card'
      ? ((body.threeDSecure ?? body.threeDs) as Record<string, unknown> | undefined)
      : undefined;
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
    // Conforme docs.cakto.com.br: quando threeDSecure é enviado, paymentMethod deve ser "threeDs"
    const apiPaymentMethod =
      requestedMethod === 'smart_installment'
        ? 'smart_installment'
        : threeDSecure
          ? 'threeDs'
          : 'credit_card';

    const caktoPayload: Record<string, unknown> = {
      paymentMethod: apiPaymentMethod,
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
          method: apiPaymentMethod,
          refusalCategory,
        });
        return sendJson(res, 402, {
          status: 'refused',
          refusal_category: String(refusalCategory),
          canSuggestRecovery: isLimitOrDeclineRefusal(refusalCategory),
          error: mapRefusalCategoryMessage(refusalCategory),
        });
      }

      if (caktoResp.status === 400) {
        const apiMsg = extractApiValidationMessage(respData);
        if (apiMsg) {
          return sendJson(res, 400, { error: apiMsg });
        }
      }

      const mapped = mapCaktoHttpError(caktoResp.status, caktoResp.headers.get('retry-after'));
      console.error('[cakto-card] API error', {
        status: caktoResp.status,
        method: apiPaymentMethod,
        idempotencyKey,
      });
      const hdrs = mapped.retryAfterSeconds
        ? { 'Retry-After': String(mapped.retryAfterSeconds) }
        : undefined;
      return sendJson(res, mapped.httpStatus, { error: mapped.message }, hdrs);
    }

    const orderId = String(respData.id ?? respData.orderId ?? '');
    const status = String(respData.status ?? 'pending');
    const refusalCategory = respData.refusal_category ?? respData.refusalCategory;
    const amountCents = parseMoneyToCents(respData.amount) ?? snapshot.priceCents;
    const smartData =
      respData.smart_installment && typeof respData.smart_installment === 'object'
        ? (respData.smart_installment as Record<string, unknown>)
        : null;

    if (status === 'refused' || status === 'declined' || refusalCategory) {
      return sendJson(res, 200, {
        orderId,
        status: 'refused',
        refusal_category: String(refusalCategory || 'issuer_declined'),
        canSuggestRecovery: isLimitOrDeclineRefusal(refusalCategory || 'issuer_declined'),
        error: mapRefusalCategoryMessage(refusalCategory || 'issuer_declined'),
      });
    }

    const approved = status === 'paid' || status === 'approved';
    if (orderId) {
      orderStates.set(orderId, {
        orderId,
        status,
        lastEvent: approved ? 'purchase_approved' : 'payment_created',
        updatedAt: new Date().toISOString(),
        accessAction: approved ? 'grant_email_via_cakto' : 'pending',
        allPartsPaid: approved,
      });
    }

    return sendJson(res, 200, {
      orderId,
      refId: typeof respData.refId === 'string' ? respData.refId : null,
      status,
      paymentMethod: apiPaymentMethod,
      installments,
      amountCents,
      allPartsPaid: approved,
      smartInstallment: smartData,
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
