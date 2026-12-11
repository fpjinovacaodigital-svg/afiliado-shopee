import crypto from 'crypto';

export const CAKTO_API_BASE = 'https://api.cakto.com.br/public_api';
export const EXPECTED_PRICE_CENTS = 4700; // R$ 47,00

export interface CaktoConfigStatus {
  transparentEnabled: boolean;
  configured: boolean;
  missing: string[];
  hasWebhookSecret: boolean;
}

export function getCaktoServerConfig(): CaktoConfigStatus {
  const missing: string[] = [];
  if (!process.env.CAKTO_CLIENT_ID?.trim()) missing.push('CAKTO_CLIENT_ID');
  if (!process.env.CAKTO_CLIENT_SECRET?.trim()) missing.push('CAKTO_CLIENT_SECRET');
  if (!process.env.CAKTO_OFFER_ID?.trim()) missing.push('CAKTO_OFFER_ID');

  const transparentEnabled = process.env.CAKTO_TRANSPARENT_ENABLED === 'true';
  return {
    transparentEnabled,
    configured: missing.length === 0,
    missing,
    hasWebhookSecret: Boolean(process.env.CAKTO_WEBHOOK_SECRET?.trim()),
  };
}

// Cache em memória do token OAuth2 (válido durante a vida da instância serverless)
let cachedToken: { value: string; expiresAtMs: number } | null = null;

