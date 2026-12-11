import {
  initMetaPixel,
  trackInitiateCheckout,
  trackViewContent,
} from './metaPixel';

export const SITE_CONFIG = {
  COURSE_NAME: 'Shopee Curso',
  PRICE_BRL: 47,
  // Checkout hospedado oficial de reserva até homologação completa do transparente na Cakto
  CHECKOUT_FALLBACK_URL:
    (import.meta.env.VITE_CAKTO_CHECKOUT_URL || '').trim() ||
    'https://pay.cakto.com.br/3e427ix_1370075',
  // Desligado até confirmação de produto, offerId de R$47, escopos e teste controlado
  TRANSPARENT_CHECKOUT_ENABLED:
    import.meta.env.VITE_CAKTO_TRANSPARENT_ENABLED === 'true',
  VSL_IFRAME_URL: '',
};

export function initSiteInteractions(): () => void {
  const cleanups: Array<() => void> = [];
  const on = (
    el: EventTarget | null | undefined,
    evt: string,
    fn: EventListenerOrEventListenerObject
  ) => {
    if (!el) return;
    el.addEventListener(evt, fn);
    cleanups.push(() => el.removeEventListener(evt, fn));
  };

  // 0. Meta Pixel (somente se VITE_META_PIXEL_ID estiver confirmado)
  initMetaPixel();

  // Dispara ViewContent ao visualizar a seção de oferta
  const offerSection = document.getElementById('oferta');
  if (offerSection && 'IntersectionObserver' in window) {
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          trackViewContent();
          obs.disconnect();
        }
      },
      { threshold: 0.25 }
    );
    obs.observe(offerSection);
    cleanups.push(() => obs.disconnect());
  }

  // 1. Player de Vídeo VSL real (carregamento sob demanda preload="none")
  {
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

    if (
      video &&
      frame &&
      stage &&
      bigPlay &&
      playBtn &&
      muteBtn &&
      fullscreenBtn &&
      timeEl &&
      progressWrap &&
      progressFill
    ) {
      const iconPlay = playBtn.querySelector('.icon-play') as HTMLElement | null;
      const iconPause = playBtn.querySelector('.icon-pause') as HTMLElement | null;
      const iconVol = muteBtn.querySelector('.icon-vol') as HTMLElement | null;
      const iconMuted = muteBtn.querySelector('.icon-muted') as HTMLElement | null;
      const speeds = [1, 1.25, 1.5, 2];
      let speedIdx = 0;

      const formatTime = (totalSec: number) => {
        if (!Number.isFinite(totalSec) || totalSec < 0) return '00:00';
        const m = String(Math.floor(totalSec / 60)).padStart(2, '0');
        const s = String(Math.floor(totalSec % 60)).padStart(2, '0');
        return `${m}:${s}`;
      };

      const syncProgress = () => {
        const dur =
          Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 249;
        const cur = video.currentTime || 0;
        const pct = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;
        progressFill.style.width = `${pct}%`;
        progressWrap.setAttribute('aria-valuemax', String(Math.floor(dur)));
        progressWrap.setAttribute('aria-valuenow', String(Math.floor(cur)));
        timeEl.textContent = `${formatTime(cur)} / ${formatTime(dur)}`;
      };

      const syncPlayState = () => {
        const playing = !video.paused && !video.ended;
        if (iconPlay) iconPlay.hidden = playing;
        if (iconPause) iconPause.hidden = !playing;
        bigPlay.hidden = playing;
        if (playing) stage.classList.add('is-started');
      };

      const togglePlay = () => {
        if (video.paused || video.ended) {
          stage.classList.add('is-started');
          if (video.preload === 'none') {
            video.preload = 'auto';
            video.load();
          }
          video.play().catch(() => {});
        } else {
          video.pause();
        }
      };

      on(bigPlay, 'click', (e) => {
        e.stopPropagation();
        togglePlay();
      });
      on(stage, 'click', togglePlay);
      on(playBtn, 'click', togglePlay);
      on(video, 'play', syncPlayState);
      on(video, 'pause', syncPlayState);
      on(video, 'ended', () => {
        stage.classList.remove('is-started');
        syncPlayState();
        syncProgress();
      });
      on(video, 'loadedmetadata', syncProgress);
      on(video, 'timeupdate', syncProgress);

      on(muteBtn, 'click', () => {
        video.muted = !video.muted;
        if (iconVol) iconVol.hidden = video.muted;
        if (iconMuted) iconMuted.hidden = !video.muted;
      });

      on(progressWrap, 'click', (e) => {
        const ev = e as MouseEvent;
        const dur = video.duration;
        if (!Number.isFinite(dur) || dur <= 0) return;
        const rect = progressWrap.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
        video.currentTime = ratio * dur;
        syncProgress();
      });

      on(pipBtn, 'click', () => {
        if (document.pictureInPictureElement) {
          document.exitPictureInPicture?.().catch(() => {});
        } else if (video.requestPictureInPicture) {
          video.requestPictureInPicture().catch(() => {});
        }
      });

      on(settingsBtn, 'click', () => {
        speedIdx = (speedIdx + 1) % speeds.length;
        video.playbackRate = speeds[speedIdx];
        if (settingsBtn) settingsBtn.title = `Velocidade: ${speeds[speedIdx]}x`;
      });

      on(fullscreenBtn, 'click', () => {
        if (!document.fullscreenElement) frame.requestFullscreen?.().catch(() => {});
        else document.exitFullscreen?.().catch(() => {});
      });

      syncPlayState();
      syncProgress();
    }
  }

  // 2. Simulador Interativo Ilustrativo de Comissões
  {
    const clicksEl = document.getElementById('simClicks') as HTMLInputElement | null;
    const convEl = document.getElementById('simConv') as HTMLInputElement | null;
    const ticketEl = document.getElementById('simTicket') as HTMLInputElement | null;
    const rateEl = document.getElementById('simRate') as HTMLInputElement | null;

    if (clicksEl && convEl && ticketEl && rateEl) {
      const clicksVal = document.getElementById('simClicksVal');
      const convVal = document.getElementById('simConvVal');
      const ticketVal = document.getElementById('simTicketVal');
      const rateVal = document.getElementById('simRateVal');
      const monthlyOut = document.getElementById('simMonthlyOut');
      const dailyOut = document.getElementById('simDailyOut');
      const ordersOut = document.getElementById('simOrdersOut');
      const simNote = document.getElementById('simCltCompare');
      const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

      const recalc = () => {
        const clicks = Number(clicksEl.value);
        const conv = Number(convEl.value);
        const ticket = Number(ticketEl.value);
        const rate = Number(rateEl.value);

        const dailyOrders = clicks * (conv / 100);
        const monthlyOrders = Math.round(dailyOrders * 30);
        const dailyCommission = dailyOrders * ticket * (rate / 100);
        const monthlyCommission = dailyCommission * 30;

        if (clicksVal) clicksVal.textContent = `${clicks} cliques/dia`;
        if (convVal) convVal.textContent = `${conv.toFixed(1).replace('.', ',')}%`;
        if (ticketVal) ticketVal.textContent = brl.format(ticket);
        if (rateVal) rateVal.textContent = `${rate}%`;

        if (dailyOut) dailyOut.textContent = brl.format(dailyCommission);
        if (monthlyOut) monthlyOut.textContent = brl.format(monthlyCommission);
        if (ordersOut) ordersOut.textContent = `${monthlyOrders} pedidos`;
        if (simNote) {
          simNote.textContent =
            'Estimativa ilustrativa com base nos valores selecionados acima. Resultados reais variam.';
        }
      };

      [clicksEl, convEl, ticketEl, rateEl].forEach((el) => on(el, 'input', recalc));
      recalc();
    }
  }

  // 3. Carrossel de Depoimentos WhatsApp (9 slides)
  {
    const track = document.getElementById('carouselTrack');
    const prevBtn = document.getElementById('carouselPrev');
    const nextBtn = document.getElementById('carouselNext');
    const dots = Array.from(document.querySelectorAll('.carousel-dot')) as HTMLElement[];

    if (track && prevBtn && nextBtn) {
      const slides = Array.from(track.querySelectorAll('.carousel-slide')) as HTMLElement[];
      let activeIndex = 0;

      const getVisibleCount = () => {
        if (window.innerWidth <= 680) return 1;
        if (window.innerWidth <= 1024) return 2;
        return 4;
      };

      const render = () => {
        if (!slides.length) return;
        const visible = getVisibleCount();
        const maxOffset = Math.max(0, slides.length - visible);
        if (activeIndex > maxOffset) activeIndex = maxOffset;
        const gap = 20;
        const slideWidth = slides[0].getBoundingClientRect().width;
        track.style.transform = `translateX(-${activeIndex * (slideWidth + gap)}px)`;
        dots.forEach((dot, idx) => {
          dot.classList.toggle('active', idx === Math.min(activeIndex, dots.length - 1));
        });
      };

      on(prevBtn, 'click', () => {
        const maxOffset = Math.max(0, slides.length - getVisibleCount());
        activeIndex = activeIndex <= 0 ? maxOffset : activeIndex - 1;
        render();
      });

      on(nextBtn, 'click', () => {
        const maxOffset = Math.max(0, slides.length - getVisibleCount());
        activeIndex = activeIndex >= maxOffset ? 0 : activeIndex + 1;
        render();
      });

      dots.forEach((dot) => {
        on(dot, 'click', () => {
          activeIndex = Number(dot.dataset.index || 0);
          render();
        });
      });

      on(window, 'resize', render);
      render();
    }
  }

  // 4. Acordeão de Dúvidas Frequentes (FAQ)
  {
    const items = Array.from(document.querySelectorAll('.faq-item'));
    items.forEach((item) => {
      const btn = item.querySelector('.faq-question');
      const answer = item.querySelector('.faq-answer') as HTMLElement | null;
      if (!btn || !answer) return;
      on(btn, 'click', () => {
        const isOpen = item.classList.contains('open');
        items.forEach((other) => {
          other.classList.remove('open');
          other.querySelector('.faq-question')?.setAttribute('aria-expanded', 'false');
          const otherAns = other.querySelector('.faq-answer') as HTMLElement | null;
          if (otherAns) otherAns.hidden = true;
        });
        if (!isOpen) {
          item.classList.add('open');
          btn.setAttribute('aria-expanded', 'true');
          answer.hidden = false;
        }
      });
    });
  }

  // 5. Botões de Checkout (direto para checkout hospedado Cakto de reserva, sem modal demo)
  {
    document.querySelectorAll<HTMLAnchorElement | HTMLButtonElement>('[data-checkout-cta]').forEach((cta) => {
      if (cta.tagName === 'A') {
        (cta as HTMLAnchorElement).href = SITE_CONFIG.CHECKOUT_FALLBACK_URL;
        (cta as HTMLAnchorElement).target = '_blank';
        (cta as HTMLAnchorElement).rel = 'noopener noreferrer';
      }
      on(cta, 'click', () => {
        // Nunca dispara Purchase no clique — somente InitiateCheckout
        trackInitiateCheckout();
        if (cta.tagName !== 'A') {
          window.open(SITE_CONFIG.CHECKOUT_FALLBACK_URL, '_blank', 'noopener,noreferrer');
        }
      });
    });
  }

  // 6. Lightbox Seguro (sem innerHTML dinâmico — blindado contra DOM-XSS)
  {
    const backdrop = document.getElementById('modalBackdrop');
    const closeBtn = document.getElementById('modalClose');
    const titleEl = document.getElementById('modalTitle');
    const bodyEl = document.getElementById('modalBody');

    if (backdrop && closeBtn && titleEl && bodyEl) {
      const closeModal = () => {
        backdrop.hidden = true;
        document.body.style.overflow = '';
      };

      const openSafeLightbox = (src: string, caption: string) => {
        // Aceita apenas caminhos locais seguros de /assets/
        if (!src.startsWith('/assets/')) return;
        titleEl.textContent = 'Resultado Passado / Ilustrativo';
        bodyEl.replaceChildren();

        const img = document.createElement('img');
        img.src = src;
        img.alt = caption || 'Print de resultado passado';
        img.className = 'lightbox-img';

        const p = document.createElement('p');
        p.textContent =
          caption ||
          'Resultado passado mostrado apenas como referência. Resultados variam conforme aplicação individual.';

        const note = document.createElement('p');
        note.className = 'lightbox-disclaimer';
        note.textContent =
          'Aviso: resultados mostrados são passados e podem variar de pessoa para pessoa. Não há garantia de ganhos.';

        bodyEl.append(img, p, note);
        backdrop.hidden = false;
        document.body.style.overflow = 'hidden';
      };

      document.querySelectorAll('[data-lightbox]').forEach((card) => {
        on(card, 'click', () => {
          const src = card.getAttribute('data-lightbox') || '';
          const caption = card.getAttribute('data-caption') || '';
          openSafeLightbox(src, caption);
        });
      });

      on(closeBtn, 'click', closeModal);
      on(backdrop, 'click', (e) => {
        if (e.target === backdrop) closeModal();
      });
      on(document, 'keydown', (e) => {
        if ((e as KeyboardEvent).key === 'Escape' && !backdrop.hidden) closeModal();
      });
    }
  }

  return () => {
    cleanups.forEach((fn) => fn());
  };
}
