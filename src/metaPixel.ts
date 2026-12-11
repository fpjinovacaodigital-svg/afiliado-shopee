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

function getConfiguredPixelId(): string {
  const raw = (import.meta.env.VITE_META_PIXEL_ID || '').trim();
  // Só ativa se for um ID numérico válido confirmado via variável de ambiente
  return /^\d{8,20}$/.test(raw) ? raw : '';
}

let initialized = false;
let viewContentSent = false;

export function initMetaPixel(): boolean {
  const pixelId = getConfiguredPixelId();
  if (!pixelId) return false;
  if (initialized) return true;
  initialized = true;

  if (!window.fbq) {
    const n: NonNullable<Window['fbq']> = function (...args: unknown[]) {
      if (n.callMethod) {
        n.callMethod(...args);
      } else {
        n.queue?.push(args);
      }
    };
    n.push = n;
    n.loaded = true;
    n.version = '2.0';
    n.queue = [];
    window.fbq = n;
    if (!window._fbq) window._fbq = n;

    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://connect.facebook.net/en_US/fbevents.js';
    document.head.appendChild(script);
  }

  window.fbq('init', pixelId);
  window.fbq('track', 'PageView');
  return true;
}

export function trackViewContent(): void {
  if (!initialized || viewContentSent || !window.fbq) return;
  viewContentSent = true;
  window.fbq('track', 'ViewContent', {
    content_name: COURSE_NAME,
    content_type: 'product',
    value: COURSE_PRICE_BRL,
    currency: 'BRL',
  });
}

export function trackInitiateCheckout(): void {
  if (!initialized || !window.fbq) return;
  window.fbq('track', 'InitiateCheckout', {
    content_name: COURSE_NAME,
    content_type: 'product',
    num_items: 1,
    value: COURSE_PRICE_BRL,
    currency: 'BRL',
  });
}

export function trackAddPaymentInfo(paymentMethod: 'pix' | 'credit_card'): void {
  if (!initialized || !window.fbq) return;
  window.fbq('track', 'AddPaymentInfo', {
    content_name: COURSE_NAME,
    payment_method: paymentMethod,
    value: COURSE_PRICE_BRL,
    currency: 'BRL',
  });
}

/**
 * Dispara Purchase SOMENTE após confirmação de pagamento aprovado com ID único da venda,
 * com deduplicação por eventID e proteção via sessionStorage para nunca duplicar.
 */
export function trackApprovedPurchase(orderId: string): void {
  if (!initialized || !window.fbq) return;
  const cleanId = orderId.trim();
  if (!cleanId) return;

  const dedupeKey = `sc_purchase_fired_${cleanId}`;
  try {
    if (window.sessionStorage.getItem(dedupeKey) === '1') return;
    window.sessionStorage.setItem(dedupeKey, '1');
  } catch {
    // Fallback silencioso se sessionStorage estiver bloqueado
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
