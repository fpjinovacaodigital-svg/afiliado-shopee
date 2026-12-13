import QRCode from 'qrcode';
import {
  trackAddPaymentInfo,
  trackApprovedPurchase,
  trackInitiateCheckout,
  type TrackedPaymentMethod,
} from './metaPixel';

export interface CheckoutOptions {
  fallbackUrl: string;
  priceBrl: number;
  courseName: string;
}

type UiPaymentMethod =
  | 'pix'
  | 'credit_card'
  | 'two_cards'
  | 'card_and_pix'
  | 'smart_installment';

interface InstallmentOption {
  installments: number;
  interestPercentage: number | null;
  installmentCents: number | null;
  totalCents: number | null;
  hasInterest: boolean;
}

interface SmartInstallmentOption {
  installments: number;
  installmentCents: number;
  totalCents: number;
  buyerFeePerInstallmentCents: number;
}

interface ServerCheckoutConfig {
  transparentReady: boolean;
  transparentEnabled: boolean;
  configured: boolean;
  missingServerVars: string[];
  priceBrl: number;
  priceCents: number;
  offerName?: string;
  maxInstallments: number;
  minPartCents: number;
  buyerServiceFeeCents: number;
  buyerServiceFeeLabel: string | null;
  ratesAvailable: boolean;
  installmentOptions: InstallmentOption[];
  smartInstallment: {
    eligible: boolean;
    allowedInstallments: number[];
    unavailableReason: string | null;
    options: SmartInstallmentOption[];
  };
  acceptedMethods: {
    pix: boolean;
    credit_card: boolean;
    two_cards: boolean;
    card_and_pix: boolean;
    smart_installment: boolean;
  };
}

interface PartStatusItem {
  sequence: number;
  paymentMethod: string;
  requestedAmountCents: number;
  chargedAmountCents: number | null;
  status: string;
  paymentId?: string;
  installments?: number | null;
}

interface SmartScheduleItem {
  installment?: number;
  due_at?: string;
  date?: string;
  amount?: number | string;
  status?: string;
}

interface SmartInstallmentResponse {
  plan_id?: string;
  installments?: number;
  installment_amount?: number | string;
  plan_amount?: number | string;
  next_installment_at?: string | null;
  schedule?: SmartScheduleItem[];
}

// Tipagem conforme documentação oficial do SDK em docs.cakto.com.br (cakto-sdk.min.js)
interface CaktoSdkInstance {
  initAntifraud?: () => Promise<void> | void;
  completeAntifraudProfile?: () => Promise<void> | void;
  getAntifraudReference?: () => string;
  cleanupAntifraud?: () => void;
  createToken?: (card: {
    holderName?: string;
    cardNumber: string;
    cvv: string;
    expMonth: string;
    expYear: string;
  }) => Promise<{ cardToken?: string; token?: string; id?: string }>;
  authenticate3DS?: (params: Record<string, unknown>) => Promise<{
    success?: boolean;
    error?: string;
    cavv?: string | null;
    eci?: string | null;
    xid?: string | null;
    referenceId?: string | null;
    version?: string | null;
    dataOnly?: boolean;
  }>;
}

declare global {
  interface Window {
    Cakto?: {
      CaktoSDK?: new (opts: { client_id: string }) => CaktoSdkInstance;
    };
  }
}

const CAKTO_SDK_URL = 'https://cakto-sdk.pages.dev/cakto-sdk.min.js';
let sdkInstancePromise: Promise<CaktoSdkInstance | null> | null = null;
let antifraudStarted = false;

function loadCaktoSdkOnDemand(): Promise<CaktoSdkInstance | null> {
  const sdkClientId = (import.meta.env.VITE_CAKTO_SDK_CLIENT_ID || '').trim();
  if (!sdkClientId) return Promise.resolve(null);
  if (sdkInstancePromise) return sdkInstancePromise;

  sdkInstancePromise = new Promise((resolve) => {
    const initFromWindow = () => {
      try {
        if (window.Cakto && typeof window.Cakto.CaktoSDK === 'function') {
          resolve(new window.Cakto.CaktoSDK({ client_id: sdkClientId }));
          return;
        }
      } catch {
        // fallback controlado
      }
      resolve(null);
    };

    if (window.Cakto?.CaktoSDK) {
      initFromWindow();
      return;
    }

    const script = document.createElement('script');
    script.src = CAKTO_SDK_URL;
    script.async = true;
    script.onload = initFromWindow;
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });

  return sdkInstancePromise;
}

function onlyDigits(val: string): string {
  return val.replace(/\D/g, '');
}

function formatCentsBrl(cents: number): string {
  const safe = Math.max(0, Math.round(cents));
  return `R$ ${(safe / 100).toFixed(2).replace('.', ',')}`;
}

function formatCurrencyInputFromDigits(raw: string): string {
  const digits = onlyDigits(raw).slice(0, 7);
  if (!digits) return '';
  const cents = Number(digits);
  return formatCentsBrl(cents);
}

function parseCurrencyInputToCents(raw: string): number {
  const digits = onlyDigits(raw);
  if (!digits) return 0;
  return Number(digits);
}

function centsToDecimalApi(cents: number): string {
  const safe = Math.max(0, Math.round(cents));
  return `${Math.floor(safe / 100)}.${String(safe % 100).padStart(2, '0')}`;
}

function formatCardNumberDisplay(raw: string): string {
  const d = onlyDigits(raw).slice(0, 19);
  return d.replace(/(\d{4})(?=\d)/g, '$1 ');
}

