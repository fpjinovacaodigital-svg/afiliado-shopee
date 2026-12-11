import QRCode from 'qrcode';
import {
  trackAddPaymentInfo,
  trackApprovedPurchase,
  trackInitiateCheckout,
} from './metaPixel';

export interface CheckoutOptions {
  fallbackUrl: string;
  priceBrl: number;
  courseName: string;
}

type PaymentMethod = 'pix' | 'credit_card';

interface ServerCheckoutConfig {
  transparentReady: boolean;
  transparentEnabled: boolean;
  configured: boolean;
  missingServerVars: string[];
  priceBrl: number;
}

// Tipagem defensiva para o SDK oficial da Cakto carregado sob demanda
interface CaktoSdkInstance {
  startAntifraud?: () => Promise<void> | void;
  finishAntifraud?: () => Promise<{ reference?: string; antifraud_profiling_attempt_reference?: string } | string>;
  createToken?: (card: {
    number: string;
    holderName: string;
    expMonth: string;
    expYear: string;
    cvv: string;
  }) => Promise<{ token?: string; id?: string }>;
  authenticate3ds?: (params: Record<string, unknown>) => Promise<{
    success?: boolean;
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
    CaktoSDK?: new (opts: { clientId: string }) => CaktoSdkInstance;
    Cakto?: { init?: (opts: { clientId: string }) => CaktoSdkInstance };
  }
}

const CAKTO_SDK_URL = 'https://cakto-sdk.pages.dev/cakto-sdk.min.js';
let sdkInstancePromise: Promise<CaktoSdkInstance | null> | null = null;

