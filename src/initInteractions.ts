export const SITE_CONFIG = {
  CHECKOUT_URL: '', // Cole aqui seu link real (Kiwify, Hotmart, Kirvano, etc.)
  VSL_IFRAME_URL: '', // Opcional: se preferir embed externo no lugar do MP4 local
  INITIAL_MINUTES: 59,
  INITIAL_SECONDS: 33,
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

  // 1. Player de Vídeo VSL real (HTML5 MP4)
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

    if (video && frame && stage && bigPlay && playBtn && muteBtn && fullscreenBtn && timeEl && progressWrap && progressFill) {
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
        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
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
        if (SITE_CONFIG.VSL_IFRAME_URL && !stage.querySelector('iframe')) {
          stage.innerHTML = `<iframe src="${SITE_CONFIG.VSL_IFRAME_URL}" style="width:100%;height:100%;border:0;" allow="autoplay; fullscreen" allowfullscreen></iframe>`;
          return;
        }
        if (video.paused || video.ended) {
          stage.classList.add('is-started');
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

  // 2. Simulador Interativo do Programa Afiliado Shopee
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
      const cltCompare = document.getElementById('simCltCompare');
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
        const cltRatio = (monthlyCommission / 1518).toFixed(1).replace('.', ',');

        if (clicksVal) clicksVal.textContent = `${clicks} cliques/dia`;
        if (convVal) convVal.textContent = `${conv.toFixed(1).replace('.', ',')}%`;
        if (ticketVal) ticketVal.textContent = brl.format(ticket);
        if (rateVal) rateVal.textContent = `${rate}%`;

        if (dailyOut) dailyOut.textContent = brl.format(dailyCommission);
        if (monthlyOut) monthlyOut.textContent = brl.format(monthlyCommission);
        if (ordersOut) ordersOut.textContent = `${monthlyOrders} pedidos`;
        if (cltCompare) {
          cltCompare.textContent =
            monthlyCommission >= 1518
              ? `Equivale a ${cltRatio}x um salário mínimo CLT trabalhando de casa`
              : 'Ótima renda extra inicial para pagar contas e evoluir mês a mês';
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

  // 4. Contador Regressivo da Oferta
  {
    const minEl = document.getElementById('cdMinutes');
    const secEl = document.getElementById('cdSeconds');
    if (minEl && secEl) {
      let remaining = SITE_CONFIG.INITIAL_MINUTES * 60 + SITE_CONFIG.INITIAL_SECONDS;
      const renderCountdown = () => {
        minEl.textContent = String(Math.floor(remaining / 60)).padStart(2, '0');
        secEl.textContent = String(remaining % 60).padStart(2, '0');
      };
      renderCountdown();
      const id = window.setInterval(() => {
        remaining = remaining > 0 ? remaining - 1 : SITE_CONFIG.INITIAL_MINUTES * 60 + SITE_CONFIG.INITIAL_SECONDS;
        renderCountdown();
      }, 1000);
      cleanups.push(() => window.clearInterval(id));
    }
  }

  // 5. Acordeão de Dúvidas Frequentes (FAQ)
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

  // 6. Modal de Checkout, Lightbox de Faturamentos/Painéis e Links Institucionais
  {
    const backdrop = document.getElementById('modalBackdrop');
    const closeBtn = document.getElementById('modalClose');
    const titleEl = document.getElementById('modalTitle');
    const bodyEl = document.getElementById('modalBody');
    const openCheckoutBtn = document.getElementById('openCheckoutBtn');

    if (backdrop && closeBtn && titleEl && bodyEl) {
      const openModal = (title: string, html: string) => {
        titleEl.textContent = title;
        bodyEl.innerHTML = html;
        backdrop.hidden = false;
        document.body.style.overflow = 'hidden';
      };

      const closeModal = () => {
        backdrop.hidden = true;
        document.body.style.overflow = '';
      };

      document.querySelectorAll('[data-lightbox]').forEach((card) => {
        on(card, 'click', () => {
          const src = card.getAttribute('data-lightbox') || '';
          const caption = card.getAttribute('data-caption') || '';
          openModal(
            'Resultado Real na Shopee',
            `<img src="${src}" alt="${caption}" class="lightbox-img" /><p>${caption}</p>`
          );
        });
      });

      on(openCheckoutBtn, 'click', () => {
        if (SITE_CONFIG.CHECKOUT_URL) {
          window.open(SITE_CONFIG.CHECKOUT_URL, '_blank', 'noopener');
          return;
        }

        openModal(
          'Garantir Acesso: Afiliado Shopee + 3 Bônus',
          `
            <div class="checkout-summary">
              <span>20 Aulas + 3 Bônus Exclusivos + Garantia 7 dias</span>
              <strong>R$ 97,00</strong>
            </div>
            <p>Preencha abaixo para simular sua inscrição (ou configure seu link de pagamento real em <code>SITE_CONFIG.CHECKOUT_URL</code> em <code>src/initInteractions.ts</code>).</p>
            <form class="checkout-form" id="simCheckoutForm">
              <input type="text" required placeholder="Seu nome completo" />
              <input type="email" required placeholder="Seu melhor e-mail" />
              <input type="tel" required placeholder="WhatsApp com DDD" />
              <button type="submit" class="cta-btn" style="width:100%;margin-top:6px;">CONCLUIR INSCRIÇÃO COM BÔNUS</button>
            </form>
          `
        );

        const form = document.getElementById('simCheckoutForm');
        form?.addEventListener('submit', (e) => {
          e.preventDefault();
          bodyEl.innerHTML = `
            <p style="font-size:15px;color:#FFFFFF;margin-bottom:10px;"><strong>Inscrição registrada com sucesso!</strong></p>
            <p>Este é um checkout demonstrativo local. Para receber pagamentos reais via PIX ou cartão, cole seu link em <code>SITE_CONFIG.CHECKOUT_URL</code> dentro de <code>src/initInteractions.ts</code>.</p>
          `;
        });
      });

      const legalContent: Record<string, { title: string; body: string }> = {
        termos: {
          title: 'Termos de Uso',
          body: '<p>Ao adquirir o treinamento Afiliado Shopee, você recebe acesso pessoal e intransferível às 20 aulas e bônus, com garantia legal de 7 dias conforme o Art. 49 do Código de Defesa do Consumidor.</p>',
        },
        privacidade: {
          title: 'Políticas de Privacidade',
          body: '<p>Seus dados são utilizados exclusivamente para liberação de acesso à área de membros, envio dos bônus e suporte ao aluno, em total conformidade com a LGPD.</p>',
        },
        contato: {
          title: 'Contato e Suporte',
          body: '<p>Precisa de ajuda com sua inscrição ou acesso? Nossa equipe atende de segunda a sexta, das 09h às 18h pelo grupo de suporte ou e-mail oficial.</p>',
        },
      };

      document.querySelectorAll('[data-modal]').forEach((link) => {
        on(link, 'click', (e) => {
          e.preventDefault();
          const key = link.getAttribute('data-modal') || '';
          if (legalContent[key]) openModal(legalContent[key].title, legalContent[key].body);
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

  // 7. Notificação Discreta de Prova Social
  {
    const toast = document.getElementById('socialToast');
    const avatar = document.getElementById('spAvatar');
    const nameEl = document.getElementById('spName');
    const actionEl = document.getElementById('spAction');
    const closeBtn = document.getElementById('spClose');

    if (toast && avatar && nameEl && actionEl && closeBtn) {
      const events = [
        { ini: 'M', name: 'Mariana C. (São Paulo, SP)', action: 'garantiu acesso com os 3 bônus há 2 min' },
        { ini: 'J', name: 'Juliana M. (Belo Horizonte, MG)', action: 'entrou no treinamento via PIX há 5 min' },
        { ini: 'P', name: 'Patrícia O. (Curitiba, PR)', action: 'desbloqueou o acesso imediato há 7 min' },
        { ini: 'F', name: 'Fernanda R. (Salvador, BA)', action: 'garantiu uma das vagas promocionais há 9 min' },
      ];

      let dismissed = false;
      let i = 0;
      let hideTimer: number | undefined;
      let intervalId: number | undefined;

      on(closeBtn, 'click', () => {
        dismissed = true;
        toast.hidden = true;
      });

      const showNext = () => {
        if (dismissed) return;
        const item = events[i % events.length];
        i += 1;
        avatar.textContent = item.ini;
        nameEl.textContent = item.name;
        actionEl.textContent = item.action;
        toast.hidden = false;
        hideTimer = window.setTimeout(() => {
          if (!dismissed) toast.hidden = true;
        }, 5500);
      };

      const startTimer = window.setTimeout(() => {
        showNext();
        intervalId = window.setInterval(showNext, 18000);
      }, 6000);

      cleanups.push(() => {
        window.clearTimeout(startTimer);
        if (hideTimer) window.clearTimeout(hideTimer);
        if (intervalId) window.clearInterval(intervalId);
      });
    }
  }

  return () => {
    cleanups.forEach((fn) => fn());
  };
}