function isValidCpf(cpf: string): boolean {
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

function isValidCnpj(cnpj: string): boolean {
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

function formatCpfCnpj(raw: string): string {
  const d = onlyDigits(raw).slice(0, 14);
  if (d.length <= 11) {
    return d
      .replace(/(\d{3})(\d)/, '$1.$2')
      .replace(/(\d{3})(\d)/, '$1.$2')
      .replace(/(\d{3})(\d{1,2})$/, '$1-$2');
  }
  return d
    .replace(/(\d{2})(\d)/, '$1.$2')
    .replace(/(\d{3})(\d)/, '$1.$2')
    .replace(/(\d{3})(\d)/, '$1/$2')
    .replace(/(\d{4})(\d{1,2})$/, '$1-$2');
}

function formatPhoneBr(raw: string): string {
  const d = onlyDigits(raw).slice(0, 11);
  if (d.length <= 2) return d;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

function formatDateBr(iso?: string | null): string {
  if (!iso) return '-';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleDateString('pt-BR');
}

function translatePartStatus(status: string, method: string): { label: string; tone: string } {
  const s = status.toLowerCase();
  if (s === 'paid' || s === 'approved') return { label: 'Aprovado', tone: 'ok' };
  if (s === 'refused' || s === 'declined' || s === 'failed' || s === 'canceled') {
    return { label: 'Recusado', tone: 'err' };
  }
  if (s === 'expired') return { label: 'Pix expirado', tone: 'err' };
  if (s === 'not_charged') return { label: 'Não cobrado', tone: 'muted' };
  if (method === 'pix' && (s === 'waiting_payment' || s === 'pending')) {
    return { label: 'Pix gerado', tone: 'wait' };
  }
  return { label: 'Aguardando', tone: 'wait' };
}

function generateUuidV4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function getOrCreateSessionFingerprint(): string {
  const key = 'sc_cakto_session_fp';
  try {
    const existing = window.sessionStorage.getItem(key);
    if (existing) return existing;
    const created = generateUuidV4();
    window.sessionStorage.setItem(key, created);
    return created;
  } catch {
    return generateUuidV4();
  }
}

function getCookie(name: string): string {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : '';
}

function collectTrackingMetadata(): Record<string, string> {
  const params = new URLSearchParams(window.location.search);
  const tracking: Record<string, string> = {};
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'sck']) {
    const v = params.get(key);
    if (v) tracking[key] = v.slice(0, 200);
  }
  const fbc = getCookie('_fbc');
  const fbp = getCookie('_fbp');
  if (fbc) tracking.fbc = fbc;
  if (fbp) tracking.fbp = fbp;
  return tracking;
}

function buildPrefilledCaktoUrl(
  baseUrl: string,
  data: { name: string; email: string; phone: string; doc: string; method: UiPaymentMethod }
): string {
  try {
    const url = new URL(baseUrl);
    if (data.name) url.searchParams.set('name', data.name);
    if (data.email) url.searchParams.set('email', data.email);
    const phoneDigits = onlyDigits(data.phone);
    if (phoneDigits) {
      url.searchParams.set('phone', phoneDigits.startsWith('55') ? phoneDigits : `55${phoneDigits}`);
    }
    const docDigits = onlyDigits(data.doc);
    if (docDigits) url.searchParams.set('cpf', docDigits);
    const apiMethod = data.method === 'pix' ? 'pix' : 'credit_card';
    url.searchParams.set('payment_method', apiMethod);
    return url.toString();
  } catch {
    return baseUrl;
  }
}

function buildInstallmentLabel(opt: InstallmentOption): string {
  if (opt.installments === 1) {
    const val = opt.installmentCents ? formatCentsBrl(opt.installmentCents) : 'R$ 47,00';
    return `1x de ${val} (sem juros)`;
  }
  if (opt.installmentCents !== null && opt.totalCents !== null && opt.interestPercentage !== null) {
    const instStr = formatCentsBrl(opt.installmentCents);
    const totalStr = formatCentsBrl(opt.totalCents);
    if (opt.interestPercentage > 0) {
      return `${opt.installments}x de ${instStr} (total ${totalStr} • juros ${opt.interestPercentage.toFixed(2).replace('.', '%').replace(/(\d+)%(\d+)/, '$1,$2%')})`;
    }
    return `${opt.installments}x de ${instStr} (sem juros • total ${totalStr})`;
  }
  return `${opt.installments}x no cartão (valor e juros calculados no pagamento)`;
}

function renderCardFieldsHtml(prefix: string, title?: string): string {
  return `
    ${title ? `<div class="ck-sub-heading">${title}</div>` : ''}
    <div class="ck-field">
      <label for="${prefix}Num">Número do cartão</label>
      <input id="${prefix}Num" type="text" inputmode="numeric" autocomplete="cc-number" placeholder="0000 0000 0000 0000" />
    </div>
    <div class="ck-field">
      <label for="${prefix}Holder">Nome impresso no cartão</label>
      <input id="${prefix}Holder" type="text" autocomplete="cc-name" placeholder="COMO ESTÁ NO CARTÃO" />
    </div>
    <div class="ck-row-2">
      <div class="ck-field">
        <label for="${prefix}Exp">Validade (MM/AA)</label>
        <input id="${prefix}Exp" type="text" inputmode="numeric" autocomplete="cc-exp" placeholder="MM/AA" />
      </div>
      <div class="ck-field">
        <label for="${prefix}Cvv">Código de segurança (CVV)</label>
        <input id="${prefix}Cvv" type="password" inputmode="numeric" autocomplete="cc-csc" maxlength="4" placeholder="123" />
      </div>
    </div>
  `;
}

const ICON_LOCK_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
const ICON_PIX_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.2 15.8 6l-3.8 3.8L8.2 6 12 2.2zm0 19.6L8.2 18l3.8-3.8 3.8 3.8L12 21.8zM2.2 12 6 8.2 9.8 12 6 15.8 2.2 12zm19.6 0L18 15.8 14.2 12 18 8.2 21.8 12z"/></svg>`;
const ICON_CARD_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>`;

const CHECKOUT_FOOTER_BADGES_HTML = `
  <footer class="ck-footer" aria-label="Formas de pagamento e segurança">
    <div class="ck-footer-group">
      <span class="ck-footer-label">Formas e bandeiras aceitas</span>
      <div class="ck-badge-row">
        <span class="ck-pay-badge ck-pay-pix" title="Pix">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="#32BCAD" aria-hidden="true"><path d="M12 2.2 15.8 6l-3.8 3.8L8.2 6 12 2.2zm0 19.6L8.2 18l3.8-3.8 3.8 3.8L12 21.8zM2.2 12 6 8.2 9.8 12 6 15.8 2.2 12zm19.6 0L18 15.8 14.2 12 18 8.2 21.8 12z"/></svg>
          <span>pix</span>
        </span>
        <span class="ck-pay-badge ck-pay-visa" title="Visa">
          <svg width="36" height="12" viewBox="0 0 48 16" aria-hidden="true"><text x="24" y="13" text-anchor="middle" fill="#1A1F71" font-family="Arial,sans-serif" font-weight="900" font-style="italic" font-size="14" letter-spacing="0.5">VISA</text></svg>
        </span>
        <span class="ck-pay-badge ck-pay-mc" title="Mastercard">
          <svg width="28" height="18" viewBox="0 0 32 20" aria-hidden="true"><circle cx="12" cy="10" r="7.5" fill="#EB001B"/><circle cx="20" cy="10" r="7.5" fill="#F79E1B" fill-opacity="0.9"/></svg>
        </span>
        <span class="ck-pay-badge ck-pay-elo" title="Elo">
          <svg width="34" height="16" viewBox="0 0 44 18" aria-hidden="true"><circle cx="8" cy="9" r="3.4" fill="#EF4123"/><circle cx="12" cy="9" r="3.4" fill="#FFCB05" fill-opacity="0.9"/><circle cx="10" cy="12" r="2.6" fill="#00A4E0" fill-opacity="0.9"/><text x="29" y="13" text-anchor="middle" fill="#0F172A" font-family="Arial,sans-serif" font-weight="800" font-size="12">elo</text></svg>
        </span>
        <span class="ck-pay-badge ck-pay-amex" title="American Express">
          <svg width="38" height="14" viewBox="0 0 48 16" aria-hidden="true"><rect width="48" height="16" rx="3" fill="#006FCF"/><text x="24" y="11.5" text-anchor="middle" fill="#FFFFFF" font-family="Arial,sans-serif" font-weight="800" font-size="9.5" letter-spacing="0.4">AMEX</text></svg>
        </span>
        <span class="ck-pay-badge ck-pay-hiper" title="Hipercard">
          <svg width="52" height="14" viewBox="0 0 64 16" aria-hidden="true"><rect width="64" height="16" rx="3" fill="#822124"/><text x="32" y="11.5" text-anchor="middle" fill="#FFFFFF" font-family="Arial,sans-serif" font-weight="800" font-style="italic" font-size="8.8">Hipercard</text></svg>
        </span>
        <span class="ck-pay-badge ck-pay-picpay" title="PicPay">
          <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="5" fill="#21C25E"/><path d="M8 17V7h5.2a3.5 3.5 0 0 1 0 7H10.5v3H8zm2.5-5.3h2.4a1.2 1.2 0 1 0 0-2.4h-2.4v2.4z" fill="#FFFFFF"/></svg>
          <span>PicPay</span>
        </span>
        <span class="ck-pay-badge ck-pay-mp" title="Mercado Pago">
          <svg width="16" height="14" viewBox="0 0 28 20" aria-hidden="true"><ellipse cx="14" cy="10" rx="12.5" ry="8.5" fill="#009EE3"/><path d="M7.5 10.5c2-2.2 4.5-2.6 6.5-.8 2-1.8 4.5-1.4 6.5.8-1.8 1.9-4.1 2.4-6.5.9-2.4 1.5-4.7 1-6.5-.9z" fill="#FFFFFF"/></svg>
          <span>Mercado Pago</span>
        </span>
      </div>
    </div>

    <div class="ck-footer-group ck-footer-sec">
      <span class="ck-sec-seal">${ICON_LOCK_SVG} SSL 256-bit</span>
      <span class="ck-sec-seal">✓ Compra Garantida</span>
      <span class="ck-sec-seal">🛡️ Antifraude Ativo</span>
    </div>
  </footer>
`;

let modalRoot: HTMLDivElement | null = null;
let activePollTimer: number | undefined;
let activeExpTimer: number | undefined;

function clearTimers(): void {
  if (activePollTimer) {
    window.clearInterval(activePollTimer);
    activePollTimer = undefined;
  }
  if (activeExpTimer) {
    window.clearInterval(activeExpTimer);
    activeExpTimer = undefined;
  }
}

export function openProfessionalCheckout(opts: CheckoutOptions): void {
  trackInitiateCheckout();

  if (modalRoot) {
    modalRoot.hidden = false;
    document.body.style.overflow = 'hidden';
    const firstInput = modalRoot.querySelector('input') as HTMLInputElement | null;
    firstInput?.focus();
    return;
  }

  let selectedMethod: UiPaymentMethod = 'pix';
  let isSubmitting = false;
  let intentIdempotencyKey = generateUuidV4();
  let sdkInstance: CaktoSdkInstance | null = null;
  const defaultFeeCents = 99; // R$ 0,99 taxa de serviço
  const defaultPriceCents = Math.round(opts.priceBrl * 100);
  const defaultTotalCents = defaultPriceCents + defaultFeeCents;
  let serverCfg: ServerCheckoutConfig = {
    transparentReady: false,
    transparentEnabled: false,
    configured: false,
    missingServerVars: [],
    priceBrl: opts.priceBrl,
    priceCents: defaultPriceCents,
    maxInstallments: 11,
    minPartCents: 500,
    buyerServiceFeeCents: defaultFeeCents,
    buyerServiceFeeLabel: 'Taxa de serviço',
    ratesAvailable: false,
    installmentOptions: Array.from({ length: 11 }, (_, idx) => ({
      installments: idx + 1,
      interestPercentage: idx === 0 ? 0 : null,
      installmentCents: idx === 0 ? defaultTotalCents : null,
      totalCents: idx === 0 ? defaultTotalCents : null,
      hasInterest: idx > 0,
    })),
    smartInstallment: {
      eligible: false,
      allowedInstallments: [],
      unavailableReason: null,
      options: [],
    },
    acceptedMethods: {
      pix: true,
      credit_card: true,
      two_cards: true,
      card_and_pix: true,
      smart_installment: false,
    },
  };

  const overlay = document.createElement('div');
  overlay.className = 'ck-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'ckHeading');

  const closeModal = () => {
    clearTimers();
    overlay.hidden = true;
    document.body.style.overflow = '';
  };

  overlay.innerHTML = `
    <div class="ck-shell">
      <header class="ck-header">
        <div class="ck-header-brand">
          <img src="/favicon-192.png" alt="Shopee Curso" width="40" height="40" class="ck-brand-icon" />
          <div>
            <h3 id="ckHeading">Shopee Curso</h3>
            <p>Checkout Seguro • Compra 100% Protegida</p>
          </div>
        </div>
        <div class="ck-header-right">
          <span class="ck-sec-badge">${ICON_LOCK_SVG} Ambiente criptografado</span>
          <button type="button" class="ck-close" aria-label="Fechar checkout">×</button>
        </div>
      </header>

      <div class="ck-body">
        <div class="ck-main-col">
          <div class="ck-standby-banner" id="ckStandbyBanner" hidden>
            <strong>Checkout seguro:</strong> preencha seus dados abaixo para concluir sua inscrição no ambiente criptografado de pagamento.
          </div>

          <form class="ck-form" id="ckForm" novalidate>
            <section class="ck-card">
              <div class="ck-card-title">1. Informações Pessoais</div>
              <p class="ck-card-sub">Para onde devemos enviar o acesso do seu curso?</p>

              <div class="ck-field">
                <label for="ckEmail">E-mail (onde você receberá o acesso)</label>
                <input id="ckEmail" name="email" type="email" autocomplete="email" required placeholder="seuemail@exemplo.com" />
              </div>

              <div class="ck-field">
                <label for="ckName">Nome completo</label>
                <input id="ckName" name="name" type="text" autocomplete="name" required placeholder="Nome e sobrenome" />
              </div>

              <div class="ck-row-2">
                <div class="ck-field">
                  <label for="ckPhone">Telefone / WhatsApp com DDD</label>
                  <input id="ckPhone" name="phone" type="tel" autocomplete="tel" required placeholder="(11) 99999-9999" />
                </div>
                <div class="ck-field">
                  <label for="ckDoc">CPF ou CNPJ</label>
                  <input id="ckDoc" name="doc" type="text" inputmode="numeric" required placeholder="000.000.000-00" />
                </div>
              </div>
            </section>

            <section class="ck-card">
              <div class="ck-card-title">2. Forma de Pagamento</div>
              <p class="ck-card-sub">Escolha seu método de pagamento abaixo. Valores e taxas exibidos com transparência.</p>

              <div class="ck-method-list" role="radiogroup" aria-label="Forma de pagamento">
                <!-- 1. PIX -->
                <div class="ck-method-item active" data-method-wrap="pix">
                  <button type="button" class="ck-method-trigger" data-method="pix" aria-pressed="true">
                    <span class="ck-radio-dot"></span>
                    <span class="ck-method-icon ck-icon-pix">${ICON_PIX_SVG}</span>
                    <span class="ck-method-meta">
                      <strong>Pix à vista</strong>
                      <small>Aprovação imediata • QR Code e copia e cola</small>
                    </span>
                    <span class="ck-method-tag ck-tag-green">Imediato</span>
                  </button>
                  <div class="ck-method-panel" data-panel="pix">
                    <p class="ck-panel-info" id="ckPixInfo">
                      Geramos seu QR Code e código Pix copia e cola aqui mesmo na tela. Assim que pagar no app do seu banco, a confirmação é automática.
                    </p>
                  </div>
                </div>

                <!-- 2. CARTÃO PARCELADO -->
                <div class="ck-method-item" data-method-wrap="credit_card">
                  <button type="button" class="ck-method-trigger" data-method="credit_card" aria-pressed="false">
                    <span class="ck-radio-dot"></span>
                    <span class="ck-method-icon">${ICON_CARD_SVG}</span>
                    <span class="ck-method-meta">
                      <strong>Cartão de crédito</strong>
                      <small id="ckCardSubtitle">Parcele em até 11x no cartão</small>
                    </span>
                  </button>
                  <div class="ck-method-panel" data-panel="credit_card" hidden>
                    <div id="ckSingleCardFields">
                      ${renderCardFieldsHtml('ckCard1')}
                    </div>
                    <div class="ck-field">
                      <label for="ckCard1Installments">Parcelamento</label>
                      <select id="ckCard1Installments"></select>
                    </div>
                    <p class="ck-sdk-note" id="ckCardSdkNote">
                      ${ICON_LOCK_SVG} Dados criptografados e tokenizados com segurança diretamente no navegador.
                    </p>
                  </div>
                </div>

                <!-- 3. DOIS CARTÕES -->
                <div class="ck-method-item" data-method-wrap="two_cards">
                  <button type="button" class="ck-method-trigger" data-method="two_cards" aria-pressed="false">
                    <span class="ck-radio-dot"></span>
                    <span class="ck-method-icon">${ICON_CARD_SVG}</span>
                    <span class="ck-method-meta">
                      <strong>Dois cartões</strong>
                      <small>Divida R$ ${opts.priceBrl},00 entre dois cartões (mín. R$ 5,00 cada)</small>
                    </span>
                  </button>
                  <div class="ck-method-panel" data-panel="two_cards" hidden>
                    <div class="ck-split-summary" id="ckTwoCardsSumBox">
                      Soma das partes: <strong>R$ ${opts.priceBrl},00</strong> de R$ ${opts.priceBrl},00
                    </div>
                    <div class="ck-split-part">
                      <div class="ck-row-2">
                        <div class="ck-field">
                          <label for="ckTcAmount1">Valor no Cartão 1</label>
                          <input id="ckTcAmount1" type="text" inputmode="numeric" value="R$ 23,50" />
                        </div>
                        <div class="ck-field">
                          <label for="ckTcInst1">Parcelas Cartão 1</label>
                          <select id="ckTcInst1"></select>
                        </div>
                      </div>
                      <div class="ck-tc-card-fields">
                        ${renderCardFieldsHtml('ckTc1', 'Dados do Cartão 1')}
                      </div>
                    </div>

                    <div class="ck-split-part">
                      <div class="ck-row-2">
                        <div class="ck-field">
                          <label for="ckTcAmount2">Valor no Cartão 2</label>
                          <input id="ckTcAmount2" type="text" inputmode="numeric" value="R$ 23,50" />
                        </div>
                        <div class="ck-field">
                          <label for="ckTcInst2">Parcelas Cartão 2</label>
                          <select id="ckTcInst2"></select>
                        </div>
                      </div>
                      <div class="ck-tc-card-fields">
                        ${renderCardFieldsHtml('ckTc2', 'Dados do Cartão 2')}
                      </div>
                    </div>
                    <p class="ck-panel-info">
                      Cada cartão é processado e tokenizado com segurança de forma independente. O acesso é liberado somente após a aprovação das duas partes.
                    </p>
                  </div>
                </div>

                <!-- 4. CARTÃO + PIX -->
                <div class="ck-method-item" data-method-wrap="card_and_pix">
                  <button type="button" class="ck-method-trigger" data-method="card_and_pix" aria-pressed="false">
                    <span class="ck-radio-dot"></span>
                    <span class="ck-method-icon ck-icon-pix">${ICON_PIX_SVG}</span>
                    <span class="ck-method-meta">
                      <strong>Cartão + Pix</strong>
                      <small>Pague uma parte no cartão e o restante no Pix (validade de 1 dia)</small>
                    </span>
                  </button>
                  <div class="ck-method-panel" data-panel="card_and_pix" hidden>
                    <div class="ck-split-summary" id="ckCpSumBox">
                      Cartão + Pix: <strong>R$ ${opts.priceBrl},00</strong> de R$ ${opts.priceBrl},00
                    </div>
                    <div class="ck-row-2">
                      <div class="ck-field">
                        <label for="ckCpCardAmount">Valor no Cartão (mín. R$ 5,00)</label>
                        <input id="ckCpCardAmount" type="text" inputmode="numeric" value="R$ 27,00" />
                      </div>
                      <div class="ck-field">
                        <label for="ckCpPixAmount">Restante no Pix (mín. R$ 5,00)</label>
                        <input id="ckCpPixAmount" type="text" inputmode="numeric" value="R$ 20,00" />
                      </div>
                    </div>
                    <div class="ck-field">
                      <label for="ckCpInst">Parcelas da parte no Cartão</label>
                      <select id="ckCpInst"></select>
                    </div>
                    <div class="ck-cp-card-fields">
                      ${renderCardFieldsHtml('ckCpCard', 'Cartão cobrado primeiro')}
                    </div>
                    <p class="ck-panel-info">
                      O cartão é processado primeiro. Com o cartão aprovado, geramos o QR Code Pix do restante (validade de 1 dia). O acesso é liberado somente após as duas aprovações.
                    </p>
                  </div>
                </div>

                <!-- 5. PARCELAMENTO INTELIGENTE (SOMENTE SE ELEGÍVEL NA OFERTA CAKTO) -->
                <div class="ck-method-item" data-method-wrap="smart_installment" id="ckSmartMethodWrap" hidden>
                  <button type="button" class="ck-method-trigger" data-method="smart_installment" aria-pressed="false">
                    <span class="ck-radio-dot"></span>
                    <span class="ck-method-icon">${ICON_CARD_SVG}</span>
                    <span class="ck-method-meta">
                      <strong>Parcelamento Inteligente</strong>
                      <small>Pague só a 1ª parcela hoje e as demais mês a mês no mesmo cartão</small>
                    </span>
                    <span class="ck-method-tag ck-tag-blue">Sem limite total</span>
                  </button>
                  <div class="ck-method-panel" data-panel="smart_installment" hidden>
                    <div class="ck-field">
                      <label for="ckSmartInst">Parcelas disponíveis na oferta</label>
                      <select id="ckSmartInst"></select>
                    </div>
                    <div class="ck-smart-card-fields">
                      ${renderCardFieldsHtml('ckSmartCard')}
                    </div>
                    <p class="ck-panel-info" id="ckSmartInfo">
                      Apenas a 1ª parcela é cobrada hoje; as próximas parcelas são cobradas mês a mês no mesmo cartão, sem comprometer o limite total de uma vez.
                    </p>
                  </div>
                </div>
              </div>
            </section>

            <!-- ERRO + RECUPERAÇÃO DE RECUSA -->
            <div class="ck-error-box" id="ckErrorBox" hidden>
              <p class="ck-error-msg" id="ckErrorMsg"></p>
              <div class="ck-recovery-box" id="ckRecoveryBox" hidden>
                <span class="ck-recovery-title">Outras opções disponíveis (sujeitas à aprovação da operadora):</span>
                <div class="ck-recovery-actions" id="ckRecoveryActions"></div>
              </div>
            </div>

            <!-- STATUS DAS PARTES EM CASO DE RESPOSTA PARCIAL -->
            <div class="ck-parts-card" id="ckInlinePartsCard" hidden></div>

            <button type="submit" class="ck-submit-btn" id="ckSubmitBtn">
              ${ICON_LOCK_SVG} <span id="ckSubmitLabel">Finalizar compra • ${formatCentsBrl(defaultTotalCents)}</span>
            </button>

            <p class="ck-processor-line">
              ${ICON_LOCK_SVG} Pagamento processado com segurança em ambiente criptografado. Acesso enviado no e-mail da compra.
            </p>
          </form>

          <!-- TELA PIX / CARTÃO + PIX AGUARDANDO PAGAMENTO -->
          <section class="ck-card ck-live-view" id="ckPixView" hidden>
            <div class="ck-status-pill ck-pill-wait" id="ckPixStatusPill">
              <span class="ck-spinner"></span> <span id="ckPixStatusText">Aguardando pagamento do Pix...</span>
            </div>

            <div class="ck-parts-list" id="ckPixPartsList" hidden></div>

            <div class="ck-qr-frame">
              <img id="ckQrImg" alt="QR Code Pix Shopee Curso" width="220" height="220" />
            </div>

            <p class="ck-pix-exp" id="ckPixExp">Expira em 15:00</p>

            <div class="ck-copy-box">
              <label for="ckCopyText">Código Pix Copia e Cola</label>
              <textarea id="ckCopyText" readonly rows="3"></textarea>
              <button type="button" class="ck-copy-btn" id="ckCopyBtn">Copiar código Pix</button>
            </div>

            <p class="ck-pix-hint" id="ckPixHint">
              Assim que você concluir o pagamento no app do seu banco, esta tela atualiza automaticamente sem precisar recarregar.
            </p>
          </section>

          <!-- TELA COMPRA CONCLUÍDA (APROVAÇÃO COMPLETA) -->
          <section class="ck-card ck-live-view" id="ckApprovedView" hidden>
            <div class="ck-approved-icon">✓</div>
            <h4>Pagamento concluído com sucesso!</h4>
            <p id="ckApprovedText"></p>
            <div class="ck-parts-list" id="ckApprovedPartsList" hidden></div>
            <div class="ck-schedule-box" id="ckSmartScheduleBox" hidden></div>
            <a href="/obrigado.html" class="ck-submit-btn" style="text-decoration:none;">
              Ver instruções de acesso
            </a>
          </section>
        </div>

        <!-- RESUMO DO PEDIDO (SIDEBAR NO DESKTOP / TOPO NO MOBILE) -->
        <aside class="ck-summary-col">
          <div class="ck-card ck-summary-card">
            <div class="ck-card-title">Resumo do Pedido</div>
            <div class="ck-summary-product">
              <img src="/favicon-192.png" alt="Shopee Curso" width="48" height="48" class="ck-summary-thumb" />
              <div>
                <strong>Shopee Curso</strong>
                <small>Acesso completo às 20 videoaulas • Liberação imediata</small>
              </div>
            </div>

            <div class="ck-summary-lines">
              <div class="ck-summary-row">
                <span>Subtotal</span>
                <strong id="ckSumSubtotal">R$ ${opts.priceBrl},00</strong>
              </div>
              <div class="ck-summary-row" id="ckSumFeeRow">
                <span id="ckSumFeeLabel">Taxa de serviço</span>
                <strong id="ckSumFeeVal">${formatCentsBrl(defaultFeeCents)}</strong>
              </div>
              <div class="ck-summary-row ck-summary-total">
                <span>Total</span>
                <strong id="ckSumTotal">${formatCentsBrl(defaultTotalCents)}</strong>
              </div>
              <p class="ck-summary-note" id="ckSumMethodDetail">Pix à vista • ${formatCentsBrl(defaultTotalCents)}</p>
            </div>

            <div class="ck-trust-list">
              <div class="ck-trust-item">
                <span class="ck-trust-dot">✓</span>
                <span><strong>Garantia de 7 dias (CDC):</strong> reembolso integral dentro do prazo legal.</span>
              </div>
              <div class="ck-trust-item">
                <span class="ck-trust-dot">✓</span>
                <span><strong>Entrega no e-mail:</strong> acesso enviado automaticamente após aprovação completa.</span>
              </div>
              <div class="ck-trust-item">
                <span class="ck-trust-dot">✓</span>
                <span><strong>Suporte ao aluno:</strong> atendimento pela área de membros após a compra.</span>
              </div>
            </div>

            <p class="ck-legal-note">
              Página independente de educação para afiliados. Não somos a Shopee e este curso não é oficial nem endossado pela Shopee. Resultados podem variar e não são garantidos.
            </p>
          </div>
        </aside>
      </div>
      ${CHECKOUT_FOOTER_BADGES_HTML}
    </div>
  `;

  document.body.appendChild(overlay);
  document.body.style.overflow = 'hidden';
  modalRoot = overlay;

  // Referências DOM
  const closeBtn = overlay.querySelector('.ck-close') as HTMLButtonElement;
  const standbyBanner = overlay.querySelector('#ckStandbyBanner') as HTMLDivElement;
  const form = overlay.querySelector('#ckForm') as HTMLFormElement;
  const pixView = overlay.querySelector('#ckPixView') as HTMLElement;
  const approvedView = overlay.querySelector('#ckApprovedView') as HTMLElement;

  const emailInput = overlay.querySelector('#ckEmail') as HTMLInputElement;
  const nameInput = overlay.querySelector('#ckName') as HTMLInputElement;
  const phoneInput = overlay.querySelector('#ckPhone') as HTMLInputElement;
  const docInput = overlay.querySelector('#ckDoc') as HTMLInputElement;

  const methodWraps = Array.from(overlay.querySelectorAll('[data-method-wrap]')) as HTMLDivElement[];
  const methodTriggers = Array.from(overlay.querySelectorAll('.ck-method-trigger')) as HTMLButtonElement[];
  const smartWrap = overlay.querySelector('#ckSmartMethodWrap') as HTMLDivElement;

  const cardSubtitle = overlay.querySelector('#ckCardSubtitle') as HTMLElement;
  const card1InstSelect = overlay.querySelector('#ckCard1Installments') as HTMLSelectElement;
  const tcAmount1 = overlay.querySelector('#ckTcAmount1') as HTMLInputElement;
  const tcAmount2 = overlay.querySelector('#ckTcAmount2') as HTMLInputElement;
  const tcInst1 = overlay.querySelector('#ckTcInst1') as HTMLSelectElement;
  const tcInst2 = overlay.querySelector('#ckTcInst2') as HTMLSelectElement;
  const twoCardsSumBox = overlay.querySelector('#ckTwoCardsSumBox') as HTMLDivElement;

  const cpCardAmount = overlay.querySelector('#ckCpCardAmount') as HTMLInputElement;
  const cpPixAmount = overlay.querySelector('#ckCpPixAmount') as HTMLInputElement;
  const cpInst = overlay.querySelector('#ckCpInst') as HTMLSelectElement;
  const cpSumBox = overlay.querySelector('#ckCpSumBox') as HTMLDivElement;

  const smartInstSelect = overlay.querySelector('#ckSmartInst') as HTMLSelectElement;

  const errorBox = overlay.querySelector('#ckErrorBox') as HTMLDivElement;
  const errorMsg = overlay.querySelector('#ckErrorMsg') as HTMLParagraphElement;
  const recoveryBox = overlay.querySelector('#ckRecoveryBox') as HTMLDivElement;
  const recoveryActions = overlay.querySelector('#ckRecoveryActions') as HTMLDivElement;
  const inlinePartsCard = overlay.querySelector('#ckInlinePartsCard') as HTMLDivElement;

  const submitBtn = overlay.querySelector('#ckSubmitBtn') as HTMLButtonElement;
  const submitLabel = overlay.querySelector('#ckSubmitLabel') as HTMLSpanElement;

  const sumSubtotal = overlay.querySelector('#ckSumSubtotal') as HTMLElement;
  const sumFeeRow = overlay.querySelector('#ckSumFeeRow') as HTMLDivElement;
  const sumFeeLabel = overlay.querySelector('#ckSumFeeLabel') as HTMLElement;
  const sumFeeVal = overlay.querySelector('#ckSumFeeVal') as HTMLElement;
  const sumTotal = overlay.querySelector('#ckSumTotal') as HTMLElement;
  const sumMethodDetail = overlay.querySelector('#ckSumMethodDetail') as HTMLParagraphElement;

  const pixStatusPill = overlay.querySelector('#ckPixStatusPill') as HTMLDivElement;
  const pixStatusText = overlay.querySelector('#ckPixStatusText') as HTMLSpanElement;
  const pixPartsList = overlay.querySelector('#ckPixPartsList') as HTMLDivElement;
  const qrImg = overlay.querySelector('#ckQrImg') as HTMLImageElement;
  const pixExp = overlay.querySelector('#ckPixExp') as HTMLParagraphElement;
  const copyText = overlay.querySelector('#ckCopyText') as HTMLTextAreaElement;
  const copyBtn = overlay.querySelector('#ckCopyBtn') as HTMLButtonElement;
  const pixHint = overlay.querySelector('#ckPixHint') as HTMLParagraphElement;

  const approvedText = overlay.querySelector('#ckApprovedText') as HTMLParagraphElement;
  const approvedPartsList = overlay.querySelector('#ckApprovedPartsList') as HTMLDivElement;
  const smartScheduleBox = overlay.querySelector('#ckSmartScheduleBox') as HTMLDivElement;

  const getCardInputs = (prefix: string) => ({
    num: overlay.querySelector(`#${prefix}Num`) as HTMLInputElement,
    holder: overlay.querySelector(`#${prefix}Holder`) as HTMLInputElement,
    exp: overlay.querySelector(`#${prefix}Exp`) as HTMLInputElement,
    cvv: overlay.querySelector(`#${prefix}Cvv`) as HTMLInputElement,
  });

  const allCardPrefixes = ['ckCard1', 'ckTc1', 'ckTc2', 'ckCpCard', 'ckSmartCard'];
  allCardPrefixes.forEach((prefix) => {
    const f = getCardInputs(prefix);
    f.num.addEventListener('input', () => {
      f.num.value = formatCardNumberDisplay(f.num.value);
    });
    f.exp.addEventListener('input', () => {
      const d = onlyDigits(f.exp.value).slice(0, 4);
      f.exp.value = d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
    });
  });

  const renderPartsListInto = (container: HTMLDivElement, parts: PartStatusItem[]) => {
    if (!parts.length) {
      container.hidden = true;
      return;
    }
    container.hidden = false;
    container.innerHTML = parts
      .map((p) => {
        const st = translatePartStatus(p.status, p.paymentMethod);
        const name = p.paymentMethod === 'pix' ? `Parte ${p.sequence} (Pix)` : `Parte ${p.sequence} (Cartão${p.installments && p.installments > 1 ? ` ${p.installments}x` : ''})`;
        const val = formatCentsBrl(p.chargedAmountCents ?? p.requestedAmountCents);
        return `
          <div class="ck-part-row">
            <div>
              <strong>${name}</strong>
              <small>${val}</small>
            </div>
            <span class="ck-part-badge ck-badge-${st.tone}">${st.label}</span>
          </div>
        `;
      })
      .join('');
  };

  const clearError = () => {
    errorBox.hidden = true;
    recoveryBox.hidden = true;
    inlinePartsCard.hidden = true;
  };

  const showError = (msg: string, suggestRecovery = false, parts?: PartStatusItem[]) => {
    errorMsg.textContent = msg;
    errorBox.hidden = false;
    if (parts && parts.length) {
      renderPartsListInto(inlinePartsCard, parts);
    } else {
      inlinePartsCard.hidden = true;
    }

    if (suggestRecovery) {
      const btns: Array<{ label: string; action: () => void }> = [
        {
          label: 'Tentar outro cartão',
          action: () => {
            selectMethod('credit_card');
            getCardInputs('ckCard1').num.focus();
          },
        },
        {
          label: 'Dividir em Dois Cartões',
          action: () => selectMethod('two_cards'),
        },
        {
          label: 'Pagar com Cartão + Pix',
          action: () => selectMethod('card_and_pix'),
        },
      ];
      if (serverCfg.smartInstallment.eligible) {
        btns.push({
          label: 'Parcelamento Inteligente',
          action: () => selectMethod('smart_installment'),
        });
      }
      btns.push({
        label: 'Pagar à vista no Pix',
        action: () => selectMethod('pix'),
      });

      recoveryActions.innerHTML = '';
      btns.forEach((b) => {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'ck-recovery-btn';
        el.textContent = b.label;
        el.addEventListener('click', () => {
          clearError();
          b.action();
        });
        recoveryActions.appendChild(el);
      });
      recoveryBox.hidden = false;
    } else {
      recoveryBox.hidden = true;
    }
  };

  const populateInstallmentSelects = () => {
    const optsHtml = serverCfg.installmentOptions
      .map((o) => `<option value="${o.installments}">${buildInstallmentLabel(o)}</option>`)
      .join('');
    card1InstSelect.innerHTML = optsHtml;

    // Para partes divididas (Dois Cartões / Cartão + Pix), usa o limite real de parcelas (até 11x) sem inventar valor da fatia
    const partOptsHtml = Array.from({ length: serverCfg.maxInstallments }, (_, i) => {
      const n = i + 1;
      return `<option value="${n}">${n === 1 ? '1x à vista' : `${n}x (juros conforme operadora)`}</option>`;
    }).join('');
    tcInst1.innerHTML = partOptsHtml;
    tcInst2.innerHTML = partOptsHtml;
    cpInst.innerHTML = partOptsHtml;

    cardSubtitle.textContent = `Parcele em até ${serverCfg.maxInstallments}x no cartão`;

    if (serverCfg.smartInstallment.eligible && serverCfg.smartInstallment.options.length > 0) {
      smartWrap.hidden = false;
      smartInstSelect.innerHTML = serverCfg.smartInstallment.options
        .map((so) => {
          const feeNote =
            so.buyerFeePerInstallmentCents > 0
              ? ` (inclui taxa ${formatCentsBrl(so.buyerFeePerInstallmentCents)}/mês)`
              : ' (sem juros)';
          return `<option value="${so.installments}">${so.installments}x de ${formatCentsBrl(so.installmentCents)} — 1ª hoje${feeNote}</option>`;
        })
        .join('');
    } else {
      smartWrap.hidden = true;
      if (selectedMethod === 'smart_installment') {
        selectedMethod = 'pix';
      }
    }
  };

  const updateSplitSummaryUi = () => {
    const target = serverCfg.priceCents;
    const min = serverCfg.minPartCents;

    // Dois cartões
    const t1 = parseCurrencyInputToCents(tcAmount1.value);
    const t2 = parseCurrencyInputToCents(tcAmount2.value);
    const tSum = t1 + t2;
    const tValid = t1 >= min && t2 >= min && tSum === target;
    twoCardsSumBox.classList.toggle('is-invalid', !tValid);
    twoCardsSumBox.innerHTML = tValid
      ? `Soma exata confirmada: <strong>${formatCentsBrl(tSum)}</strong> (${formatCentsBrl(t1)} + ${formatCentsBrl(t2)})`
      : `Soma atual: <strong>${formatCentsBrl(tSum)}</strong> — precisa fechar exatamente em ${formatCentsBrl(target)} (mín. ${formatCentsBrl(min)} por cartão)`;

    // Cartão + Pix
    const c1 = parseCurrencyInputToCents(cpCardAmount.value);
    const p2 = parseCurrencyInputToCents(cpPixAmount.value);
    const cpSum = c1 + p2;
    const cpValid = c1 >= min && p2 >= min && cpSum === target;
    cpSumBox.classList.toggle('is-invalid', !cpValid);
    cpSumBox.innerHTML = cpValid
      ? `Soma exata confirmada: <strong>${formatCentsBrl(c1)} no Cartão</strong> + <strong>${formatCentsBrl(p2)} no Pix</strong>`
      : `Soma atual: <strong>${formatCentsBrl(cpSum)}</strong> — precisa fechar exatamente em ${formatCentsBrl(target)} (mín. ${formatCentsBrl(min)} em cada parte)`;
  };

  const updateOrderSummaryAndButton = () => {
    const baseCents = serverCfg.priceCents;
    const feeCents = serverCfg.buyerServiceFeeCents;
    sumSubtotal.textContent = formatCentsBrl(baseCents);

    if (feeCents > 0) {
      sumFeeRow.hidden = false;
      sumFeeLabel.textContent = serverCfg.buyerServiceFeeLabel || 'Taxa de serviço';
      sumFeeVal.textContent = formatCentsBrl(feeCents);
    } else {
      sumFeeRow.hidden = true;
    }

    let displayTotalCents = baseCents + feeCents;
    let detail = `Pix à vista • ${formatCentsBrl(displayTotalCents)}`;

    if (selectedMethod === 'credit_card') {
      const n = Number(card1InstSelect.value) || 1;
      const opt = serverCfg.installmentOptions.find((o) => o.installments === n);
      if (opt && opt.totalCents !== null && opt.installmentCents !== null) {
        displayTotalCents = opt.totalCents;
        detail = `${n}x de ${formatCentsBrl(opt.installmentCents)} no cartão`;
      } else {
        detail = n === 1 ? `1x de ${formatCentsBrl(displayTotalCents)} no cartão` : `${n}x no cartão (total confirmado no pagamento)`;
      }
    } else if (selectedMethod === 'two_cards') {
      const t1 = parseCurrencyInputToCents(tcAmount1.value);
      const t2 = parseCurrencyInputToCents(tcAmount2.value);
      detail = `Dois cartões • ${formatCentsBrl(t1)} + ${formatCentsBrl(t2)}${feeCents > 0 ? ` (+ taxa ${formatCentsBrl(feeCents)} na 1ª parte)` : ''}`;
    } else if (selectedMethod === 'card_and_pix') {
      const c1 = parseCurrencyInputToCents(cpCardAmount.value);
      const p2 = parseCurrencyInputToCents(cpPixAmount.value);
      detail = `Cartão (${formatCentsBrl(c1)}) + Pix (${formatCentsBrl(p2)})${feeCents > 0 ? ` • taxa ${formatCentsBrl(feeCents)} na 1ª parte` : ''}`;
    } else if (selectedMethod === 'smart_installment') {
      const n = Number(smartInstSelect.value) || serverCfg.smartInstallment.allowedInstallments[0] || 2;
      const so = serverCfg.smartInstallment.options.find((o) => o.installments === n);
      if (so) {
        displayTotalCents = so.installmentCents;
        detail = `Parcelamento Inteligente • 1ª parcela hoje (${formatCentsBrl(so.installmentCents)}) de ${n}x`;
      }
    }

    sumTotal.textContent = formatCentsBrl(displayTotalCents);
    sumMethodDetail.textContent = detail;

    if (!isSubmitting) {
      if (selectedMethod === 'smart_installment') {
        submitLabel.textContent = `Pagar 1ª parcela • ${formatCentsBrl(displayTotalCents)}`;
      } else {
        submitLabel.textContent = `Finalizar compra • ${formatCentsBrl(displayTotalCents)}`;
      }
    }
  };

  const syncMethodPanels = () => {
    const canUseDirectCard = Boolean(serverCfg.transparentReady && sdkInstance);

    methodWraps.forEach((wrap) => {
      const method = wrap.dataset.methodWrap as UiPaymentMethod;
      const isActive = method === selectedMethod;
      wrap.classList.toggle('active', isActive);
      const trigger = wrap.querySelector('.ck-method-trigger') as HTMLButtonElement | null;
      const panel = wrap.querySelector('.ck-method-panel') as HTMLDivElement | null;
      trigger?.setAttribute('aria-pressed', String(isActive));
      if (panel) panel.hidden = !isActive;
    });

    // Oculta inputs de cartão se SDK não estiver carregado (contingência segura Cakto)
    const cardContainers = overlay.querySelectorAll(
      '#ckSingleCardFields, .ck-tc-card-fields, .ck-cp-card-fields, .ck-smart-card-fields'
    );
    cardContainers.forEach((el) => {
      (el as HTMLElement).hidden = !canUseDirectCard;
    });

    const cardSdkNote = overlay.querySelector('#ckCardSdkNote') as HTMLParagraphElement | null;
    if (cardSdkNote) {
      cardSdkNote.innerHTML = canUseDirectCard
        ? `${ICON_LOCK_SVG} Dados criptografados e tokenizados com segurança diretamente no navegador.`
        : `${ICON_LOCK_SVG} Os dados do cartão serão preenchidos no ambiente criptografado de pagamento.`;
    }

    updateSplitSummaryUi();
    updateOrderSummaryAndButton();
  };

  const selectMethod = (method: UiPaymentMethod) => {
    if (method === 'smart_installment' && !serverCfg.smartInstallment.eligible) return;
    selectedMethod = method;
    clearError();
    syncMethodPanels();
  };

  // Auto-balanceamento inteligente de valores nas divisões
  const bindSplitPair = (firstInput: HTMLInputElement, secondInput: HTMLInputElement) => {
    firstInput.addEventListener('input', () => {
      firstInput.value = formatCurrencyInputFromDigits(firstInput.value);
      const v1 = parseCurrencyInputToCents(firstInput.value);
      const rem = Math.max(0, serverCfg.priceCents - v1);
      secondInput.value = formatCentsBrl(rem);
      updateSplitSummaryUi();
      updateOrderSummaryAndButton();
    });
    secondInput.addEventListener('input', () => {
      secondInput.value = formatCurrencyInputFromDigits(secondInput.value);
      updateSplitSummaryUi();
      updateOrderSummaryAndButton();
    });
  };

  bindSplitPair(tcAmount1, tcAmount2);
  bindSplitPair(cpCardAmount, cpPixAmount);
  card1InstSelect.addEventListener('change', updateOrderSummaryAndButton);
  smartInstSelect.addEventListener('change', updateOrderSummaryAndButton);

  phoneInput.addEventListener('input', () => {
    phoneInput.value = formatPhoneBr(phoneInput.value);
  });
  docInput.addEventListener('input', () => {
    docInput.value = formatCpfCnpj(docInput.value);
  });

  methodTriggers.forEach((btn) => {
    btn.addEventListener('click', () => {
      const method = btn.dataset.method as UiPaymentMethod;
      selectMethod(method);
    });
  });

  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(copyText.value);
      copyBtn.textContent = '✓ Código Pix copiado!';
      window.setTimeout(() => {
        copyBtn.textContent = 'Copiar código Pix';
      }, 2500);
    } catch {
      copyText.select();
      document.execCommand('copy');
      copyBtn.textContent = '✓ Copiado!';
    }
  });

  const showApprovedScreen = (
    orderId: string,
    buyerEmail: string,
    parts?: PartStatusItem[],
    smartData?: SmartInstallmentResponse | null
  ) => {
    clearTimers();
    // Pixel Purchase SOMENTE após venda completa aprovada (deduplicado por orderId único)
    trackApprovedPurchase(orderId);
    form.hidden = true;
    pixView.hidden = true;
    standbyBanner.hidden = true;
    approvedView.hidden = false;

    if (smartData && Array.isArray(smartData.schedule) && smartData.schedule.length > 0) {
      approvedText.textContent = `A 1ª parcela do Parcelamento Inteligente foi aprovada (pedido ${orderId}). Seu acesso ao Shopee Curso será enviado para ${buyerEmail}.`;
      smartScheduleBox.hidden = false;
      const rowsHtml = smartData.schedule
        .map((row, idx) => {
          const num = row.installment ?? idx + 1;
          const dateStr = formatDateBr(row.due_at || row.date);
          const valNum = Number(row.amount);
          const valStr = Number.isFinite(valNum) ? formatCentsBrl(Math.round(valNum * 100)) : String(row.amount || '');
          const stLabel = row.status === 'paid' ? 'Paga agora' : 'Agendada';
          return `<div class="ck-schedule-row"><span>${num}ª parcela (${dateStr})</span><strong>${valStr} • ${stLabel}</strong></div>`;
        })
        .join('');
      smartScheduleBox.innerHTML = `
        <div class="ck-sub-heading">Cronograma do Parcelamento Inteligente</div>
        ${rowsHtml}
      `;
    } else {
      approvedText.textContent = `Seu pagamento completo foi aprovado (pedido ${orderId}). As instruções de acesso ao Shopee Curso serão enviadas para ${buyerEmail}.`;
      smartScheduleBox.hidden = true;
    }

    if (parts && parts.length) {
      renderPartsListInto(
        approvedPartsList,
        parts.map((p) => ({ ...p, status: 'paid' }))
      );
    } else {
      approvedPartsList.hidden = true;
    }
  };

  const startPixLiveView = async (params: {
    orderId: string;
    qrCodeText: string;
    expirationDate: string;
    buyerEmail: string;
    isMultipaymentPix: boolean;
    parts?: PartStatusItem[];
  }) => {
    form.hidden = true;
    standbyBanner.hidden = true;
    pixView.hidden = false;
    copyText.value = params.qrCodeText;

    pixStatusPill.className = 'ck-status-pill ck-pill-wait';
    pixStatusText.textContent = params.isMultipaymentPix
      ? 'Cartão aprovado • Aguardando pagamento da parte Pix...'
      : 'Pix gerado • Aguardando pagamento...';

    if (params.parts && params.parts.length) {
      renderPartsListInto(pixPartsList, params.parts);
    } else {
      pixPartsList.hidden = true;
    }

    pixHint.textContent = params.isMultipaymentPix
      ? 'A parte do cartão já foi aprovada. Assim que você pagar este Pix (validade de 1 dia), o acesso será liberado automaticamente.'
      : 'Assim que você pagar no app do seu banco, esta tela confirma automaticamente sem precisar recarregar.';

    try {
      qrImg.src = await QRCode.toDataURL(params.qrCodeText, { width: 220, margin: 1 });
    } catch {
      qrImg.alt = 'Use o código Pix Copia e Cola abaixo';
    }

    const fallbackMs = params.isMultipaymentPix ? 86_400_000 : 900_000;
    const parsedExp = params.expirationDate ? Date.parse(params.expirationDate) : NaN;
    const expMs = Number.isFinite(parsedExp) ? parsedExp : Date.now() + fallbackMs;

    const renderExp = () => {
      const remSec = Math.max(0, Math.floor((expMs - Date.now()) / 1000));
      if (remSec <= 0) {
        pixExp.textContent = 'Pix expirado — conferindo confirmação bancária...';
        return;
      }
      const hours = Math.floor(remSec / 3600);
      const mins = Math.floor((remSec % 3600) / 60);
      const secs = remSec % 60;
      pixExp.textContent =
        hours > 0
          ? `Expira em ${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`
          : `Expira em ${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    };
    renderExp();
    activeExpTimer = window.setInterval(renderExp, 1000);

    activePollTimer = window.setInterval(async () => {
      if (!params.orderId) return;
      try {
        const r = await fetch(`/api/cakto/order-status?id=${encodeURIComponent(params.orderId)}`);
        if (!r.ok) return;
        const st = (await r.json()) as {
          status?: string;
          allPartsPaid?: boolean;
          parts?: PartStatusItem[];
        };
        if (st.allPartsPaid && (st.status === 'paid' || st.status === 'approved')) {
          showApprovedScreen(params.orderId, params.buyerEmail, st.parts || params.parts);
        } else if (st.status === 'expired' || st.status === 'canceled') {
          clearTimers();
          pixStatusPill.className = 'ck-status-pill ck-pill-err';
          pixStatusText.textContent = 'Pix expirado';
          if (params.isMultipaymentPix) {
            if (params.parts) {
              renderPartsListInto(
                pixPartsList,
                params.parts.map((p) => (p.paymentMethod === 'pix' ? { ...p, status: 'expired' } : p))
              );
            }
            pixHint.textContent =
              'O Pix da segunda parte expirou e não pode ser reemitido isoladamente sem nova cobrança; para evitar cobrança duplicada no cartão já aprovado, acione o suporte informando o pedido ' +
              params.orderId +
              '.';
          } else {
            pixHint.textContent = 'Este Pix expirou sem confirmação. Feche esta janela e gere um novo Pix quando desejar.';
          }
        }
      } catch {
        // segue tentando silenciosamente
      }
    }, 5000);
  };

  const tokenizeCardViaSdk = async (
    prefix: string,
    label: string
  ): Promise<{ ok: boolean; cardToken?: string; cardRawFor3ds?: Record<string, string>; error?: string }> => {
    const f = getCardInputs(prefix);
    const cardNumber = onlyDigits(f.num.value);
    const holderName = f.holder.value.trim();
    const [expMonth = '', expYearRaw = ''] = f.exp.value.split('/');
    const expYear = expYearRaw.length === 2 ? `20${expYearRaw}` : expYearRaw;
    const cvv = onlyDigits(f.cvv.value);

    if (cardNumber.length < 13 || !holderName || expMonth.length !== 2 || expYear.length !== 4 || cvv.length < 3) {
      return { ok: false, error: `Preencha todos os dados do ${label} corretamente.` };
    }

    const res = await sdkInstance?.createToken?.({
      holderName,
      cardNumber,
      cvv,
      expMonth,
      expYear,
    });
    const token = res?.cardToken || res?.token || res?.id || '';
    if (!token) {
      return {
        ok: false,
        error: `Não foi possível validar o ${label}. Confira número, validade e CVV.`,
      };
    }

    return {
      ok: true,
      cardToken: token,
      cardRawFor3ds: { holderName, cardNumber, cvv, expMonth, expYear },
    };
  };

  const finalizeAntifraudRef = async (): Promise<string> => {
    if (!sdkInstance) return '';
    try {
      await sdkInstance.completeAntifraudProfile?.();
      return sdkInstance.getAntifraudReference?.() || '';
    } catch {
      return '';
    }
  };

  // Inicializa UI com defaults e consulta configuração real da oferta/taxas na Vercel
  populateInstallmentSelects();
  syncMethodPanels();

  fetch('/api/cakto/config')
    .then((r) => (r.ok ? r.json() : null))
    .then(async (cfg: ServerCheckoutConfig | null) => {
      if (cfg) {
        serverCfg = {
          ...serverCfg,
          ...cfg,
          priceCents: cfg.priceCents || Math.round((cfg.priceBrl || opts.priceBrl) * 100),
        };
      }
      standbyBanner.hidden = serverCfg.transparentReady;
      populateInstallmentSelects();

      if (serverCfg.transparentReady) {
        sdkInstance = await loadCaktoSdkOnDemand();
        if (sdkInstance && !antifraudStarted) {
          antifraudStarted = true;
          try {
            await sdkInstance.initAntifraud?.();
          } catch {
            // não bloqueia abertura
          }
        }
      }
      syncMethodPanels();
    })
    .catch(() => {
      standbyBanner.hidden = false;
      syncMethodPanels();
    });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    clearError();

    const name = nameInput.value.trim();
    const email = emailInput.value.trim();
    const phoneDigits = onlyDigits(phoneInput.value);
    const docDigits = onlyDigits(docInput.value);

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showError('Informe um e-mail válido para receber o acesso ao curso.');
      emailInput.focus();
      return;
    }
    if (name.length < 3 || !name.includes(' ')) {
      showError('Informe seu nome e sobrenome completos.');
      nameInput.focus();
      return;
    }
    if (phoneDigits.length < 10) {
      showError('Informe seu telefone com DDD válido (ex.: 11 99999-9999).');
      phoneInput.focus();
      return;
    }
    const validDoc =
      (docDigits.length === 11 && isValidCpf(docDigits)) ||
      (docDigits.length === 14 && isValidCnpj(docDigits));
    if (!validDoc) {
      showError('CPF ou CNPJ inválido. Confira os números digitados.');
      docInput.focus();
      return;
    }

    // Validações específicas de soma e mínimo para pagamento dividido ANTES de chamar SDK/rede
    if (selectedMethod === 'two_cards') {
      const a1 = parseCurrencyInputToCents(tcAmount1.value);
      const a2 = parseCurrencyInputToCents(tcAmount2.value);
      if (a1 < serverCfg.minPartCents || a2 < serverCfg.minPartCents) {
        showError(`O valor mínimo permitido em cada cartão é ${formatCentsBrl(serverCfg.minPartCents)}.`);
        return;
      }
      if (a1 + a2 !== serverCfg.priceCents) {
        showError(`A soma dos dois cartões precisa ser exatamente ${formatCentsBrl(serverCfg.priceCents)}.`);
        return;
      }
    }

    if (selectedMethod === 'card_and_pix') {
      const aCard = parseCurrencyInputToCents(cpCardAmount.value);
      const aPix = parseCurrencyInputToCents(cpPixAmount.value);
      if (aCard < serverCfg.minPartCents || aPix < serverCfg.minPartCents) {
        showError(`O valor mínimo permitido em cada parte é ${formatCentsBrl(serverCfg.minPartCents)}.`);
        return;
      }
      if (aCard + aPix !== serverCfg.priceCents) {
        showError(`A soma de Cartão + Pix precisa ser exatamente ${formatCentsBrl(serverCfg.priceCents)}.`);
        return;
      }
    }

    trackAddPaymentInfo(selectedMethod as TrackedPaymentMethod);

    const needsCardSdk = selectedMethod !== 'pix';
    if (!serverCfg.transparentReady || (needsCardSdk && !sdkInstance)) {
      isSubmitting = true;
      submitBtn.disabled = true;
      submitLabel.textContent = 'Abrindo pagamento seguro...';
      const url = buildPrefilledCaktoUrl(opts.fallbackUrl, {
        name,
        email,
        phone: phoneDigits,
        doc: docDigits,
        method: selectedMethod,
      });
      window.open(url, '_blank', 'noopener,noreferrer');
      window.setTimeout(() => {
        isSubmitting = false;
        submitBtn.disabled = false;
        updateOrderSummaryAndButton();
      }, 1400);
      return;
    }

    isSubmitting = true;
    submitBtn.disabled = true;
    submitLabel.textContent = 'Processando com segurança...';

    const customerPayload = {
      name,
      email,
      phone: phoneDigits.startsWith('55') ? phoneDigits : `55${phoneDigits}`,
      docNumber: docDigits,
      fingerprint: getOrCreateSessionFingerprint(),
    };
    const tracking = collectTrackingMetadata();

    try {
      // 1. PIX À VISTA
      if (selectedMethod === 'pix') {
        const resp = await fetch('/api/cakto/pix', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Idempotency-Key': intentIdempotencyKey,
          },
          body: JSON.stringify({
            idempotencyKey: intentIdempotencyKey,
            customer: customerPayload,
            tracking,
          }),
        });
        const data = (await resp.json().catch(() => ({}))) as {
          orderId?: string;
          qrCode?: string;
          expirationDate?: string;
          error?: string;
        };
        if (!resp.ok || !data.qrCode) {
          showError(data.error || 'Não foi possível gerar o Pix agora. Tente novamente.');
          return;
        }
        await startPixLiveView({
          orderId: data.orderId || '',
          qrCodeText: data.qrCode,
          expirationDate: data.expirationDate || '',
          buyerEmail: email,
          isMultipaymentPix: false,
        });
        return;
      }

      // 2. CARTÃO PARCELADO (1x até maxInstallments da oferta)
      if (selectedMethod === 'credit_card') {
        const tok = await tokenizeCardViaSdk('ckCard1', 'cartão');
        if (!tok.ok || !tok.cardToken) {
          showError(tok.error || 'Confira os dados do cartão.');
          return;
        }
        const installments = Math.min(serverCfg.maxInstallments, Math.max(1, Number(card1InstSelect.value) || 1));

        const antifraudRef = await finalizeAntifraudRef();
        if (!antifraudRef) {
          showError('Não foi possível concluir a verificação antifraude. Recarregue e tente novamente.');
          return;
        }

        const resp = await fetch('/api/cakto/card', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Idempotency-Key': intentIdempotencyKey,
          },
          body: JSON.stringify({
            idempotencyKey: intentIdempotencyKey,
            paymentMethod: 'credit_card',
            card: { token: tok.cardToken },
            antifraud_profiling_attempt_reference: antifraudRef,
            installments,
            customer: customerPayload,
            tracking,
          }),
        });
        const data = (await resp.json().catch(() => ({}))) as {
          orderId?: string;
          status?: string;
          canSuggestRecovery?: boolean;
          error?: string;
        };
        if (!resp.ok || data.status === 'refused') {
          intentIdempotencyKey = generateUuidV4();
          getCardInputs('ckCard1').cvv.value = '';
          showError(
            data.error || 'Cartão recusado pela operadora.',
            data.canSuggestRecovery !== false
          );
          return;
        }
        if (data.status === 'paid' || data.status === 'approved') {
          showApprovedScreen(data.orderId || intentIdempotencyKey, email);
        } else {
          showError('Pagamento em análise pela operadora. Acompanhe a confirmação no seu e-mail.');
        }
        return;
      }

      // 3. PARCELAMENTO INTELIGENTE (SOMENTE QUANDO ELEGÍVEL — SEM 3DS E SEM MULTIPAYMENT)
      if (selectedMethod === 'smart_installment') {
        const tok = await tokenizeCardViaSdk('ckSmartCard', 'cartão');
        if (!tok.ok || !tok.cardToken) {
          showError(tok.error || 'Confira os dados do cartão.');
          return;
        }
        const installments = Number(smartInstSelect.value) || serverCfg.smartInstallment.allowedInstallments[0];
        const antifraudRef = await finalizeAntifraudRef();
        if (!antifraudRef) {
          showError('Não foi possível concluir a verificação antifraude. Tente novamente.');
          return;
        }

        const resp = await fetch('/api/cakto/card', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Idempotency-Key': intentIdempotencyKey,
          },
          body: JSON.stringify({
            idempotencyKey: intentIdempotencyKey,
            paymentMethod: 'smart_installment',
            card: { token: tok.cardToken },
            antifraud_profiling_attempt_reference: antifraudRef,
            installments,
            customer: customerPayload,
            tracking,
          }),
        });
        const data = (await resp.json().catch(() => ({}))) as {
          orderId?: string;
          status?: string;
          canSuggestRecovery?: boolean;
          smartInstallment?: SmartInstallmentResponse | null;
          error?: string;
        };
        if (!resp.ok || data.status === 'refused') {
          intentIdempotencyKey = generateUuidV4();
          getCardInputs('ckSmartCard').cvv.value = '';
          showError(data.error || 'Não foi possível aprovar a 1ª parcela.', true);
          return;
        }
        if (data.status === 'paid' || data.status === 'approved') {
          showApprovedScreen(
            data.orderId || intentIdempotencyKey,
            email,
            undefined,
            data.smartInstallment
          );
        } else {
          showError('Parcelamento Inteligente em análise. Acompanhe a confirmação no seu e-mail.');
        }
        return;
      }

      // 4. DOIS CARTÕES (MULTIPAYMENT [credit_card, credit_card])
      if (selectedMethod === 'two_cards') {
        const tok1 = await tokenizeCardViaSdk('ckTc1', 'Cartão 1');
        if (!tok1.ok || !tok1.cardToken) {
          showError(tok1.error || 'Confira os dados do Cartão 1.');
          return;
        }
        const tok2 = await tokenizeCardViaSdk('ckTc2', 'Cartão 2');
        if (!tok2.ok || !tok2.cardToken) {
          showError(tok2.error || 'Confira os dados do Cartão 2.');
          return;
        }

        const antifraudRef = await finalizeAntifraudRef();
        if (!antifraudRef) {
          showError('Não foi possível concluir a verificação antifraude. Tente novamente.');
          return;
        }

        const a1 = parseCurrencyInputToCents(tcAmount1.value);
        const a2 = parseCurrencyInputToCents(tcAmount2.value);
        const i1 = Math.min(serverCfg.maxInstallments, Math.max(1, Number(tcInst1.value) || 1));
        const i2 = Math.min(serverCfg.maxInstallments, Math.max(1, Number(tcInst2.value) || 1));

        const resp = await fetch('/api/cakto/multipayment', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Idempotency-Key': intentIdempotencyKey,
          },
          body: JSON.stringify({
            idempotencyKey: intentIdempotencyKey,
            antifraud_profiling_attempt_reference: antifraudRef,
            customer: customerPayload,
            tracking,
            multipayment: {
              parts: [
                {
                  paymentMethod: 'credit_card',
                  amount: centsToDecimalApi(a1),
                  installments: i1,
                  card: { token: tok1.cardToken },
                },
                {
                  paymentMethod: 'credit_card',
                  amount: centsToDecimalApi(a2),
                  installments: i2,
                  card: { token: tok2.cardToken },
                },
              ],
            },
          }),
        });

        const data = (await resp.json().catch(() => ({}))) as {
          orderId?: string;
          status?: string;
          allPartsPaid?: boolean;
          partialApproval?: boolean;
          parts?: PartStatusItem[];
          canSuggestRecovery?: boolean;
          error?: string;
        };

        if (!resp.ok || !data.allPartsPaid) {
          intentIdempotencyKey = generateUuidV4();
          getCardInputs('ckTc1').cvv.value = '';
          getCardInputs('ckTc2').cvv.value = '';
          showError(
            data.error || 'Um dos cartões não foi aprovado. O acesso só é liberado com o valor completo pago.',
            data.canSuggestRecovery !== false,
            data.parts
          );
          return;
        }

        showApprovedScreen(data.orderId || intentIdempotencyKey, email, data.parts);
        return;
      }

      // 5. CARTÃO + PIX (MULTIPAYMENT [credit_card, pix])
      if (selectedMethod === 'card_and_pix') {
        const tok = await tokenizeCardViaSdk('ckCpCard', 'cartão');
        if (!tok.ok || !tok.cardToken) {
          showError(tok.error || 'Confira os dados do cartão.');
          return;
        }

        const antifraudRef = await finalizeAntifraudRef();
        if (!antifraudRef) {
          showError('Não foi possível concluir a verificação antifraude. Tente novamente.');
          return;
        }

        const aCard = parseCurrencyInputToCents(cpCardAmount.value);
        const aPix = parseCurrencyInputToCents(cpPixAmount.value);
        const inst = Math.min(serverCfg.maxInstallments, Math.max(1, Number(cpInst.value) || 1));

        const resp = await fetch('/api/cakto/multipayment', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Idempotency-Key': intentIdempotencyKey,
          },
          body: JSON.stringify({
            idempotencyKey: intentIdempotencyKey,
            antifraud_profiling_attempt_reference: antifraudRef,
            customer: customerPayload,
            tracking,
            multipayment: {
              parts: [
                {
                  paymentMethod: 'credit_card',
                  amount: centsToDecimalApi(aCard),
                  installments: inst,
                  card: { token: tok.cardToken },
                },
                {
                  paymentMethod: 'pix',
                  amount: centsToDecimalApi(aPix),
                },
              ],
            },
          }),
        });

        const data = (await resp.json().catch(() => ({}))) as {
          orderId?: string;
          status?: string;
          allPartsPaid?: boolean;
          parts?: PartStatusItem[];
          pixPart?: { qrCode: string; expirationDate: string } | null;
          canSuggestRecovery?: boolean;
          error?: string;
        };

        if (!resp.ok || data.status === 'refused') {
          intentIdempotencyKey = generateUuidV4();
          getCardInputs('ckCpCard').cvv.value = '';
          showError(
            data.error || 'O cartão não foi aprovado, então o Pix do restante não foi gerado.',
            data.canSuggestRecovery !== false,
            data.parts
          );
          return;
        }

        if (data.allPartsPaid) {
          showApprovedScreen(data.orderId || intentIdempotencyKey, email, data.parts);
          return;
        }

        if (data.pixPart?.qrCode) {
          await startPixLiveView({
            orderId: data.orderId || '',
            qrCodeText: data.pixPart.qrCode,
            expirationDate: data.pixPart.expirationDate,
            buyerEmail: email,
            isMultipaymentPix: true,
            parts: data.parts,
          });
          return;
        }

        showError('Cartão processado, mas o QR Code Pix não foi retornado. Verifique seu e-mail ou fale com o suporte.');
      }
    } catch {
      showError('Falha de conexão. Verifique sua internet e tente novamente.');
    } finally {
      isSubmitting = false;
      submitBtn.disabled = false;
      updateOrderSummaryAndButton();
    }
  });

  closeBtn.addEventListener('click', closeModal);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !overlay.hidden) closeModal();
  });

  emailInput.focus();
}
