import crypto from 'crypto';

export const CAKTO_API_BASE = 'https://api.cakto.com.br/public_api';
export const EXPECTED_PRICE_CENTS = 4700; // R$ 47,00
export const DEFAULT_BUYER_SERVICE_FEE_CENTS = 99; // R$ 0,99 taxa de serviço
export const MAX_OFFER_INSTALLMENTS = 11; // Oferta ativa de R$47 permite até 11x (nunca 12x)
export const MIN_MULTIPAYMENT_PART_CENTS = 500; // R$ 5,00 mínimo documentado por parte

export interface CaktoConfigStatus {
  transparentEnabled: boolean;
  configured: boolean;
  missing: string[];
  hasWebhookSecret: boolean;
}

function cleanEnv(val: string | undefined): string {
  return (val || '').trim().replace(/^["']|["']$/g, '');
}

export function getCaktoServerConfig(): CaktoConfigStatus {
  const missing: string[] = [];
  if (!cleanEnv(process.env.CAKTO_CLIENT_ID)) missing.push('CAKTO_CLIENT_ID');
  if (!cleanEnv(process.env.CAKTO_CLIENT_SECRET)) missing.push('CAKTO_CLIENT_SECRET');
  if (!cleanEnv(process.env.CAKTO_OFFER_ID)) missing.push('CAKTO_OFFER_ID');

  const transparentEnabled = cleanEnv(process.env.CAKTO_TRANSPARENT_ENABLED) === 'true';
  return {
    transparentEnabled,
    configured: missing.length === 0,
    missing,
    hasWebhookSecret: Boolean(cleanEnv(process.env.CAKTO_WEBHOOK_SECRET)),
  };
}

// Cache em memória do token OAuth2 (válido durante a vida da instância serverless)
let cachedToken: { value: string; expiresAtMs: number; scope: string } | null = null;

export async function getCaktoAccessToken(): Promise<string> {
  const now = Date.now();
  if (cachedToken && cachedToken.expiresAtMs - 60_000 > now) {
    return cachedToken.value;
  }

  const clientId = cleanEnv(process.env.CAKTO_CLIENT_ID);
  const clientSecret = cleanEnv(process.env.CAKTO_CLIENT_SECRET);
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

  const data = (await resp.json()) as {
    access_token?: string;
    expires_in?: number | string;
    scope?: string;
  };
  if (!data.access_token) {
    throw new Error('CAKTO_TOKEN_EMPTY');
  }

  const expiresInSec = Number(data.expires_in) || 3600;
  cachedToken = {
    value: data.access_token,
    expiresAtMs: now + expiresInSec * 1000,
    scope: typeof data.scope === 'string' ? data.scope : '',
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

export function formatCentsToDecimalString(cents: number): string {
  const safe = Math.max(0, Math.round(cents));
  const whole = Math.floor(safe / 100);
  const frac = String(safe % 100).padStart(2, '0');
  return `${whole}.${frac}`;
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

const FORBIDDEN_RAW_CARD_KEYS = new Set([
  'cardnumber',
  'number',
  'cvv',
  'cvc',
  'securitycode',
  'pan',
]);

/**
 * PCI-DSS: bloqueia recursivamente qualquer envio de número de cartão ou CVV bruto ao servidor.
 */
export function hasForbiddenRawCardFields(value: unknown, depth = 0): boolean {
  if (depth > 6 || !value || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenRawCardFields(item, depth + 1));
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_RAW_CARD_KEYS.has(k.toLowerCase())) return true;
    if (hasForbiddenRawCardFields(v, depth + 1)) return true;
  }
  return false;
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
  const intlPhone =
    phoneDigits.startsWith('55') && phoneDigits.length >= 12 ? phoneDigits : `55${phoneDigits}`;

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

export interface InstallmentOption {
  installments: number;
  interestPercentage: number | null;
  installmentCents: number | null;
  totalCents: number | null;
  hasInterest: boolean;
}

export interface SmartInstallmentOption {
  installments: number;
  installmentCents: number;
  totalCents: number;
  buyerFeePerInstallmentCents: number;
}

export interface SmartInstallmentSnapshot {
  eligible: boolean;
  allowedInstallments: number[];
  unavailableReason: string | null;
  options: SmartInstallmentOption[];
}

export interface LiveOfferAndFeesSnapshot {
  priceCents: number;
  priceBrl: number;
  offerName: string;
  maxInstallments: number;
  minPartCents: number;
  buyerServiceFeeCents: number;
  buyerServiceFeeLabel: string | null;
  ratesAvailable: boolean;
  installmentOptions: InstallmentOption[];
  smartInstallment: SmartInstallmentSnapshot;
  acceptedMethods: {
    pix: boolean;
    credit_card: boolean;
    two_cards: boolean;
    card_and_pix: boolean;
    smart_installment: boolean;
  };
  diagnostics: {
    offerLoaded: boolean;
    feesLoaded: boolean;
    additionalInterestLoaded: boolean;
    productLoaded: boolean;
    missingScopes: string[];
    tokenHttpStatus?: number | null;
    offerHttpStatus?: number | null;
    feesHttpStatus?: number | null;
    additionalInterestHttpStatus?: number | null;
  };
}

let cachedSnapshot: { data: LiveOfferAndFeesSnapshot; expiresAtMs: number } | null = null;

/**
 * Calcula parcelas estritamente com base nas taxas reais retornadas por GET /public_api/fees/
 * e GET /public_api/installment-interest/. Nunca inventa taxas nem mostra 12x acima do limite real.
 */
export function buildRealInstallmentOptions(
  basePriceCents: number,
  maxInstallments: number,
  baseInterestByCount: Map<number, number | null>,
  additionalInterestActive: boolean,
  additionalInterestByCount: Map<number, number | null>,
  ratesAvailable: boolean,
  buyerServiceFeeCents: number
): InstallmentOption[] {
  const safeMax = Math.max(1, Math.min(MAX_OFFER_INSTALLMENTS, maxInstallments));
  const options: InstallmentOption[] = [];

  for (let n = 1; n <= safeMax; n++) {
    if (n === 1) {
      const totalCents = basePriceCents + buyerServiceFeeCents;
      options.push({
        installments: 1,
        interestPercentage: 0,
        installmentCents: totalCents,
        totalCents,
        hasInterest: false,
      });
      continue;
    }

    if (!ratesAvailable || !baseInterestByCount.has(n)) {
      // Não inventa valor nem taxa quando a API não retornou a tabela real
      options.push({
        installments: n,
        interestPercentage: null,
        installmentCents: null,
        totalCents: null,
        hasInterest: true,
      });
      continue;
    }

    const basePct = baseInterestByCount.get(n);
    if (basePct === null || basePct === undefined || !Number.isFinite(basePct)) {
      options.push({
        installments: n,
        interestPercentage: null,
        installmentCents: null,
        totalCents: null,
        hasInterest: true,
      });
      continue;
    }

    const addPct = additionalInterestActive ? (additionalInterestByCount.get(n) ?? 0) : 0;
    const totalPct = Math.round((basePct + (Number.isFinite(addPct) ? addPct : 0)) * 100) / 100;
    const totalWithInterestCents = Math.round((basePriceCents + buyerServiceFeeCents) * (1 + totalPct / 100));
    const installmentCents = Math.round(totalWithInterestCents / n);

    options.push({
      installments: n,
      interestPercentage: totalPct,
      installmentCents,
      totalCents: totalWithInterestCents,
      hasInterest: totalPct > 0,
    });
  }

  return options;
}

export async function getLiveOfferAndFeesSnapshot(): Promise<LiveOfferAndFeesSnapshot> {
  const now = Date.now();
  if (cachedSnapshot && cachedSnapshot.expiresAtMs > now) {
    return cachedSnapshot.data;
  }

  const cfg = getCaktoServerConfig();
  const fallbackSnapshot: LiveOfferAndFeesSnapshot = {
    priceCents: EXPECTED_PRICE_CENTS,
    priceBrl: EXPECTED_PRICE_CENTS / 100,
    offerName: 'Shopee Curso',
    maxInstallments: MAX_OFFER_INSTALLMENTS,
    minPartCents: MIN_MULTIPAYMENT_PART_CENTS,
    buyerServiceFeeCents: DEFAULT_BUYER_SERVICE_FEE_CENTS,
    buyerServiceFeeLabel: 'Taxa de serviço',
    ratesAvailable: false,
    installmentOptions: buildRealInstallmentOptions(
      EXPECTED_PRICE_CENTS,
      MAX_OFFER_INSTALLMENTS,
      new Map(),
      false,
      new Map(),
      false,
      DEFAULT_BUYER_SERVICE_FEE_CENTS
    ),
    smartInstallment: {
      eligible: false,
      allowedInstallments: [],
      unavailableReason: cfg.configured ? null : 'credentials_not_configured',
      options: [],
    },
    acceptedMethods: {
      pix: true,
      credit_card: true,
      two_cards: true,
      card_and_pix: true,
      smart_installment: false,
    },
    diagnostics: {
      offerLoaded: false,
      feesLoaded: false,
      additionalInterestLoaded: false,
      productLoaded: false,
      missingScopes: [],
    },
  };

  if (!cfg.configured) {
    return fallbackSnapshot;
  }

  const offerId = process.env.CAKTO_OFFER_ID!.trim();
  const missingScopes: string[] = [];

  try {
    const token = await getCaktoAccessToken();
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    };

    const fetchWithTimeout = async (url: string) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4500);
      try {
        return await fetch(url, { method: 'GET', headers, signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
    };

    const [offerResp, feesResp, addInterestResp] = await Promise.all([
      fetchWithTimeout(`${CAKTO_API_BASE}/offers/${encodeURIComponent(offerId)}/`).catch(() => null),
      fetchWithTimeout(`${CAKTO_API_BASE}/fees/`).catch(() => null),
      fetchWithTimeout(`${CAKTO_API_BASE}/installment-interest/`).catch(() => null),
    ]);

    let priceCents = EXPECTED_PRICE_CENTS;
    let offerName = 'Shopee Curso';
    let offerLoaded = false;
    let productLoaded = false;
    let smartEligible = false;
    let smartAllowed: number[] = [];
    let smartUnavailableReason: string | null = null;
    let smartInPaymentMethods = false;
    let productId = '';

    if (offerResp?.ok) {
      offerLoaded = true;
      const offerData = (await offerResp.json().catch(() => ({}))) as Record<string, unknown>;
      const parsedPrice = parseMoneyToCents(offerData.price);
      if (parsedPrice && parsedPrice > 0) {
        priceCents = parsedPrice;
      }
      if (typeof offerData.name === 'string' && offerData.name.trim()) {
        offerName = offerData.name.trim();
      }
      if (typeof offerData.product === 'string') {
        productId = offerData.product.trim();
      }

      const si = offerData.smart_installment as Record<string, unknown> | undefined;
      if (si && typeof si === 'object') {
        const checkoutOpt = (si.checkout_option as Record<string, unknown>) || {};
        smartInPaymentMethods = checkoutOpt.in_payment_methods === true;
        smartUnavailableReason =
          typeof si.unavailable_reason === 'string' ? si.unavailable_reason : null;

        const rawAllowed = Array.isArray(si.allowed_installments) ? si.allowed_installments : [];
        const maxFromCheckout =
          typeof checkoutOpt.max_installments === 'number' && checkoutOpt.max_installments > 0
            ? checkoutOpt.max_installments
            : MAX_OFFER_INSTALLMENTS;

        smartAllowed = rawAllowed
          .map((n) => Number(n))
          .filter((n) => Number.isInteger(n) && n >= 2 && n <= Math.min(MAX_OFFER_INSTALLMENTS, maxFromCheckout))
          .sort((a, b) => a - b);

        // Conforme docs.cakto.com.br: quando in_payment_methods === true, o produto controla a habilitação
        if (smartInPaymentMethods) {
          smartEligible = Boolean(si.eligible) && smartAllowed.length > 0;
        } else {
          smartEligible = Boolean(si.eligible) && checkoutOpt.enabled === true && smartAllowed.length > 0;
        }
      }
    } else if (offerResp && (offerResp.status === 401 || offerResp.status === 403)) {
      missingScopes.push('read offers');
    }

    // Se smart_installment depende de paymentMethods do produto, consulta GET /public_api/products/{id}/
    let productMethods: string[] | null = null;
    if (productId) {
      const prodResp = await fetchWithTimeout(
        `${CAKTO_API_BASE}/products/${encodeURIComponent(productId)}/`
      ).catch(() => null);
      if (prodResp?.ok) {
        productLoaded = true;
        const prodData = (await prodResp.json().catch(() => ({}))) as Record<string, unknown>;
        if (Array.isArray(prodData.paymentMethods)) {
          productMethods = prodData.paymentMethods.map((m) => String(m).toLowerCase());
          if (smartInPaymentMethods) {
            smartEligible = smartEligible && productMethods.includes('smart_installment');
          }
        }
      }
    }

    let feesLoaded = false;
    let buyerServiceFeeCents = DEFAULT_BUYER_SERVICE_FEE_CENTS;
    let buyerServiceFeeLabel: string | null = 'Taxa de serviço';
    const baseInterestByCount = new Map<number, number | null>();

    if (feesResp?.ok) {
      feesLoaded = true;
      const feesData = (await feesResp.json().catch(() => ({}))) as Record<string, unknown>;

      if (Array.isArray(feesData.creditCardInstallments)) {
        for (const row of feesData.creditCardInstallments as Array<Record<string, unknown>>) {
          const count = Number(row.installments);
          const pct = row.interestPercentage === null ? null : Number(row.interestPercentage);
          if (Number.isInteger(count) && count >= 1 && count <= MAX_OFFER_INSTALLMENTS) {
            baseInterestByCount.set(count, Number.isFinite(pct as number) ? (pct as number) : null);
          }
        }
      }

      if (Array.isArray(feesData.customerFees)) {
        for (const fee of feesData.customerFees as Array<Record<string, unknown>>) {
          const pm = fee.paymentMethod ? String(fee.paymentMethod).toLowerCase() : null;
          // Taxa global do comprador (paymentMethod: null) ou aplicável ao cartão/Pix
          if (!pm || pm === 'credit_card' || pm === 'pix') {
            const fixedCents = parseMoneyToCents(fee.amount) ?? 0;
            const pct = typeof fee.percentage === 'number' && Number.isFinite(fee.percentage) ? fee.percentage : 0;
            const pctCents = pct > 0 ? Math.round((priceCents * pct) / 100) : 0;
            const totalFee = fixedCents + pctCents;
            if (totalFee > buyerServiceFeeCents) {
              buyerServiceFeeCents = totalFee;
              buyerServiceFeeLabel =
                typeof fee.name === 'string' && fee.name.trim() ? fee.name.trim() : 'Taxa de serviço';
            }
          }
        }
      }
    } else if (feesResp && (feesResp.status === 401 || feesResp.status === 403)) {
      missingScopes.push('read payments (/fees/)');
    }

    let additionalInterestLoaded = false;
    let additionalInterestActive = false;
    const additionalInterestByCount = new Map<number, number | null>();

    if (addInterestResp?.ok) {
      additionalInterestLoaded = true;
      const addData = (await addInterestResp.json().catch(() => ({}))) as Record<string, unknown>;
      additionalInterestActive = addData.active === true;
      if (Array.isArray(addData.installments)) {
        for (const row of addData.installments as Array<Record<string, unknown>>) {
          const count = Number(row.installments);
          const pct = row.interestPercentage === null ? null : Number(row.interestPercentage);
          if (Number.isInteger(count) && count >= 2 && count <= MAX_OFFER_INSTALLMENTS) {
            additionalInterestByCount.set(count, Number.isFinite(pct as number) ? (pct as number) : null);
          }
        }
      }
    }

    // Parcelas do cartão: respeita estritamente teto de 11x da oferta ativa (nunca 12x)
    const maxInstallments = MAX_OFFER_INSTALLMENTS;
    const ratesAvailable = feesLoaded && baseInterestByCount.size > 0;
    const installmentOptions = buildRealInstallmentOptions(
      priceCents,
      maxInstallments,
      baseInterestByCount,
      additionalInterestActive,
      additionalInterestByCount,
      ratesAvailable,
      buyerServiceFeeCents
    );

    // Parcelamento Inteligente: sem juros para o cliente; taxa de serviço (se ativa) incide por parcela conforme docs
    const smartOptions: SmartInstallmentOption[] = smartEligible
      ? smartAllowed.map((n) => {
          const basePerInst = Math.round(priceCents / n);
          const instWithFee = basePerInst + buyerServiceFeeCents;
          return {
            installments: n,
            installmentCents: instWithFee,
            totalCents: instWithFee * n,
            buyerFeePerInstallmentCents: buyerServiceFeeCents,
          };
        })
      : [];

    const snapshot: LiveOfferAndFeesSnapshot = {
      priceCents,
      priceBrl: priceCents / 100,
      offerName,
      maxInstallments,
      minPartCents: MIN_MULTIPAYMENT_PART_CENTS,
      buyerServiceFeeCents,
      buyerServiceFeeLabel,
      ratesAvailable,
      installmentOptions,
      smartInstallment: {
        eligible: smartEligible && smartOptions.length > 0,
        allowedInstallments: smartEligible ? smartAllowed : [],
        unavailableReason: smartEligible ? null : smartUnavailableReason,
        options: smartOptions,
      },
      acceptedMethods: {
        pix: !productMethods || productMethods.includes('pix'),
        credit_card: !productMethods || productMethods.includes('credit_card'),
        two_cards: !productMethods || productMethods.includes('credit_card'),
        card_and_pix:
          !productMethods ||
          (productMethods.includes('credit_card') && productMethods.includes('pix')),
        smart_installment: smartEligible && smartOptions.length > 0,
      },
      diagnostics: {
        offerLoaded,
        feesLoaded,
        additionalInterestLoaded,
        productLoaded,
        missingScopes,
        tokenHttpStatus: 200,
        offerHttpStatus: offerResp?.status ?? null,
        feesHttpStatus: feesResp?.status ?? null,
        additionalInterestHttpStatus: addInterestResp?.status ?? null,
      },
    };

    cachedSnapshot = {
      data: snapshot,
      expiresAtMs: now + 60_000,
    };
    return snapshot;
  } catch (err) {
    const httpStatus =
      err && typeof err === 'object' && 'httpStatus' in err
        ? Number((err as { httpStatus?: unknown }).httpStatus) || null
        : null;
    console.warn('[cakto-snapshot] Failed to fetch live offer/fees', {
      code: err instanceof Error ? err.message : 'unknown',
      httpStatus,
    });
    return {
      ...fallbackSnapshot,
      diagnostics: {
        ...fallbackSnapshot.diagnostics,
        tokenHttpStatus: httpStatus,
      },
    };
  }
}

export interface ValidatedMultipaymentPart {
  paymentMethod: 'credit_card' | 'pix';
  amountCents: number;
  amount: string;
  installments?: number;
  card?: { token: string };
}

export interface MultipaymentValidationResult {
  ok: boolean;
  parts?: [ValidatedMultipaymentPart, ValidatedMultipaymentPart];
  combo?: 'two_cards' | 'card_and_pix';
  error?: string;
}

/**
 * Valida partes de multipayment estritamente conforme docs.cakto.com.br:
 * - Exatamente 2 partes: [credit_card, credit_card] ou [credit_card, pix] (cartão sempre primeiro)
 * - Mínimo R$ 5,00 (500 centavos) por parte
 * - Soma exata igual ao valor da oferta (sem incluir taxa de serviço, que a Cakto cobra na 1a parte)
 * - Somente credit_card leva card.token e installments (1..maxInstallments, máximo 11)
 */
export function validateMultipaymentParts(
  rawParts: unknown,
  expectedTotalCents: number = EXPECTED_PRICE_CENTS,
  maxInstallments: number = MAX_OFFER_INSTALLMENTS
): MultipaymentValidationResult {
  if (!Array.isArray(rawParts) || rawParts.length !== 2) {
    return {
      ok: false,
      error: 'O pagamento dividido exige exatamente duas partes válidas.',
    };
  }

  const p1 = rawParts[0] as Record<string, unknown>;
  const p2 = rawParts[1] as Record<string, unknown>;
  const m1 = String(p1?.paymentMethod || '').trim();
  const m2 = String(p2?.paymentMethod || '').trim();

  if (m1 !== 'credit_card' || (m2 !== 'credit_card' && m2 !== 'pix')) {
    return {
      ok: false,
      error:
        'Combinação inválida. Use Dois Cartões ou Cartão + Pix (o cartão deve ser sempre a primeira parte).',
    };
  }

  const cents1 = parseMoneyToCents(p1.amount);
  const cents2 = parseMoneyToCents(p2.amount);

  if (cents1 === null || cents2 === null) {
    return { ok: false, error: 'Informe valores válidos em reais para as duas partes.' };
  }
  if (cents1 < MIN_MULTIPAYMENT_PART_CENTS || cents2 < MIN_MULTIPAYMENT_PART_CENTS) {
    return {
      ok: false,
      error: 'O valor mínimo permitido em cada parte é de R$ 5,00.',
    };
  }
  if (cents1 + cents2 !== expectedTotalCents) {
    return {
      ok: false,
      error: `A soma das duas partes deve ser exatamente R$ ${formatCentsToDecimalString(expectedTotalCents).replace('.', ',')}.`,
    };
  }

  const safeMax = Math.max(1, Math.min(MAX_OFFER_INSTALLMENTS, maxInstallments));

  const validateCardPart = (
    rawPart: Record<string, unknown>,
    cents: number,
    label: string
  ): { ok: boolean; part?: ValidatedMultipaymentPart; error?: string } => {
    const cardObj = (rawPart.card as Record<string, unknown>) || {};
    const token =
      typeof cardObj.token === 'string'
        ? cardObj.token.trim()
        : typeof rawPart.cardToken === 'string'
          ? rawPart.cardToken.trim()
          : '';
    if (!token || token.length < 8) {
      return { ok: false, error: `Token inválido no ${label}. Confira os dados do cartão.` };
    }
    const inst = rawPart.installments === undefined ? 1 : Number(rawPart.installments);
    if (!Number.isInteger(inst) || inst < 1 || inst > safeMax) {
      return {
        ok: false,
        error: `Parcelas inválidas no ${label}. Esta oferta permite de 1x até ${safeMax}x.`,
      };
    }
    return {
      ok: true,
      part: {
        paymentMethod: 'credit_card',
        amountCents: cents,
        amount: formatCentsToDecimalString(cents),
        installments: inst,
        card: { token },
      },
    };
  };

  const v1 = validateCardPart(p1, cents1, 'Cartão 1');
  if (!v1.ok || !v1.part) return { ok: false, error: v1.error };

  if (m2 === 'credit_card') {
    const v2 = validateCardPart(p2, cents2, 'Cartão 2');
    if (!v2.ok || !v2.part) return { ok: false, error: v2.error };
    return {
      ok: true,
      combo: 'two_cards',
      parts: [v1.part, v2.part],
    };
  }

  return {
    ok: true,
    combo: 'card_and_pix',
    parts: [
      v1.part,
      {
        paymentMethod: 'pix',
        amountCents: cents2,
        amount: formatCentsToDecimalString(cents2),
      },
    ],
  };
}

export function mapRefusalCategoryMessage(category: unknown): string {
  switch (String(category || '').toLowerCase()) {
    case 'issuer_declined':
      return 'O banco emissor recusou a transação. Você pode tentar outro cartão, dividir o valor ou pagar via Pix.';
    case 'insufficient_funds':
      return 'Limite ou saldo insuficiente neste cartão. Você pode tentar outro cartão, dividir em Dois Cartões, Cartão + Pix ou usar Parcelamento Inteligente.';
    case 'invalid_card':
      return 'Os dados do cartão parecem inválidos. Confira os números digitados ou tente outro cartão.';
    case 'authentication_failed':
      return 'Não foi possível concluir a autenticação de segurança (3DS) do banco. Tente novamente ou use Pix.';
    case 'security_review':
      return 'O pagamento não foi autorizado pela análise de segurança. Tente outro cartão ou conclua pelo Pix.';
    case 'attempt_limit':
      return 'Muitas tentativas em sequência. Aguarde alguns minutos ou conclua pelo Pix.';
    case 'not_paid_in_time':
      return 'O pagamento não foi concluído dentro do prazo. Gere uma nova cobrança.';
    case 'processing_error':
    default:
      return 'Não foi possível aprovar o pagamento agora. Tente outro cartão, pagamento dividido ou Pix.';
  }
}

export function isLimitOrDeclineRefusal(category: unknown): boolean {
  const c = String(category || '').toLowerCase();
  return c === 'insufficient_funds' || c === 'issuer_declined' || c === 'processing_error' || c === '';
}

export function mapCaktoHttpError(
  status: number,
  retryAfter?: string | null
): {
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
      message:
        'Checkout direto temporariamente indisponível por permissão de credenciais. Tente novamente em instantes.',
    };
  }
  if (status === 400 || status === 422) {
    return {
      httpStatus: 400,
      message: 'Verifique os dados informados (nome, e-mail, telefone, CPF/CNPJ e forma de pagamento) e tente novamente.',
    };
  }
  return {
    httpStatus: 502,
    message: 'Instabilidade momentânea ao comunicar com a operadora de pagamento. Tente novamente em instantes.',
  };
}

export interface OrderPartState {
  sequence: number;
  paymentMethod: string;
  requestedAmountCents: number;
  chargedAmountCents: number | null;
  status: string;
  paymentId?: string;
  installments?: number | null;
  pix?: {
    qrCode: string;
    expirationDate: string;
  };
}

// Registro leve em memória por instância para deduplicação e consulta rápida de status
export interface OrderEventState {
  orderId: string;
  parentOrderId?: string;
  status: string;
  lastEvent: string;
  updatedAt: string;
  accessAction: 'pending' | 'grant_email_via_cakto' | 'revoke_pending' | 'email_failed_alert';
  refusalCategory?: string;
  isMultipayment?: boolean;
  allPartsPaid?: boolean;
  parts?: OrderPartState[];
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
