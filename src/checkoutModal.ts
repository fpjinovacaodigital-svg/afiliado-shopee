import { trackAddPaymentInfo, trackInitiateCheckout } from './metaPixel';

export interface CheckoutOptions {
  fallbackUrl: string;
  priceBrl: number;
  courseName: string;
}

type PaymentMethod = 'pix' | 'credit_card';

function onlyDigits(val: string): string {
  return val.replace(/\D/g, '');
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

  const overlay = document.createElement('div');
  overlay.className = 'pro-ck-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'proCkHeading');

  const closeModal = () => {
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
            <p>Acesso completo • Base 2022 + Área Atualização 2026</p>
          </div>
        </div>
        <button type="button" class="pro-ck-close" aria-label="Fechar checkout">×</button>
      </div>

      <div class="pro-ck-price-bar">
        <div>
          <span class="pro-ck-price-label">TOTAL A PAGAR</span>
          <strong class="pro-ck-price-val">R$ ${opts.priceBrl},00</strong>
        </div>
        <div class="pro-ck-sec-pill">🔒 Ambiente criptografado • Garantia 7 dias</div>
      </div>

      <form class="pro-ck-form" id="proCkForm" novalidate>
        <div class="pro-ck-step-title">1. Seus dados para liberar o acesso</div>

        <div class="pro-ck-field">
          <label for="ckName">Nome completo</label>
          <input id="ckName" name="name" type="text" autocomplete="name" required placeholder="Digite seu nome completo" />
        </div>

        <div class="pro-ck-field">
          <label for="ckEmail">E-mail (onde você receberá o acesso)</label>
          <input id="ckEmail" name="email" type="email" autocomplete="email" required placeholder="seuemail@exemplo.com" />
        </div>

        <div class="pro-ck-row-2">
          <div class="pro-ck-field">
            <label for="ckPhone">WhatsApp com DDD</label>
            <input id="ckPhone" name="phone" type="tel" autocomplete="tel" required placeholder="(11) 99999-9999" />
          </div>
          <div class="pro-ck-field">
            <label for="ckDoc">CPF ou CNPJ</label>
            <input id="ckDoc" name="doc" type="text" inputmode="numeric" required placeholder="000.000.000-00" />
          </div>
        </div>

        <div class="pro-ck-step-title">2. Forma de pagamento (somente Pix ou Cartão)</div>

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
              <small>Pagamento seguro via Cakto</small>
            </span>
          </button>
        </div>

        <div class="pro-ck-method-note" id="proCkMethodNote">
          <strong>Pix instantâneo:</strong> ao avançar, seu código Pix copia e cola e QR Code são gerados na tela segura da Cakto com liberação rápida no e-mail informado.
        </div>

        <p class="pro-ck-error" id="proCkError" hidden></p>

        <button type="submit" class="pro-ck-submit" id="proCkSubmit">
          FINALIZAR COM PIX (R$ ${opts.priceBrl},00)
        </button>

        <div class="pro-ck-trust-row">
          <span>🛡️ Garantia legal 7 dias (CDC)</span>
          <span>✉️ Acesso imediato por e-mail</span>
          <span>🔒 Processado pela Cakto</span>
        </div>

        <p class="pro-ck-legal">
          Página independente de educação para afiliados. Não somos a Shopee e este curso não é oficial nem endossado pela Shopee. Resultados mostrados são passados, estimados quando for o caso, e podem variar.
        </p>
      </form>
    </div>
  `;

  document.body.appendChild(overlay);
  document.body.style.overflow = 'hidden';
  modalRoot = overlay;

  const closeBtn = overlay.querySelector('.pro-ck-close') as HTMLButtonElement;
  const form = overlay.querySelector('#proCkForm') as HTMLFormElement;
  const nameInput = overlay.querySelector('#ckName') as HTMLInputElement;
  const emailInput = overlay.querySelector('#ckEmail') as HTMLInputElement;
  const phoneInput = overlay.querySelector('#ckPhone') as HTMLInputElement;
  const docInput = overlay.querySelector('#ckDoc') as HTMLInputElement;
  const tabs = Array.from(overlay.querySelectorAll('.pro-ck-tab')) as HTMLButtonElement[];
  const methodNote = overlay.querySelector('#proCkMethodNote') as HTMLDivElement;
  const errorEl = overlay.querySelector('#proCkError') as HTMLParagraphElement;
  const submitBtn = overlay.querySelector('#proCkSubmit') as HTMLButtonElement;

  phoneInput.addEventListener('input', () => {
    phoneInput.value = formatPhoneBr(phoneInput.value);
  });

  docInput.addEventListener('input', () => {
    docInput.value = formatCpfCnpj(docInput.value);
  });

  const updateMethodUI = (method: PaymentMethod) => {
    selectedMethod = method;
    tabs.forEach((t) => {
      const isActive = t.dataset.method === method;
      t.classList.toggle('active', isActive);
      t.setAttribute('aria-pressed', String(isActive));
    });
    if (method === 'pix') {
      methodNote.innerHTML =
        '<strong>Pix instantâneo:</strong> ao avançar, seu código Pix copia e cola e QR Code são gerados na tela segura da Cakto com liberação rápida no e-mail informado.';
      submitBtn.textContent = `FINALIZAR COM PIX (R$ ${opts.priceBrl},00)`;
    } else {
      methodNote.innerHTML =
        '<strong>Cartão de Crédito protegido:</strong> por segurança, os dados do cartão são inseridos diretamente no ambiente criptografado da Cakto (com opções oficiais de parcelamento para R$ 47).';
      submitBtn.textContent = `PAGAR COM CARTÃO (R$ ${opts.priceBrl},00)`;
    }
  };

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const m = tab.dataset.method === 'credit_card' ? 'credit_card' : 'pix';
      updateMethodUI(m);
    });
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    errorEl.hidden = true;

    const name = nameInput.value.trim();
    const email = emailInput.value.trim();
    const phone = onlyDigits(phoneInput.value);
    const doc = onlyDigits(docInput.value);

    if (name.length < 3) {
      errorEl.textContent = 'Informe seu nome completo para liberar o acesso.';
      errorEl.hidden = false;
      nameInput.focus();
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errorEl.textContent = 'Informe um e-mail válido, pois é nele que você receberá o curso.';
      errorEl.hidden = false;
      emailInput.focus();
      return;
    }
    if (phone.length < 10) {
      errorEl.textContent = 'Informe seu WhatsApp com DDD (ex.: 11 99999-9999).';
      errorEl.hidden = false;
      phoneInput.focus();
      return;
    }
    if (doc.length !== 11 && doc.length !== 14) {
      errorEl.textContent = 'Informe um CPF (11 dígitos) ou CNPJ (14 dígitos) válido.';
      errorEl.hidden = false;
      docInput.focus();
      return;
    }

    // Dispara AddPaymentInfo (NUNCA Purchase no clique!)
    trackAddPaymentInfo(selectedMethod);

    const targetUrl = buildPrefilledCaktoUrl(opts.fallbackUrl, {
      name,
      email,
      phone,
      doc,
      method: selectedMethod,
    });

    submitBtn.disabled = true;
    submitBtn.textContent = 'ABRINDO PAGAMENTO SEGURO CAKTO...';

    window.open(targetUrl, '_blank', 'noopener,noreferrer');

    window.setTimeout(() => {
      submitBtn.disabled = false;
      updateMethodUI(selectedMethod);
    }, 1800);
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