export async function getCaktoAccessToken(): Promise<string> {
  const now = Date.now();
  if (cachedToken && cachedToken.expiresAtMs - 60_000 > now) {
    return cachedToken.value;
  }

  const clientId = process.env.CAKTO_CLIENT_ID?.trim();
  const clientSecret = process.env.CAKTO_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error('CAKTO_CREDENTIALS_MISSING');
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
  });

  const resp = await fetch(`${CAKTO_API_BASE}/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!resp.ok) {
    const status = resp.status;
    console.error('[cakto-auth] Token request failed', { status });
    throw Object.assign(new Error('CAKTO_AUTH_FAILED'), { httpStatus: status });
  }

  const data = (await resp.json()) as { access_token?: string; expires_in?: number | string };
  if (!data.access_token) {
    throw new Error('CAKTO_TOKEN_EMPTY');
  }

  const expiresInSec = Number(data.expires_in) || 3600;
  cachedToken = {
    value: data.access_token,
    expiresAtMs: now + expiresInSec * 1000,
  };
  return cachedToken.value;
}

/**
 * Converte valores monetários (número ou texto decimal ex: "47.00" / 47) para centavos inteiros.
 * Nunca soma número com string.
 */
export function parseMoneyToCents(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.round(raw * 100);
  }
  if (typeof raw === 'string') {
    const clean = raw.trim().replace(',', '.');
    if (!/^\d+(\.\d{1,4})?$/.test(clean)) return null;
    const num = Number(clean);
    return Number.isFinite(num) ? Math.round(num * 100) : null;
  }
  return null;
}

export function onlyDigits(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\D/g, '') : '';
}

export function isValidCpf(cpf: string): boolean {
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(cpf[i]) * (10 - i);
  let d1 = (sum * 10) % 11;
  if (d1 === 10) d1 = 0;
  if (d1 !== Number(cpf[9])) return false;
  sum = 0;
  for (let i = 0; i < 10; i++) sum += Number(cpf[i]) * (11 - i);
  let d2 = (sum * 10) % 11;
  if (d2 === 10) d2 = 0;
  return d2 === Number(cpf[10]);
}

export function isValidCnpj(cnpj: string): boolean {
  if (cnpj.length !== 14 || /^(\d)\1{13}$/.test(cnpj)) return false;
  const calc = (base: string, weights: number[]) => {
    const sum = base.split('').reduce((acc, ch, i) => acc + Number(ch) * weights[i], 0);
    const rem = sum % 11;
    return rem < 2 ? 0 : 11 - rem;
  };
  const d1 = calc(cnpj.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  if (d1 !== Number(cnpj[12])) return false;
  const d2 = calc(cnpj.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return d2 === Number(cnpj[13]);
}

export interface ValidatedCustomer {
  name: string;
  email: string;
  phone: string;
  fingerprint: string;
  docType: 'cpf' | 'cnpj';
  docNumber: string;
}

export interface CustomerValidationResult {
  ok: boolean;
  customer?: ValidatedCustomer;
  error?: string;
}

export function validateCustomerInput(raw: Record<string, unknown>): CustomerValidationResult {
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const email = typeof raw.email === 'string' ? raw.email.trim().toLowerCase() : '';
  const phoneDigits = onlyDigits(raw.phone);
  const docDigits = onlyDigits(raw.docNumber ?? raw.doc);
  const fingerprint = typeof raw.fingerprint === 'string' ? raw.fingerprint.trim().slice(0, 128) : '';

  if (name.length < 3 || !name.includes(' ')) {
    return { ok: false, error: 'Informe seu nome e sobrenome completos.' };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: 'Informe um e-mail válido para receber o acesso ao curso.' };
  }
  if (phoneDigits.length < 10 || phoneDigits.length > 13) {
    return { ok: false, error: 'Informe seu telefone com DDD válido.' };
  }
  const intlPhone = phoneDigits.startsWith('55') && phoneDigits.length >= 12
    ? phoneDigits
    : `55${phoneDigits}`;

  let docType: 'cpf' | 'cnpj';
  if (docDigits.length === 11 && isValidCpf(docDigits)) {
    docType = 'cpf';
  } else if (docDigits.length === 14 && isValidCnpj(docDigits)) {
    docType = 'cnpj';
  } else {
    return { ok: false, error: 'CPF ou CNPJ inválido. Confira os números digitados.' };
  }

  return {
    ok: true,
    customer: {
      name,
      email,
      phone: intlPhone,
      fingerprint: fingerprint || crypto.randomUUID(),
      docType,
      docNumber: docDigits,
    },
  };
}

export function sanitizeTrackingMetadata(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  const allowed = [
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_content',
    'utm_term',
    'sck',
    'fbc',
    'fbp',
  ];
  const out: Record<string, string> = {};
  const src = raw as Record<string, unknown>;
  for (const key of allowed) {
    const v = src[key];
    if (typeof v === 'string' && v.trim()) {
      out[key] = v.trim().slice(0, 200);
    }
  }
  return out;
}

export function isValidUuid(val: unknown): val is string {
  return (
    typeof val === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val.trim())
  );
}

export function mapRefusalCategoryMessage(category: unknown): string {
  switch (String(category || '').toLowerCase()) {
    case 'issuer_declined':
      return 'O banco emissor recusou a transação. Tente outro cartão ou pague via Pix.';
    case 'insufficient_funds':
      return 'Saldo ou limite insuficiente no cartão informado. Tente outro cartão ou Pix.';
    case 'invalid_card':
      return 'Os dados do cartão parecem inválidos. Confira os dados ou tente outro cartão.';
    case 'authentication_failed':
      return 'Não foi possível concluir a autenticação de segurança (3DS) do banco. Tente novamente ou use Pix.';
    case 'security_review':
      return 'O pagamento não foi autorizado pela análise de segurança. Tente outro cartão ou Pix.';
    case 'attempt_limit':
      return 'Muitas tentativas em sequência. Aguarde alguns minutos ou conclua pelo Pix.';
    case 'not_paid_in_time':
      return 'O pagamento não foi concluído dentro do prazo. Gere uma nova cobrança.';
    case 'processing_error':
    default:
      return 'Não foi possível aprovar o pagamento agora. Tente novamente ou utilize o Pix.';
  }
}

export function mapCaktoHttpError(status: number, retryAfter?: string | null): {
  httpStatus: number;
  message: string;
  retryAfterSeconds?: number;
} {
  if (status === 429) {
    const sec = Number(retryAfter) || 15;
    return {
      httpStatus: 429,
      message: `Muitas requisições no momento. Aguarde ${sec} segundos e tente novamente.`,
      retryAfterSeconds: sec,
    };
  }
  if (status === 409) {
    return {
      httpStatus: 409,
      message: 'Já existe uma tentativa em andamento para este pedido. Aguarde alguns segundos.',
    };
  }
  if (status === 401 || status === 403) {
    return {
      httpStatus: 503,
      message: 'Checkout direto temporariamente indisponível por configuração de credenciais. Use a opção de contingência.',
    };
  }
  if (status === 400 || status === 422) {
    return {
      httpStatus: 400,
      message: 'Verifique os dados informados (nome, e-mail, telefone e CPF/CNPJ) e tente novamente.',
    };
  }
  return {
    httpStatus: 502,
    message: 'Instabilidade momentânea ao comunicar com a Cakto. Tente novamente em instantes.',
  };
}

// Registro leve em memória por instância para deduplicação e consulta rápida de status de webhook
export interface OrderEventState {
  orderId: string;
  status: string;
  lastEvent: string;
  updatedAt: string;
  accessAction: 'pending' | 'grant_email_via_cakto' | 'revoke_pending' | 'email_failed_alert';
}

export const processedWebhookKeys = new Set<string>();
export const orderStates = new Map<string, OrderEventState>();

export function verifyCaktoWebhookSignature(
  rawBody: Buffer,
  timestampHeader: string | undefined,
  signatureHeader: string | undefined,
  secret: string,
  nowMs: number = Date.now()
): { valid: boolean; reason?: string } {
  if (!timestampHeader || !signatureHeader) {
    return { valid: false, reason: 'missing_headers' };
  }

  const tsNum = Number(timestampHeader.trim());
  if (!Number.isFinite(tsNum)) {
    return { valid: false, reason: 'invalid_timestamp' };
  }
  // Aceita timestamp em segundos ou milissegundos e rejeita fora da janela de 5 minutos (300s)
  const tsMs = tsNum > 1e12 ? tsNum : tsNum * 1000;
  if (Math.abs(nowMs - tsMs) > 300_000) {
    return { valid: false, reason: 'timestamp_out_of_window' };
  }

  const trimmedSig = signatureHeader.trim();
  const providedHex = trimmedSig.startsWith('v1=') ? trimmedSig.slice(3) : trimmedSig;
  if (!/^[0-9a-f]{64}$/i.test(providedHex)) {
    return { valid: false, reason: 'malformed_signature' };
  }

  const prefix = Buffer.from(`${timestampHeader.trim()}.`, 'utf8');
  const payloadToSign = Buffer.concat([prefix, rawBody]);
  const expectedHex = crypto.createHmac('sha256', secret).update(payloadToSign).digest('hex');

  const a = Buffer.from(providedHex.toLowerCase(), 'hex');
  const b = Buffer.from(expectedHex.toLowerCase(), 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'signature_mismatch' };
  }
  return { valid: true };
}
