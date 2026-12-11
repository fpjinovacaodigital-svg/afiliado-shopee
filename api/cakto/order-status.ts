import type { IncomingMessage, ServerResponse } from 'http';
import {
  CAKTO_API_BASE,
  getCaktoAccessToken,
  getCaktoServerConfig,
  mapCaktoHttpError,
  orderStates,
  parseMoneyToCents,
} from '../_lib/cakto.js';

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET') {
    return sendJson(res, 405, { error: 'Método não permitido.' });
  }

  const url = new URL(req.url || '/', 'http://localhost');
  const orderId = (url.searchParams.get('id') || '').trim();
  if (!orderId || !/^[a-zA-Z0-9_-]{4,80}$/.test(orderId)) {
    return sendJson(res, 400, { error: 'ID do pedido inválido.' });
  }

  // Primeiro checa se o webhook já confirmou o pagamento completo nesta instância
  const cached = orderStates.get(orderId);
  if (cached && cached.allPartsPaid && (cached.status === 'paid' || cached.status === 'approved')) {
    return sendJson(res, 200, {
      orderId,
      status: 'paid',
      allPartsPaid: true,
      parts: cached.parts ?? null,
      source: 'webhook_cache',
    });
  }

  const cfg = getCaktoServerConfig();
  if (!cfg.configured) {
    return sendJson(res, 503, { error: 'Consulta de pedido indisponível sem credenciais Cakto.' });
  }

  try {
    const accessToken = await getCaktoAccessToken();
    const caktoResp = await fetch(`${CAKTO_API_BASE}/orders/${encodeURIComponent(orderId)}/`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    });

    if (!caktoResp.ok) {
      const mapped = mapCaktoHttpError(caktoResp.status, caktoResp.headers.get('retry-after'));
      return sendJson(res, mapped.httpStatus, { error: mapped.message });
    }

    const data = (await caktoResp.json()) as Record<string, unknown>;
    const status = String(data.status ?? 'waiting_payment');
    const amountCents = parseMoneyToCents(data.amount) ?? 4700;
    const isPaid = status === 'paid' || status === 'approved';

    // Se o pedido for multipayment, sincroniza estado das partes quando a venda completa é paga
    let parts = cached?.parts ?? null;
    if (isPaid && parts) {
      parts = parts.map((p) => ({ ...p, status: 'paid' }));
    }

    if (isPaid) {
      orderStates.set(orderId, {
        orderId,
        status: 'paid',
        lastEvent: 'purchase_approved',
        updatedAt: new Date().toISOString(),
        accessAction: 'grant_email_via_cakto',
        isMultipayment: cached?.isMultipayment,
        allPartsPaid: true,
        parts: parts ?? undefined,
      });
    }

    return sendJson(res, 200, {
      orderId,
      status,
      amountCents,
      allPartsPaid: isPaid,
      parts,
      refusalCategory: cached?.refusalCategory ?? null,
      smartInstallment:
        data.smart_installment && typeof data.smart_installment === 'object'
          ? data.smart_installment
          : null,
      source: 'cakto_api',
    });
  } catch (err) {
    console.error('[cakto-order-status] Failed', {
      code: err instanceof Error ? err.message : 'unknown',
    });
    return sendJson(res, 502, { error: 'Não foi possível consultar o status do pedido agora.' });
  }
}
