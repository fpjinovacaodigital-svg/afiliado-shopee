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
  orderStates,
  parseMoneyToCents,
  sanitizeTrackingMetadata,
  validateCustomerInput,
  validateMultipaymentParts,
  type OrderPartState,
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

function extractMultipaymentApiError(respData: Record<string, unknown>): string | null {
  for (const key of ['multipayment', 'parts', 'card', 'detail', 'message']) {
    const val = respData[key];
    if (typeof val === 'string' && val.trim()) return val.trim().slice(0, 240);
    if (Array.isArray(val) && typeof val[0] === 'string' && val[0].trim()) {
      return val[0].trim().slice(0, 240);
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

  // PCI-DSS: bloqueia recursivamente qualquer dado bruto de cartão/CVV em qualquer parte
  if (hasForbiddenRawCardFields(body)) {
    return sendJson(res, 400, {
      error: 'Dados brutos de cartão não são aceitos neste servidor. Utilize a tokenização do SDK oficial.',
    });
  }

  const idempotencyKey =
    (typeof req.headers['x-idempotency-key'] === 'string' ? req.headers['x-idempotency-key'] : '') ||
    (typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '');
  if (!isValidUuid(idempotencyKey)) {
    return sendJson(res, 400, { error: 'Chave de idempotência inválida.' });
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

  const snapshot = await getLiveOfferAndFeesSnapshot();
  const mpInput = (body.multipayment as Record<string, unknown>) || body;
  const partsCheck = validateMultipaymentParts(
    mpInput.parts,
    snapshot.priceCents,
    snapshot.maxInstallments
  );
  if (!partsCheck.ok || !partsCheck.parts) {
    return sendJson(res, 400, { error: partsCheck.error || 'Partes do pagamento inválidas.' });
  }

  const offerId = process.env.CAKTO_OFFER_ID!.trim();
  const tracking = sanitizeTrackingMetadata(body.tracking);

  // Conforme docs.cakto.com.br (PublicPaymentCreateRequest.multipayment):
  // NÃO enviar paymentMethod, card, installments, threeDSecure nem pixExpiresIn no topo!
  const apiParts = partsCheck.parts.map((part) => {
    if (part.paymentMethod === 'credit_card') {
      return {
        paymentMethod: 'credit_card',
        amount: part.amount,
        installments: part.installments ?? 1,
        card: { token: part.card!.token },
      };
    }
    return {
      paymentMethod: 'pix',
      amount: part.amount,
    };
  });

  const caktoPayload: Record<string, unknown> = {
    customer: customerCheck.customer,
    antifraud_profiling_attempt_reference: antifraudRef,
    items: [
      {
        offerId,
        quantity: 1,
        offerType: 'main',
      },
    ],
    multipayment: {
      parts: apiParts,
    },
  };

  if (Object.keys(tracking).length > 0) {
    caktoPayload.metadata = tracking;
  }

  try {
    const accessToken = await getCaktoAccessToken();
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
        return sendJson(res, 402, {
          status: 'refused',
          refusal_category: String(refusalCategory),
          canSuggestRecovery: isLimitOrDeclineRefusal(refusalCategory),
          error: mapRefusalCategoryMessage(refusalCategory),
        });
      }
      if (caktoResp.status === 400) {
        const apiMsg = extractMultipaymentApiError(respData);
        if (apiMsg) {
          return sendJson(res, 400, { error: apiMsg });
        }
      }
      const mapped = mapCaktoHttpError(caktoResp.status, caktoResp.headers.get('retry-after'));
      console.error('[cakto-multipayment] API error', {
        status: caktoResp.status,
        combo: partsCheck.combo,
        idempotencyKey,
      });
      const hdrs = mapped.retryAfterSeconds
        ? { 'Retry-After': String(mapped.retryAfterSeconds) }
        : undefined;
      return sendJson(res, mapped.httpStatus, { error: mapped.message }, hdrs);
    }

    const orderId = String(respData.id ?? '');
    const refId = typeof respData.refId === 'string' ? respData.refId : null;
    const status = String(respData.status ?? 'waiting_payment');
    const amountCents = parseMoneyToCents(respData.amount) ?? snapshot.priceCents;

    const rawMp = (respData.multipayment as Record<string, unknown>) || {};
    const rawParts = Array.isArray(rawMp.parts)
      ? (rawMp.parts as Array<Record<string, unknown>>)
      : [];

    const normalizedParts: OrderPartState[] = rawParts.map((part, idx) => {
      const payment =
        part.payment && typeof part.payment === 'object'
          ? (part.payment as Record<string, unknown>)
          : null;
      const pixObj =
        payment?.pix && typeof payment.pix === 'object'
          ? (payment.pix as Record<string, unknown>)
          : null;

      return {
        sequence: Number(part.sequence) || idx + 1,
        paymentMethod: String(part.paymentMethod || ''),
        requestedAmountCents: parseMoneyToCents(part.amount) ?? 0,
        chargedAmountCents: payment ? parseMoneyToCents(payment.amount) : null,
        status: payment ? String(payment.status || 'pending') : 'not_charged',
        paymentId: payment && typeof payment.id === 'string' ? payment.id : undefined,
        installments:
          payment && typeof payment.installments === 'number' ? payment.installments : null,
        ...(pixObj && typeof pixObj.qrCode === 'string'
          ? {
              pix: {
                qrCode: pixObj.qrCode,
                expirationDate: String(pixObj.expirationDate ?? ''),
              },
            }
          : {}),
      };
    });

    const paidStatuses = new Set(['paid', 'approved']);
    const refusedStatuses = new Set(['refused', 'declined', 'canceled', 'failed']);
    const allPartsPaid =
      paidStatuses.has(status) &&
      normalizedParts.length === 2 &&
      normalizedParts.every((p) => paidStatuses.has(p.status));

    const part1Paid = Boolean(normalizedParts[0] && paidStatuses.has(normalizedParts[0].status));
    const part2Refused = Boolean(
      normalizedParts[1] &&
        (refusedStatuses.has(normalizedParts[1].status) ||
          (partsCheck.combo === 'two_cards' && normalizedParts[1].status === 'not_charged'))
    );
    const part1Refused = Boolean(
      normalizedParts[0] && refusedStatuses.has(normalizedParts[0].status)
    );
    const partialApproval = part1Paid && part2Refused;

    const pixPart = normalizedParts.find((p) => p.paymentMethod === 'pix' && p.pix?.qrCode) || null;

    // NUNCA libera acesso se apenas 1 parte foi paga!
    if (orderId) {
      orderStates.set(orderId, {
        orderId,
        status,
        lastEvent: allPartsPaid ? 'purchase_approved' : 'multipayment_created',
        updatedAt: new Date().toISOString(),
        accessAction: allPartsPaid ? 'grant_email_via_cakto' : 'pending',
        isMultipayment: true,
        allPartsPaid,
        parts: normalizedParts,
      });
    }

    if (part1Refused) {
      return sendJson(res, 200, {
        orderId,
        refId,
        combo: partsCheck.combo,
        status: 'refused',
        allPartsPaid: false,
        partialApproval: false,
        parts: normalizedParts,
        canSuggestRecovery: true,
        error:
          'O primeiro cartão foi recusado, então a segunda parte não foi cobrada. Tente outro cartão ou ajuste os valores.',
      });
    }

    if (partialApproval) {
      console.warn('[cakto-multipayment] Partial approval detected (part 1 paid, part 2 refused)', {
        orderId,
        combo: partsCheck.combo,
      });
      return sendJson(res, 200, {
        orderId,
        refId,
        combo: partsCheck.combo,
        status: 'partial_refused',
        allPartsPaid: false,
        partialApproval: true,
        parts: normalizedParts,
        canSuggestRecovery: true,
        error:
          'O Cartão 1 foi aprovado, mas o Cartão 2 foi recusado. O acesso só é liberado com o valor completo pago. Caso o estorno automático do Cartão 1 não ocorra pela Cakto, fale com fpj.inovacaodigital@gmail.com informando o pedido.',
      });
    }

    return sendJson(res, 201, {
      orderId,
      refId,
      combo: partsCheck.combo,
      status,
      amountCents,
      allPartsPaid,
      partialApproval: false,
      parts: normalizedParts,
      pixPart: pixPart
        ? {
            paymentId: pixPart.paymentId || '',
            amountCents: pixPart.chargedAmountCents ?? pixPart.requestedAmountCents,
            qrCode: pixPart.pix!.qrCode,
            expirationDate: pixPart.pix!.expirationDate,
            // Limitação real da documentação oficial da Cakto: não há endpoint para regenerar apenas a parte Pix sem nova venda
            canRegenerateExpiredPixWithoutRechargingCard: false,
          }
        : null,
    });
  } catch (err) {
    console.error('[cakto-multipayment] Unexpected failure', {
      code: err instanceof Error ? err.message : 'unknown',
    });
    return sendJson(res, 502, {
      error: 'Erro temporário ao processar pagamento dividido. Tente novamente em instantes.',
    });
  }
}
