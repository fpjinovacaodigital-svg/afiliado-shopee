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

// 2. Player de Vídeo VSL com autoplay mudo em segundo plano (pós-LCP) + reinício do 00:00 com som ao clicar
function initHeroVsl(): void {
  const frame = document.getElementById('vslFrame');
  const stage = document.getElementById('vslStage');
  const video = document.getElementById('vslVideo') as HTMLVideoElement | null;
  const bigPlay = document.getElementById('vslBigPlay');
  const soundOverlay = document.getElementById('vslSoundOverlay');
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

  // Estados do player:
  // - userActivated = false + isPreviewing = true -> rodando mudo em segundo plano com card "SEU VÍDEO JÁ COMEÇOU / CLIQUE PARA OUVIR"
  // - userActivated = true -> usuário clicou para ouvir: reinicia de 00:00 com áudio ativo e controles normais
  let userActivated = false;
  let isPreviewing = false;
  let previewScheduled = false;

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

  const syncVolumeState = () => {
    const isMuted = video.muted || video.volume === 0;
    setSvgVisible(iconVol, !isMuted);
    setSvgVisible(iconMuted, isMuted);
    muteBtn.setAttribute('aria-label', isMuted ? 'Ativar som' : 'Silenciar vídeo');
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
    if (isPreviewing && !userActivated) {
      setSvgVisible(iconPlay, true);
      setSvgVisible(iconPause, false);
      playBtn.setAttribute('aria-label', 'Assistir do início com som');
      bigPlay.toggleAttribute('hidden', true);
      soundOverlay?.toggleAttribute('hidden', false);
      stage.classList.add('is-previewing');
      stage.classList.remove('is-started');
    } else if (userActivated) {
      setSvgVisible(iconPlay, !playing);
      setSvgVisible(iconPause, playing);
      playBtn.setAttribute('aria-label', playing ? 'Pausar vídeo' : 'Reproduzir vídeo');
      bigPlay.toggleAttribute('hidden', playing);
      soundOverlay?.toggleAttribute('hidden', true);
      stage.classList.remove('is-previewing');
      stage.classList.add('is-started');
    } else {
      setSvgVisible(iconPlay, true);
      setSvgVisible(iconPause, false);
      playBtn.setAttribute('aria-label', 'Reproduzir vídeo');
      bigPlay.toggleAttribute('hidden', false);
      soundOverlay?.toggleAttribute('hidden', true);
      stage.classList.remove('is-previewing');
    }
    syncVolumeState();
  };

  const ensureVideoSource = () => {
    const src = video.dataset.src;
    if (src && !video.getAttribute('src')) {
      video.src = src;
      video.preload = 'auto';
    }
  };

  // Inicia o vídeo de verdade desde 00:00 com áudio ativado (chamado no clique do usuário)
  const startFromBeginningWithAudio = () => {
    userActivated = true;
    isPreviewing = false;
    stage.classList.remove('is-previewing');
    stage.classList.add('is-started');
    soundOverlay?.toggleAttribute('hidden', true);
    bigPlay.toggleAttribute('hidden', true);
    ensureVideoSource();
    video.loop = false;
    video.muted = false;
    video.volume = 1;
    try {
      video.currentTime = 0;
    } catch {
      // Se metadados ainda estiverem carregando, volta para 00:00 assim que carregar
      video.addEventListener(
        'loadedmetadata',
        () => {
          try {
            video.currentTime = 0;
          } catch {
            // noop
          }
        },
        { once: true }
      );
    }
    syncProgress();
    syncPlayState();
    video
      .play()
      .then(() => {
        syncPlayState();
      })
      .catch(() => {
        syncPlayState();
      });
  };

  // Autoplay silencioso em segundo plano (disparado apenas após o carregamento inicial para proteger LCP)
  const startMutedBackgroundPreview = () => {
    if (userActivated || isPreviewing) return;
    // Respeita modo economia de dados no celular
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (conn?.saveData) return;

    ensureVideoSource();
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video
      .play()
      .then(() => {
        if (userActivated) return;
        isPreviewing = true;
        syncPlayState();
      })
      .catch(() => {
        // Se o navegador bloquear autoplay mudo, mantém capa leve com botão Play
      });
  };

  const scheduleBackgroundPreview = () => {
    if (previewScheduled || userActivated) return;
    previewScheduled = true;

    const triggerWhenVisible = () => {
      if (userActivated) return;
      if ('IntersectionObserver' in window) {
        const obs = new IntersectionObserver(
          (entries) => {
            if (entries.some((e) => e.isIntersecting)) {
              obs.disconnect();
              startMutedBackgroundPreview();
            }
          },
          { threshold: 0.15 }
        );
        obs.observe(frame);
      } else {
        startMutedBackgroundPreview();
      }
    };

    const runAfterPaint = () => {
      // Mantém a capa da mulher visível por 2.6s antes de iniciar o vídeo mudo em segundo plano
      window.setTimeout(triggerWhenVisible, 2600);
    };

    if (document.readyState === 'complete') {
      runAfterPaint();
    } else {
      window.addEventListener('load', runAfterPaint, { once: true });
    }
  };

  const togglePlay = () => {
    if (!userActivated || isPreviewing) {
      startFromBeginningWithAudio();
      return;
    }
    if (video.paused || video.ended) {
      if (video.ended) {
        video.currentTime = 0;
      }
      video.play().then(syncPlayState).catch(() => syncPlayState());
    } else {
      video.pause();
      syncPlayState();
    }
  };

  soundOverlay?.addEventListener('click', (e) => {
    e.stopPropagation();
    startFromBeginningWithAudio();
  });
  bigPlay.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePlay();
  });
  stage.addEventListener('click', togglePlay);
  playBtn.addEventListener('click', togglePlay);

  video.addEventListener('play', syncPlayState);
  video.addEventListener('playing', syncPlayState);
  video.addEventListener('pause', syncPlayState);
  video.addEventListener('volumechange', syncVolumeState);
  video.addEventListener('ended', () => {
    if (!userActivated) return;
    stage.classList.remove('is-started');
    syncPlayState();
    syncProgress();
  });
  video.addEventListener('loadedmetadata', syncProgress);
  video.addEventListener('timeupdate', syncProgress);

  muteBtn.addEventListener('click', () => {
    if (isPreviewing && !userActivated) {
      startFromBeginningWithAudio();
      return;
    }
    video.muted = !video.muted;
    if (!video.muted && video.volume === 0) video.volume = 1;
    syncVolumeState();
  });

  syncPlayState();
  scheduleBackgroundPreview();

  progressWrap.addEventListener('click', (e) => {
    if (isPreviewing && !userActivated) {
      startFromBeginningWithAudio();
      return;
    }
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
    idle(bootDeferred, { timeout: 1800 });
  } else {
    window.setTimeout(bootDeferred, 1200);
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