function loadCaktoSdkOnDemand(): Promise<CaktoSdkInstance | null> {
  const sdkClientId = (import.meta.env.VITE_CAKTO_SDK_CLIENT_ID || '').trim();
  if (!sdkClientId) return Promise.resolve(null);
  if (sdkInstancePromise) return sdkInstancePromise;

  sdkInstancePromise = new Promise((resolve) => {
    const initFromWindow = () => {
      try {
        if (typeof window.CaktoSDK === 'function') {
          resolve(new window.CaktoSDK({ clientId: sdkClientId }));
          return;
        }
        if (window.Cakto && typeof window.Cakto.init === 'function') {
          resolve(window.Cakto.init({ clientId: sdkClientId }));
          return;
        }
      } catch {
        // fallback silencioso
      }
      resolve(null);
    };

    if (window.CaktoSDK || window.Cakto) {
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
  data: { name: string; email: string; phone: string; doc: string; method: PaymentMethod }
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
    url.searchParams.set('payment_method', data.method);
    return url.toString();
  } catch {
    return baseUrl;
  }
}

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

  let selectedMethod: PaymentMethod = 'pix';
  let isSubmitting = false;
  let intentIdempotencyKey = generateUuidV4();
  let serverCfg: ServerCheckoutConfig = {
    transparentReady: false,
    transparentEnabled: false,
    configured: false,
    missingServerVars: [],
    priceBrl: opts.priceBrl,
  };
  let sdkInstance: CaktoSdkInstance | null = null;

  const overlay = document.createElement('div');
  overlay.className = 'pro-ck-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'proCkHeading');

  const closeModal = () => {
    clearTimers();
    overlay.hidden = true;
    document.body.style.overflow = '';
  };

  overlay.innerHTML = `
    <div class="pro-ck-sheet">
      <div class="pro-ck-top">
        <div class="pro-ck-brand">
          <img src="/favicon-192.png" alt="Shopee Curso" width="44" height="44" class="pro-ck-icon" />
          <div>
            <h3 id="proCkHeading">Shopee Curso</h3>
            <p>Conteúdo base 2022 + Espaço Atualização 2026 • Garantia 7 dias</p>
          </div>
        </div>
        <button type="button" class="pro-ck-close" aria-label="Fechar checkout">×</button>
      </div>

      <div class="pro-ck-price-bar">
        <div>
          <span class="pro-ck-price-label">PREÇO FINAL</span>
          <strong class="pro-ck-price-val">R$ ${opts.priceBrl},00</strong>
        </div>
        <div class="pro-ck-sec-pill">🔒 Pagamento seguro Cakto</div>
      </div>

      <!-- BANNER DE MODO DE ESPERA (SE TRANSPARENTE AINDA NÃO ATIVADO NA VERCEL) -->
      <div class="pro-ck-standby" id="proCkStandby" hidden>
        <strong>Checkout direto em preparação:</strong> preencha seus dados abaixo para concluir sua inscrição com segurança pela página oficial da Cakto.
      </div>

      <!-- FORMULÁRIO PRINCIPAL -->
      <form class="pro-ck-form" id="proCkForm" novalidate>
        <div class="pro-ck-step-title">1. Dados do comprador</div>

        <div class="pro-ck-field">
          <label for="ckName">Nome completo</label>
          <input id="ckName" name="name" type="text" autocomplete="name" required placeholder="Nome e sobrenome" />
        </div>

        <div class="pro-ck-field">
          <label for="ckEmail">E-mail (para receber seu acesso)</label>
          <input id="ckEmail" name="email" type="email" autocomplete="email" required placeholder="seuemail@exemplo.com" />
        </div>

        <div class="pro-ck-row-2">
          <div class="pro-ck-field">
            <label for="ckPhone">Telefone com DDD</label>
            <input id="ckPhone" name="phone" type="tel" autocomplete="tel" required placeholder="(11) 99999-9999" />
          </div>
          <div class="pro-ck-field">
            <label for="ckDoc">CPF ou CNPJ</label>
            <input id="ckDoc" name="doc" type="text" inputmode="numeric" required placeholder="000.000.000-00" />
          </div>
        </div>

        <div class="pro-ck-step-title">2. Forma de pagamento (Pix ou Cartão)</div>

        <div class="pro-ck-methods" role="radiogroup" aria-label="Forma de pagamento">
          <button type="button" class="pro-ck-tab active" data-method="pix" aria-pressed="true">
            <span class="pro-ck-tab-icon">⚡</span>
            <span>
              <strong>Pix</strong>
              <small>Aprovação imediata • R$ ${opts.priceBrl},00</small>
            </span>
          </button>

          <button type="button" class="pro-ck-tab" data-method="credit_card" aria-pressed="false">
            <span class="pro-ck-tab-icon">💳</span>
            <span>
              <strong>Cartão de Crédito</strong>
              <small>Pagamento seguro Cakto</small>
            </span>
          </button>
        </div>

        <!-- CAMPOS DE CARTÃO (EXIBIDOS SOMENTE QUANDO SDK + MODO TRANSPARENTE ESTÃO ATIVOS) -->
        <div class="pro-ck-card-box" id="proCkCardBox" hidden>
          <div class="pro-ck-field">
            <label for="ckCardHolder">Nome impresso no cartão</label>
            <input id="ckCardHolder" type="text" autocomplete="cc-name" placeholder="COMO ESTÁ NO CARTÃO" />
          </div>
          <div class="pro-ck-field">
            <label for="ckCardNum">Número do cartão (tokenizado no navegador via SDK Cakto)</label>
            <input id="ckCardNum" type="text" inputmode="numeric" autocomplete="cc-number" placeholder="0000 0000 0000 0000" />
          </div>
          <div class="pro-ck-row-2">
            <div class="pro-ck-field">
              <label for="ckCardExp">Validade (MM/AA)</label>
              <input id="ckCardExp" type="text" inputmode="numeric" autocomplete="cc-exp" placeholder="MM/AA" />
            </div>
            <div class="pro-ck-field">
              <label for="ckCardCvv">CVV</label>
              <input id="ckCardCvv" type="password" inputmode="numeric" autocomplete="cc-csc" maxlength="4" placeholder="123" />
            </div>
          </div>
          <p class="pro-ck-card-sec-note">🔒 Dados do cartão são tokenizados diretamente pelo SDK oficial da Cakto com antifraude e 3DS. Nunca trafegam pelo nosso servidor.</p>
        </div>

        <div class="pro-ck-method-note" id="proCkMethodNote">
          <strong>Pix rápido:</strong> geramos seu QR Code e código copia e cola para pagamento imediato no app do seu banco.
        </div>

        <p class="pro-ck-error" id="proCkError" hidden></p>

        <button type="submit" class="pro-ck-submit" id="proCkSubmit">
          Pagar R$${opts.priceBrl}
        </button>

        <div class="pro-ck-trust-row">
          <span>🛡️ Garantia 7 dias (CDC)</span>
          <span>✉️ Acesso enviado por e-mail</span>
          <span>💬 Suporte: fpj.inovacaodigital@gmail.com</span>
        </div>

        <p class="pro-ck-legal">
          Página independente de educação para afiliados. Não somos a Shopee e este curso não é oficial nem endossado pela Shopee. Resultados podem variar e não são garantidos.
        </p>
      </form>

      <!-- TELA PIX GERADO (QR CODE + COPIA E COLA + EXPIRAÇÃO + POLLING AO VIVO) -->
      <div class="pro-ck-pix-view" id="proCkPixView" hidden>
        <div class="pro-ck-pix-status" id="proCkPixStatus">
          <span class="pro-ck-spinner"></span> Aguardando pagamento do Pix...
        </div>
        <div class="pro-ck-qr-wrap">
          <img id="proCkQrImg" alt="QR Code Pix R$ 47" width="220" height="220" />
        </div>
        <p class="pro-ck-pix-exp" id="proCkPixExp">Expira em 15:00</p>
        <div class="pro-ck-copy-box">
          <label for="proCkCopyText">Código Pix Copia e Cola</label>
          <textarea id="proCkCopyText" readonly rows="3"></textarea>
          <button type="button" class="pro-ck-copy-btn" id="proCkCopyBtn">Copiar código Pix</button>
        </div>
        <p class="pro-ck-pix-hint">Assim que você pagar no app do seu banco, esta tela confirma automaticamente sem precisar recarregar.</p>
      </div>

      <!-- TELA COMPRA APROVADA -->
      <div class="pro-ck-approved-view" id="proCkApprovedView" hidden>
        <div class="pro-ck-approved-check">✓</div>
        <h4>Pagamento aprovado!</h4>
        <p id="proCkApprovedText">Seu pagamento de R$ ${opts.priceBrl},00 foi confirmado. As instruções de acesso ao <strong>Shopee Curso</strong> foram enviadas para o e-mail informado na compra.</p>
        <a href="/obrigado.html" class="pro-ck-submit" style="display:inline-flex;align-items:center;justify-content:center;text-decoration:none;">VER INSTRUÇÕES DE ACESSO</a>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  document.body.style.overflow = 'hidden';
  modalRoot = overlay;

  const closeBtn = overlay.querySelector('.pro-ck-close') as HTMLButtonElement;
  const standbyBox = overlay.querySelector('#proCkStandby') as HTMLDivElement;
  const form = overlay.querySelector('#proCkForm') as HTMLFormElement;
  const pixView = overlay.querySelector('#proCkPixView') as HTMLDivElement;
  const approvedView = overlay.querySelector('#proCkApprovedView') as HTMLDivElement;
  const approvedText = overlay.querySelector('#proCkApprovedText') as HTMLParagraphElement;

  const nameInput = overlay.querySelector('#ckName') as HTMLInputElement;
  const emailInput = overlay.querySelector('#ckEmail') as HTMLInputElement;
  const phoneInput = overlay.querySelector('#ckPhone') as HTMLInputElement;
  const docInput = overlay.querySelector('#ckDoc') as HTMLInputElement;
  const cardBox = overlay.querySelector('#proCkCardBox') as HTMLDivElement;
  const cardHolder = overlay.querySelector('#ckCardHolder') as HTMLInputElement;
  const cardNum = overlay.querySelector('#ckCardNum') as HTMLInputElement;
  const cardExp = overlay.querySelector('#ckCardExp') as HTMLInputElement;
  const cardCvv = overlay.querySelector('#ckCardCvv') as HTMLInputElement;

  const tabs = Array.from(overlay.querySelectorAll('.pro-ck-tab')) as HTMLButtonElement[];
  const methodNote = overlay.querySelector('#proCkMethodNote') as HTMLDivElement;
  const errorEl = overlay.querySelector('#proCkError') as HTMLParagraphElement;
  const submitBtn = overlay.querySelector('#proCkSubmit') as HTMLButtonElement;

  const qrImg = overlay.querySelector('#proCkQrImg') as HTMLImageElement;
  const pixExp = overlay.querySelector('#proCkPixExp') as HTMLParagraphElement;
  const pixStatus = overlay.querySelector('#proCkPixStatus') as HTMLDivElement;
  const copyText = overlay.querySelector('#proCkCopyText') as HTMLTextAreaElement;
  const copyBtn = overlay.querySelector('#proCkCopyBtn') as HTMLButtonElement;

  const showError = (msg: string) => {
    errorEl.textContent = msg;
    errorEl.hidden = false;
  };

  const syncMethodView = () => {
    tabs.forEach((t) => {
      const active = t.dataset.method === selectedMethod;
      t.classList.toggle('active', active);
      t.setAttribute('aria-pressed', String(active));
    });

    const canUseTransparentCard = Boolean(serverCfg.transparentReady && sdkInstance);
    cardBox.hidden = !(selectedMethod === 'credit_card' && canUseTransparentCard);

    if (selectedMethod === 'pix') {
      methodNote.innerHTML = serverCfg.transparentReady
        ? '<strong>Pix transparente:</strong> o QR Code e o código copia e cola aparecem aqui mesmo na tela, com confirmação automática.'
        : '<strong>Pix pela Cakto:</strong> ao clicar em Pagar R$47, abrimos seu pagamento Pix seguro na Cakto com seus dados preenchidos.';
    } else {
      methodNote.innerHTML = canUseTransparentCard
        ? '<strong>Cartão com proteção 3DS:</strong> pagamento à vista em R$ 47,00 com antifraude oficial da Cakto.'
        : '<strong>Cartão de Crédito seguro:</strong> os dados do cartão são inseridos diretamente no ambiente criptografado da Cakto (com opções oficiais de parcelamento para R$ 47).';
    }
  };

  // Consulta configuração do servidor (sem expor segredo) e carrega SDK sob demanda somente se habilitado
  fetch('/api/cakto/config')
    .then((r) => (r.ok ? r.json() : null))
    .then(async (cfg: ServerCheckoutConfig | null) => {
      if (cfg) serverCfg = cfg;
      standbyBox.hidden = serverCfg.transparentReady;
      if (serverCfg.transparentReady) {
        sdkInstance = await loadCaktoSdkOnDemand();
        try {
          await sdkInstance?.startAntifraud?.();
        } catch {
          // antifraud init non-fatal until submit
        }
      }
      syncMethodView();
    })
    .catch(() => {
      standbyBox.hidden = false;
      syncMethodView();
    });

  phoneInput.addEventListener('input', () => {
    phoneInput.value = formatPhoneBr(phoneInput.value);
  });
  docInput.addEventListener('input', () => {
    docInput.value = formatCpfCnpj(docInput.value);
  });
  cardExp.addEventListener('input', () => {
    const d = onlyDigits(cardExp.value).slice(0, 4);
    cardExp.value = d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
  });

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      selectedMethod = tab.dataset.method === 'credit_card' ? 'credit_card' : 'pix';
      errorEl.hidden = true;
      syncMethodView();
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

  const showApprovedScreen = (orderId: string, buyerEmail: string) => {
    clearTimers();
    trackApprovedPurchase(orderId);
    form.hidden = true;
    pixView.hidden = true;
    standbyBox.hidden = true;
    approvedText.textContent = `Seu pagamento de R$ ${opts.priceBrl},00 foi aprovado (pedido ${orderId}). As instruções de acesso ao Shopee Curso serão enviadas para ${buyerEmail}.`;
    approvedView.hidden = false;
  };

  const startPixLiveView = async (
    orderId: string,
    qrCodeText: string,
    expirationDate: string,
    buyerEmail: string
  ) => {
    form.hidden = true;
    standbyBox.hidden = true;
    pixView.hidden = false;
    copyText.value = qrCodeText;

    try {
      qrImg.src = await QRCode.toDataURL(qrCodeText, { width: 220, margin: 1 });
    } catch {
      qrImg.alt = 'Use o código Pix Copia e Cola abaixo';
    }

    // Contagem de expiração
    const expMs = expirationDate ? Date.parse(expirationDate) : Date.now() + 900_000;
    const renderExp = () => {
      const remSec = Math.max(0, Math.floor((expMs - Date.now()) / 1000));
      const m = String(Math.floor(remSec / 60)).padStart(2, '0');
      const s = String(remSec % 60).padStart(2, '0');
      pixExp.textContent = remSec > 0 ? `Expira em ${m}:${s}` : 'Pix expirado — verificando confirmação bancária...';
    };
    renderExp();
    activeExpTimer = window.setInterval(renderExp, 1000);

    // Polling de status sem recarregar a página
    activePollTimer = window.setInterval(async () => {
      if (!orderId) return;
      try {
        const r = await fetch(`/api/cakto/order-status?id=${encodeURIComponent(orderId)}`);
        if (!r.ok) return;
        const st = (await r.json()) as { status?: string };
        if (st.status === 'paid' || st.status === 'approved') {
          showApprovedScreen(orderId, buyerEmail);
        } else if (st.status === 'expired') {
          pixStatus.textContent = 'Este Pix expirou. Feche e gere uma nova cobrança se ainda não pagou.';
          clearTimers();
        }
      } catch {
        // segue tentando silenciosamente
      }
    }, 5000);
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    errorEl.hidden = true;

    const name = nameInput.value.trim();
    const email = emailInput.value.trim();
    const phoneDigits = onlyDigits(phoneInput.value);
    const docDigits = onlyDigits(docInput.value);

    if (name.length < 3 || !name.includes(' ')) {
      showError('Informe seu nome e sobrenome completos.');
      nameInput.focus();
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showError('Informe um e-mail válido para receber o acesso ao curso.');
      emailInput.focus();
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

    trackAddPaymentInfo(selectedMethod);

    // Contingência segura enquanto variáveis/escopos/offerId não estão liberados na Vercel
    if (!serverCfg.transparentReady || (selectedMethod === 'credit_card' && !sdkInstance)) {
      isSubmitting = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Abrindo pagamento seguro...';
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
        submitBtn.textContent = `Pagar R$${opts.priceBrl}`;
      }, 1500);
      return;
    }

    isSubmitting = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Processando com segurança...';

    const customerPayload = {
      name,
      email,
      phone: phoneDigits.startsWith('55') ? phoneDigits : `55${phoneDigits}`,
      docNumber: docDigits,
      fingerprint: getOrCreateSessionFingerprint(),
    };
    const tracking = collectTrackingMetadata();

    try {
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
          code?: string;
        };

        if (!resp.ok) {
          showError(data.error || 'Não foi possível gerar o Pix agora. Tente novamente.');
          return;
        }

        if (data.qrCode) {
          await startPixLiveView(data.orderId || '', data.qrCode, data.expirationDate || '', email);
        }
        return;
      }

      // Fluxo Cartão transparente via SDK oficial (tokenização + 3DS + antifraude)
      const rawNum = onlyDigits(cardNum.value);
      const [expMonth = '', expYearRaw = ''] = cardExp.value.split('/');
      const expYear = expYearRaw.length === 2 ? `20${expYearRaw}` : expYearRaw;
      const cvv = onlyDigits(cardCvv.value);

      if (rawNum.length < 13 || !cardHolder.value.trim() || expMonth.length !== 2 || expYear.length !== 4 || cvv.length < 3) {
        showError('Preencha todos os dados do cartão corretamente.');
        return;
      }

      const tokenRes = await sdkInstance?.createToken?.({
        number: rawNum,
        holderName: cardHolder.value.trim(),
        expMonth,
        expYear,
        cvv,
      });
      const cardToken = tokenRes?.token || tokenRes?.id || '';
      if (!cardToken) {
        showError('Não foi possível validar o cartão. Confira os dados e tente novamente.');
        return;
      }

      let threeDSecure: Record<string, unknown> | undefined;
      if (sdkInstance?.authenticate3ds) {
        const authResult = await sdkInstance.authenticate3ds({
          cardToken,
          amount: opts.priceBrl,
          currency: 'BRL',
        });
        if (!authResult?.success) {
          showError('A autenticação de segurança (3DS) não foi concluída. Tente novamente ou use Pix.');
          return;
        }
        threeDSecure = {
          cavv: authResult.cavv ?? null,
          eci: authResult.eci ?? null,
          xid: authResult.xid ?? null,
          referenceId: authResult.referenceId ?? null,
          version: authResult.version ?? null,
          ...(typeof authResult.dataOnly === 'boolean' ? { dataOnly: authResult.dataOnly } : {}),
        };
      }

      const afRes = await sdkInstance?.finishAntifraud?.();
      const antifraudRef =
        typeof afRes === 'string'
          ? afRes
          : afRes?.antifraud_profiling_attempt_reference || afRes?.reference || '';

      const resp = await fetch('/api/cakto/card', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': intentIdempotencyKey,
        },
        body: JSON.stringify({
          idempotencyKey: intentIdempotencyKey,
          card: { token: cardToken },
          antifraud_profiling_attempt_reference: antifraudRef,
          installments: 1,
          threeDSecure,
          customer: customerPayload,
          tracking,
        }),
      });

      const data = (await resp.json().catch(() => ({}))) as {
        orderId?: string;
        status?: string;
        error?: string;
      };

      if (!resp.ok || data.status === 'refused') {
        // Permite tentar outro cartão com nova chave de idempotência sem duplicar pedido aprovado
        intentIdempotencyKey = generateUuidV4();
        cardCvv.value = '';
        showError(data.error || 'Cartão recusado. Tente outro cartão ou conclua pelo Pix.');
        return;
      }

      if (data.status === 'paid' || data.status === 'approved') {
        showApprovedScreen(data.orderId || intentIdempotencyKey, email);
      } else {
        showError('Pagamento em análise. Acompanhe a confirmação no seu e-mail.');
      }
    } catch {
      showError('Falha de conexão. Verifique sua internet e tente novamente.');
    } finally {
      isSubmitting = false;
      submitBtn.disabled = false;
      submitBtn.textContent = `Pagar R$${opts.priceBrl}`;
    }
  });

  closeBtn.addEventListener('click', closeModal);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !overlay.hidden) closeModal();
  });

  nameInput.focus();
}
