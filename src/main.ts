import './styles.css';
import {
  initMetaPixelDeferred,
  trackInitiateCheckout,
  trackViewContent,
} from './metaPixel';

export const SITE_CONFIG = {
  COURSE_NAME: 'Shopee Curso',
  PRICE_BRL: 47,
  CHECKOUT_URL:
    (import.meta.env.VITE_CAKTO_CHECKOUT_URL || '').trim() ||
    'https://pay.cakto.com.br/3e427ix_1370075',
};

// 1. Ativa Google Fonts de forma não bloqueante (compatível com CSP strict)
function activateNonBlockingFonts(): void {
  const link = document.getElementById('gfonts') as HTMLLinkElement | null;
  if (link && link.media !== 'all') {
    link.media = 'all';
  }
}

// 2. Player de Vídeo VSL sob demanda (0 bytes de vídeo baixados até clicar no Play)
function initHeroVsl(): void {
  const frame = document.getElementById('vslFrame');
  const stage = document.getElementById('vslStage');
  const video = document.getElementById('vslVideo') as HTMLVideoElement | null;
  const bigPlay = document.getElementById('vslBigPlay');
  const playBtn = document.getElementById('vcPlayBtn');
  const muteBtn = document.getElementById('vcMuteBtn');
  const pipBtn = document.getElementById('vcPipBtn');
  const settingsBtn = document.getElementById('vcSettingsBtn');
  const fullscreenBtn = document.getElementById('vcFullscreenBtn');
  const timeEl = document.getElementById('vcTime');
  const progressWrap = document.getElementById('vslProgressWrap');
  const progressFill = document.getElementById('vslProgressFill');
  if (!video || !frame || !stage || !bigPlay || !playBtn || !muteBtn || !fullscreenBtn || !timeEl || !progressWrap || !progressFill) {
    return;
  }

  const iconPlay = playBtn.querySelector('.icon-play');
  const iconPause = playBtn.querySelector('.icon-pause');
  const iconVol = muteBtn.querySelector('.icon-vol');
  const iconMuted = muteBtn.querySelector('.icon-muted');
  const speeds = [1, 1.25, 1.5, 2];
  let speedIdx = 0;

  const setSvgVisible = (el: Element | null, visible: boolean) => {
    if (!el) return;
    el.toggleAttribute('hidden', !visible);
  };

  const formatTime = (totalSec: number) => {
    if (!Number.isFinite(totalSec) || totalSec < 0) return '00:00';
    const m = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const s = String(Math.floor(totalSec % 60)).padStart(2, '0');
    return `${m}:${s}`;
  };

  const syncProgress = () => {
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 249;
    const cur = video.currentTime || 0;
    const pct = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;
    progressFill.style.width = `${pct}%`;
    progressWrap.setAttribute('aria-valuemax', String(Math.floor(dur)));
    progressWrap.setAttribute('aria-valuenow', String(Math.floor(cur)));
    timeEl.textContent = `${formatTime(cur)} / ${formatTime(dur)}`;
  };

  const syncPlayState = () => {
    const playing = !video.paused && !video.ended;
    setSvgVisible(iconPlay, !playing);
    setSvgVisible(iconPause, playing);
    playBtn.setAttribute('aria-label', playing ? 'Pausar vídeo' : 'Reproduzir vídeo');
    bigPlay.toggleAttribute('hidden', playing);
    if (playing) stage.classList.add('is-started');
  };

  const ensureVideoSource = () => {
    const src = video.dataset.src;
    if (src && !video.getAttribute('src')) {
      video.setAttribute('src', src);
      video.preload = 'auto';
      video.load();
    }
  };

  const togglePlay = () => {
    if (video.paused || video.ended) {
      stage.classList.add('is-started');
      ensureVideoSource();
      video.play().then(syncPlayState).catch(() => {
        syncPlayState();
      });
    } else {
      video.pause();
      syncPlayState();
    }
  };

  bigPlay.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePlay();
  });
  stage.addEventListener('click', togglePlay);
  playBtn.addEventListener('click', togglePlay);

  video.addEventListener('play', syncPlayState);
  video.addEventListener('playing', syncPlayState);
  video.addEventListener('pause', syncPlayState);
  video.addEventListener('ended', () => {
    stage.classList.remove('is-started');
    syncPlayState();
    syncProgress();
  });
  video.addEventListener('loadedmetadata', syncProgress);
  video.addEventListener('timeupdate', syncProgress);

  muteBtn.addEventListener('click', () => {
    video.muted = !video.muted;
    setSvgVisible(iconVol, !video.muted);
    setSvgVisible(iconMuted, video.muted);
    muteBtn.setAttribute('aria-label', video.muted ? 'Ativar som' : 'Silenciar vídeo');
  });

  syncPlayState();

  progressWrap.addEventListener('click', (e) => {
    const dur = video.duration;
    if (!Number.isFinite(dur) || dur <= 0) return;
    const rect = progressWrap.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    video.currentTime = ratio * dur;
    syncProgress();
  });

  pipBtn?.addEventListener('click', () => {
    if (document.pictureInPictureElement) {
      document.exitPictureInPicture?.().catch(() => {});
    } else if (video.requestPictureInPicture) {
      video.requestPictureInPicture().catch(() => {});
    }
  });

  settingsBtn?.addEventListener('click', () => {
    speedIdx = (speedIdx + 1) % speeds.length;
    video.playbackRate = speeds[speedIdx];
    settingsBtn.title = `Velocidade: ${speeds[speedIdx]}x`;
  });

  fullscreenBtn.addEventListener('click', () => {
    if (!document.fullscreenElement) frame.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  });
}

