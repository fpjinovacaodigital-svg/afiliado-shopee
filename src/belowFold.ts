/**
 * Chunk carregado sob demanda (abaixo da dobra) para manter o JS inicial < 3 KB gzip
 */
export function initBelowFoldInteractions(): void {
  // 0. Contador da Oferta Especial (59:33)
  {
    const minEl = document.getElementById('cdMinutes');
    const secEl = document.getElementById('cdSeconds');
    if (minEl && secEl) {
      let remaining = 59 * 60 + 33;
      const tick = () => {
        const m = Math.floor(remaining / 60);
        const s = remaining % 60;
        minEl.textContent = String(m).padStart(2, '0');
        secEl.textContent = String(s).padStart(2, '0');
        remaining = remaining > 0 ? remaining - 1 : 59 * 60 + 33;
      };
      tick();
      window.setInterval(tick, 1000);
    }
  }

  // 1. Simulador Ilustrativo de Comissões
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

      [clicksEl, convEl, ticketEl, rateEl].forEach((el) =>
        el.addEventListener('input', recalc, { passive: true })
      );
      recalc();
    }
  }

  // 2. Carrossel de Depoimentos WhatsApp (9 slides)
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
        const slideWidth = slides[0].getBoundingClientRect().width;
        track.style.transform = `translate3d(-${activeIndex * (slideWidth + 20)}px, 0, 0)`;
        dots.forEach((dot, idx) => {
          dot.classList.toggle('active', idx === Math.min(activeIndex, dots.length - 1));
        });
      };

      prevBtn.addEventListener('click', () => {
        const maxOffset = Math.max(0, slides.length - getVisibleCount());
        activeIndex = activeIndex <= 0 ? maxOffset : activeIndex - 1;
        render();
      });

      nextBtn.addEventListener('click', () => {
        const maxOffset = Math.max(0, slides.length - getVisibleCount());
        activeIndex = activeIndex >= maxOffset ? 0 : activeIndex + 1;
        render();
      });

      dots.forEach((dot) => {
        dot.addEventListener('click', () => {
          activeIndex = Number(dot.dataset.index || 0);
          render();
        });
      });

      window.addEventListener('resize', render, { passive: true });
      render();
    }
  }

  // 3. Pausa animação da faixa horizontal fora da tela para poupar CPU/INP no celular
  {
    const marqueeTrack = document.querySelector('.fat-marquee-track') as HTMLElement | null;
    if (marqueeTrack && 'IntersectionObserver' in window) {
      const obs = new IntersectionObserver(
        (entries) => {
          const visible = entries.some((e) => e.isIntersecting);
          marqueeTrack.style.animationPlayState = visible ? 'running' : 'paused';
        },
        { rootMargin: '120px 0px' }
      );
      obs.observe(marqueeTrack);
    }
  }

  // 4. Acordeão de Dúvidas Frequentes (FAQ)
  {
    const items = Array.from(document.querySelectorAll('.faq-item'));
    items.forEach((item) => {
      const btn = item.querySelector('.faq-question');
      const answer = item.querySelector('.faq-answer') as HTMLElement | null;
      if (!btn || !answer) return;
      btn.addEventListener('click', () => {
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

  // 5. Lightbox Seguro (DOM puro — sem innerHTML dinâmico)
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
        if (!src.startsWith('/assets/')) return;
        titleEl.textContent = 'Resultado Passado / Ilustrativo';
        bodyEl.replaceChildren();

        const img = document.createElement('img');
        img.src = src;
        img.alt = caption || 'Print de resultado passado';
        img.className = 'lightbox-img';
        img.decoding = 'async';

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
        card.addEventListener('click', () => {
          const src = card.getAttribute('data-lightbox') || '';
          const caption = card.getAttribute('data-caption') || '';
          openSafeLightbox(src, caption);
        });
      });

      closeBtn.addEventListener('click', closeModal);
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModal();
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !backdrop.hidden) closeModal();
      });
    }
  }
}
