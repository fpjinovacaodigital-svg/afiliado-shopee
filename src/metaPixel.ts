declare global {
  interface Window {
    fbq?: ((...args: unknown[]) => void) & {
      callMethod?: (...args: unknown[]) => void;
      queue?: unknown[][];
      loaded?: boolean;
      version?: string;
      push?: (...args: unknown[]) => void;
    };
    _fbq?: unknown;
  }
}

const COURSE_PRICE_BRL = 47;
const COURSE_NAME = 'Shopee Curso';
const OWNER_PIXEL_ID = '1562187709080380';

export type TrackedPaymentMethod =
  | 'pix'
  | 'credit_card'
  | 'smart_installment'
  | 'two_cards'
  | 'card_and_pix';

function getConfiguredPixelId(): string {
  const raw = (import.meta.env.VITE_META_PIXEL_ID || '').trim();
  // Mantém estritamente o Pixel do dono (1562187709080380)
  if (raw === OWNER_PIXEL_ID) return OWNER_PIXEL_ID;
  return OWNER_PIXEL_ID;
}

let initialized = false;
let viewContentSent = false;
let marketingConsentRevoked = false;

function readInitialMarketingRevoked(): boolean {
  try {
    const raw = window.localStorage.getItem('sc_cookie_consent_v1');
    if (raw) {
      const parsed = JSON.parse(raw) as { marketing?: boolean };
      if (parsed.marketing === false) return true;
    }
  } catch {
    // ignore storage restriction
  }
  return false;
}

export function applyMarketingConsent(allowed: boolean): void {
  marketingConsentRevoked = !allowed;
  if (!allowed) {
    if (window.fbq) {
      window.fbq('consent', 'revoke');
    }
    return;
  }
  if (window.fbq) {
    window.fbq('consent', 'grant');
  }
  if (!initialized) {
    initMetaPixelDeferred();
  }
}

export function initMetaPixelDeferred(): boolean {
  if (marketingConsentRevoked || readInitialMarketingRevoked()) {
    marketingConsentRevoked = true;
    return false;
  }
  const pixelId = getConfiguredPixelId();
  if (!pixelId) return false;
  if (initialized) return true;
  initialized = true;

  if (!window.fbq) {
    const n: NonNullable<Window['fbq']> = function (...args: unknown[]) {
      if (n.callMethod) n.callMethod(...args);
      else n.queue?.push(args);
    };
    n.push = n;
    n.loaded = true;
    n.version = '2.0';
    n.queue = [];
    window.fbq = n;
    if (!window._fbq) window._fbq = n;

    const script = document.createElement('script');
    script.async = true;
    script.defer = true;
    script.src = 'https://connect.facebook.net/en_US/fbevents.js';
    document.head.appendChild(script);
  }

  window.fbq('consent', 'grant');
  window.fbq('init', pixelId);
  window.fbq('track', 'PageView');
  return true;
}

export function trackViewContent(): void {
  if (!initMetaPixelDeferred() || viewContentSent || !window.fbq) return;
  viewContentSent = true;
  window.fbq('track', 'ViewContent', {
    content_name: COURSE_NAME,
    content_type: 'product',
    value: COURSE_PRICE_BRL,
    currency: 'BRL',
  });
}

export function trackInitiateCheckout(): void {
  if (!initMetaPixelDeferred() || !window.fbq) return;
  window.fbq('track', 'InitiateCheckout', {
    content_name: COURSE_NAME,
    content_type: 'product',
    num_items: 1,
    value: COURSE_PRICE_BRL,
    currency: 'BRL',
  });
}

export function trackAddPaymentInfo(paymentMethod: TrackedPaymentMethod): void {
  if (!initMetaPixelDeferred() || !window.fbq) return;
  window.fbq('track', 'AddPaymentInfo', {
    content_name: COURSE_NAME,
    payment_method: paymentMethod,
    value: COURSE_PRICE_BRL,
    currency: 'BRL',
  });
}

/**
 * Dispara Purchase SOMENTE após venda completa aprovada (nunca no clique, nunca em aprovação parcial).
 * Deduplicado por orderId único do pedido principal.
 */
export function trackApprovedPurchase(orderId: string): void {
  if (!initMetaPixelDeferred() || !window.fbq) return;
  const cleanId = orderId.trim();
  if (!cleanId) return;

  const dedupeKey = `sc_purchase_fired_${cleanId}`;
  try {
    if (window.sessionStorage.getItem(dedupeKey) === '1') return;
    window.sessionStorage.setItem(dedupeKey, '1');
  } catch {
    // ignore storage restriction
  }

  window.fbq(
    'track',
    'Purchase',
    {
      content_name: COURSE_NAME,
      content_type: 'product',
      num_items: 1,
      value: COURSE_PRICE_BRL,
      currency: 'BRL',
    },
    { eventID: `purchase_${cleanId}` }
  );
}