// 3. CTAs apontando direto para o checkout hospedado (preservando UTMs e disparando InitiateCheckout)
function buildCheckoutUrlWithUtms(baseUrl: string): string {
  try {
    const dest = new URL(baseUrl);
    const currentParams = new URLSearchParams(window.location.search);
    const allowedKeys = [
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'utm_content',
      'utm_term',
      'src',
      'sck',
    ];
    for (const key of allowedKeys) {
      const val = currentParams.get(key);
      if (val && !dest.searchParams.has(key)) {
        dest.searchParams.set(key, val);
      }
    }
    return dest.toString();
  } catch {
    return baseUrl;
  }
}

function initCheckoutCtas(): void {
  const checkoutHref = buildCheckoutUrlWithUtms(SITE_CONFIG.CHECKOUT_URL);
  document.querySelectorAll<HTMLAnchorElement>('[data-checkout-cta]').forEach((cta) => {
    cta.href = checkoutHref;
    cta.addEventListener('click', () => {
      trackInitiateCheckout();
    });
  });
}

// 4. Carrega interações abaixo da dobra sob demanda (code-splitting)
let belowFoldLoaded = false;
function loadBelowFold(): void {
  if (belowFoldLoaded) return;
  belowFoldLoaded = true;
  import('./belowFold').then((mod) => mod.initBelowFoldInteractions()).catch(() => {});
}

function scheduleBelowFoldAndTracking(): void {
  const onFirstScrollOrTouch = () => {
    loadBelowFold();
    window.removeEventListener('scroll', onFirstScrollOrTouch);
    window.removeEventListener('pointerdown', onFirstScrollOrTouch);
  };
  window.addEventListener('scroll', onFirstScrollOrTouch, { passive: true, once: true });
  window.addEventListener('pointerdown', onFirstScrollOrTouch, { passive: true, once: true });

  // Carrega em idle ou após load sem bloquear FCP/LCP
  const bootDeferred = () => {
    loadBelowFold();
    initMetaPixelDeferred();
  };
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void })
    .requestIdleCallback;
  if (idle) {
    idle(bootDeferred, { timeout: 1500 });
  } else {
    window.setTimeout(bootDeferred, 800);
  }
  window.addEventListener('load', bootDeferred, { once: true });

  // ViewContent quando a oferta entrar na tela
  const offer = document.getElementById('oferta');
  if (offer && 'IntersectionObserver' in window) {
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          trackViewContent();
          obs.disconnect();
        }
      },
      { threshold: 0.2 }
    );
    obs.observe(offer);
  }
}

activateNonBlockingFonts();
initHeroVsl();
initCheckoutCtas();
scheduleBelowFoldAndTracking();
