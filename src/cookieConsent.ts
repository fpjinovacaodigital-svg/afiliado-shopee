import { applyMarketingConsent } from './metaPixel';

export interface CookiePreferences {
  v: number;
  essential: true;
  analytics: boolean;
  marketing: boolean;
  updatedAt: string;
}

const COOKIE_NAME = 'sc_cookie_consent';
const STORAGE_KEY = 'sc_cookie_consent_v1';
const MAX_AGE_SECONDS = 60 * 60 * 24 * 180; // 180 dias

function readCookieRaw(name: string): string | null {
  try {
    const prefix = `${name}=`;
    const parts = document.cookie ? document.cookie.split('; ') : [];
    for (const part of parts) {
      if (part.startsWith(prefix)) {
        return decodeURIComponent(part.slice(prefix.length));
      }
    }
  } catch {
    // ignore cookie access error
  }
  return null;
}

function writeCookie(name: string, value: string, maxAgeSeconds: number): void {
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSeconds}; SameSite=Lax${secure}`;
  } catch {
    // ignore cookie write error
  }
}

function clearNonEssentialTrackingCookies(): void {
  const names = ['_fbp', '_fbc'];
  const host = window.location.hostname;
  const hostParts = host.split('.');
  const rootDomain = hostParts.length >= 2 ? `.${hostParts.slice(-2).join('.')}` : '';
  for (const name of names) {
    try {
      document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax`;
      if (rootDomain) {
        document.cookie = `${name}=; Path=/; Domain=${rootDomain}; Max-Age=0; SameSite=Lax`;
      }
    } catch {
      // ignore
    }
  }
}

export function getSavedCookiePreferences(): CookiePreferences | null {
  const candidates: (string | null)[] = [readCookieRaw(COOKIE_NAME)];
  try {
    candidates.push(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    // ignore storage restriction
  }

  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as Partial<CookiePreferences>;
      if (typeof parsed.analytics === 'boolean' && typeof parsed.marketing === 'boolean') {
        return {
          v: 1,
          essential: true,
          analytics: parsed.analytics,
          marketing: parsed.marketing,
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        };
      }
    } catch {
      // ignore malformed entry
    }
  }
  return null;
}

function persistPreferences(analytics: boolean, marketing: boolean): CookiePreferences {
  const prefs: CookiePreferences = {
    v: 1,
    essential: true,
    analytics,
    marketing,
    updatedAt: new Date().toISOString(),
  };
  const serialized = JSON.stringify(prefs);
  writeCookie(COOKIE_NAME, serialized, MAX_AGE_SECONDS);
  try {
    window.localStorage.setItem(STORAGE_KEY, serialized);
  } catch {
    // ignore storage restriction
  }

  applyMarketingConsent(marketing);
  if (!marketing) {
    clearNonEssentialTrackingCookies();
  }
  return prefs;
}

function createToggleRow(
  id: string,
  title: string,
  desc: string,
  checked: boolean,
  locked: boolean
): { row: HTMLElement; input: HTMLInputElement } {
  const row = document.createElement('label');
  row.className = 'cc-pref-row';
  row.htmlFor = id;

  const textWrap = document.createElement('span');
  textWrap.className = 'cc-pref-text';

  const strong = document.createElement('strong');
  strong.textContent = title;
  const small = document.createElement('small');
  small.textContent = desc;
  textWrap.append(strong, small);

  const switchWrap = document.createElement('span');
  switchWrap.className = locked ? 'cc-switch cc-switch-locked' : 'cc-switch';

  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = id;
  input.checked = checked;
  input.disabled = locked;

  const slider = document.createElement('span');
  slider.className = 'cc-slider';
  slider.setAttribute('aria-hidden', 'true');

  switchWrap.append(input, slider);
  row.append(textWrap, switchWrap);
  return { row, input };
}

export function initCookieConsent(): void {
  if (document.getElementById('cookieConsentBanner')) return;

  const saved = getSavedCookiePreferences();
  if (saved) {
    applyMarketingConsent(saved.marketing);
  }

  // Banner principal flutuante (canto inferior esquerdo — padrão LGPD)
  const banner = document.createElement('aside');
  banner.id = 'cookieConsentBanner';
  banner.className = 'cc-banner';
  banner.setAttribute('role', 'dialog');
  banner.setAttribute('aria-live', 'polite');
  banner.setAttribute('aria-label', 'Controle sua privacidade e preferências de cookies');

  const head = document.createElement('div');
  head.className = 'cc-head';

  const title = document.createElement('h2');
  title.className = 'cc-title';
  title.textContent = 'Controle sua privacidade';

  const tag = document.createElement('span');
  tag.className = 'cc-tag';
  tag.textContent = 'LGPD';

  head.append(title, tag);

  // Vista 1: Resumo compacto (padrão da referência)
  const mainView = document.createElement('div');
  mainView.className = 'cc-main-view';

  const desc = document.createElement('p');
  desc.className = 'cc-desc';
  desc.textContent = 'Nosso site usa cookies para melhorar a navegação.';

  const policyLink = document.createElement('a');
  policyLink.className = 'cc-policy-link';
  policyLink.href = '/privacidade.html';
  policyLink.target = '_blank';
  policyLink.rel = 'noopener noreferrer';
  policyLink.textContent = 'Política de Privacidade';

  const actions = document.createElement('div');
  actions.className = 'cc-actions';

  const customBtn = document.createElement('button');
  customBtn.type = 'button';
  customBtn.className = 'cc-btn-link';
  customBtn.id = 'ccCustomizeBtn';
  customBtn.textContent = 'Customizar';

  const rejectBtn = document.createElement('button');
  rejectBtn.type = 'button';
  rejectBtn.className = 'cc-btn-outline';
  rejectBtn.id = 'ccRejectBtn';
  rejectBtn.textContent = 'Rejeitar';

  const acceptBtn = document.createElement('button');
  acceptBtn.type = 'button';
  acceptBtn.className = 'cc-btn-solid';
  acceptBtn.id = 'ccAcceptBtn';
  acceptBtn.textContent = 'Aceitar';

  actions.append(customBtn, rejectBtn, acceptBtn);
  mainView.append(desc, policyLink, actions);

  // Vista 2: Customizar preferências
  const customView = document.createElement('div');
  customView.className = 'cc-custom-view';
  customView.hidden = true;

  const essentialRow = createToggleRow(
    'ccOptEssential',
    'Essenciais (sempre ativos)',
    'Necessários para funcionamento básico e registro desta escolha.',
    true,
    true
  );
  const analyticsRow = createToggleRow(
    'ccOptAnalytics',
    'Desempenho e Análise',
    'Ajuda a medir carregamento e melhorar sua experiência.',
    saved ? saved.analytics : true,
    false
  );
  const marketingRow = createToggleRow(
    'ccOptMarketing',
    'Marketing e Anúncios',
    'Permite mensurar campanhas de divulgação (Meta Pixel).',
    saved ? saved.marketing : true,
    false
  );

  const customActions = document.createElement('div');
  customActions.className = 'cc-actions cc-actions-custom';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'cc-btn-outline';
  backBtn.id = 'ccBackBtn';
  backBtn.textContent = 'Voltar';

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'cc-btn-solid';
  saveBtn.id = 'ccSaveBtn';
  saveBtn.textContent = 'Salvar';

  customActions.append(backBtn, saveBtn);
  customView.append(essentialRow.row, analyticsRow.row, marketingRow.row, customActions);

  banner.append(head, mainView, customView);

  // Botão flutuante discreto no canto inferior esquerdo para reabrir preferências a qualquer momento
  const reopenBtn = document.createElement('button');
  reopenBtn.type = 'button';
  reopenBtn.id = 'cookieReopenBtn';
  reopenBtn.className = 'cc-reopen-btn';
  reopenBtn.setAttribute('aria-label', 'Gerenciar preferências de cookies');
  reopenBtn.title = 'Preferências de cookies';
  reopenBtn.innerHTML =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a10 10 0 1 0 10 10 4 4 0 0 1-5-5 4 4 0 0 1-5-5"/><circle cx="8.5" cy="8.5" r="1" fill="currentColor"/><circle cx="16" cy="15.5" r="1" fill="currentColor"/><circle cx="12" cy="12" r="1" fill="currentColor"/><circle cx="8.5" cy="15.5" r="1" fill="currentColor"/></svg>';

  const openBanner = (showCustom = false) => {
    const current = getSavedCookiePreferences();
    if (current) {
      analyticsRow.input.checked = current.analytics;
      marketingRow.input.checked = current.marketing;
    }
    mainView.hidden = showCustom;
    customView.hidden = !showCustom;
    banner.hidden = false;
    reopenBtn.hidden = true;
  };

  const closeBanner = () => {
    banner.hidden = true;
    reopenBtn.hidden = false;
  };

  customBtn.addEventListener('click', () => {
    mainView.hidden = true;
    customView.hidden = false;
  });

  backBtn.addEventListener('click', () => {
    customView.hidden = true;
    mainView.hidden = false;
  });

  acceptBtn.addEventListener('click', () => {
    persistPreferences(true, true);
    closeBanner();
  });

  rejectBtn.addEventListener('click', () => {
    persistPreferences(false, false);
    closeBanner();
  });

  saveBtn.addEventListener('click', () => {
    persistPreferences(analyticsRow.input.checked, marketingRow.input.checked);
    closeBanner();
  });

  reopenBtn.addEventListener('click', () => openBanner(true));

  const footerLink = document.getElementById('openCookiePrefsLink');
  footerLink?.addEventListener('click', (e) => {
    e.preventDefault();
    openBanner(true);
  });

  if (saved) {
    banner.hidden = true;
    reopenBtn.hidden = false;
  } else {
    banner.hidden = false;
    reopenBtn.hidden = true;
  }

  document.body.append(banner, reopenBtn);
}
