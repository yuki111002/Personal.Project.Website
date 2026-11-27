(() => {
  'use strict';

  if (document.getElementById('igbobolo-chatbot-root')) return;

  const STORAGE_KEY = 'igbobolo_chat_history_v1';
  const MAX_STORED_TURNS = 20;
  const RESERVATION_URL = 'Services.html#reservation-section';
  const WELCOME_TEXT =
    'Welcome to Mt. Igbobolo Sanctuary. Ask me to check open dates for your visit, or learn about our spring-fed Pool Oasis, mountain trails, and outdoor gathering spaces.';

  const QUICK_PROMPTS = [
    'Check weekend availability',
    'Pool & day tour rates',
    'Overnight stay packages',
  ];

  const state = {
    isOpen: false,
    isLoading: false,
    history: loadHistory(),
    lastFailedMessage: null,
  };

  function loadHistory() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter(
          (item) =>
            item &&
            (item.role === 'user' || item.role === 'model') &&
            typeof item.text === 'string' &&
            item.text.trim().length > 0
        )
        .slice(-MAX_STORED_TURNS);
    } catch {
      return [];
    }
  }

  function saveHistory() {
    try {
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(state.history.slice(-MAX_STORED_TURNS))
      );
    } catch {
      // Ignore storage errors.
    }
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatAssistantHtml(rawText) {
    const escaped = escapeHtml(rawText.trim());
    let html = escaped.replace(
      /\*\*(.+?)\*\*/g,
      '<strong class="font-semibold text-[#022c22]">$1</strong>'
    );
    html = html.replace(
      /(Services\.html(?:#reservation-section)?)/gi,
      '<a href="Services.html#reservation-section" class="underline decoration-[#34d399] underline-offset-2 font-medium text-[#064e3b] hover:text-[#1e56a0] transition-colors">Services.html#reservation-section</a>'
    );
    const lines = html.split(/\r?\n/);
    return lines
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return '<div class="h-2"></div>';
        if (/^[-*]\s+/.test(trimmed)) {
          return `<div class="flex items-start gap-2 pl-1"><span class="text-[#34d399] font-bold leading-5" aria-hidden="true">&bull;</span><span>${trimmed.replace(/^[-*]\s+/, '')}</span></div>`;
        }
        return `<p>${trimmed}</p>`;
      })
      .join('');
  }

  function shouldShowReservationCta(replyText) {
    const text = replyText.toLowerCase();
    if (text.includes('services.html')) return true;

    const hasAvailabilitySignal =
      /\b(available|is open|are open|currently open|dates are open|free on|no bookings|no upcoming bookings|ready to book|welcome to reserve)\b/i.test(
        replyText
      );
    const isPrimarilyUnavailable =
      /\b(not available|unavailable|already booked|conflict|booked from)\b/i.test(text) &&
      !/\b(is open|are open|still open|other dates|available on|following weekend|instead)\b/i.test(
        text
      );

    return hasAvailabilitySignal && !isPrimarilyUnavailable;
  }

  function injectStyles() {
    if (document.getElementById('igbobolo-chatbot-styles')) return;
    const style = document.createElement('style');
    style.id = 'igbobolo-chatbot-styles';
    style.textContent = `
      #igbobolo-chatbot-root {
        font-family: 'Inter', system-ui, -apple-system, sans-serif;
        right: 16px;
        bottom: calc(16px + env(safe-area-inset-bottom));
      }
      @media (min-width: 640px) {
        #igbobolo-chatbot-root {
          right: 24px;
          bottom: 24px;
        }
      }
      #igbobolo-chatbot-root button,
      #igbobolo-chatbot-root a[href] {
        cursor: pointer;
      }
      #igbobolo-chatbot-root .igb-serif {
        font-family: 'Playfair Display', Georgia, serif;
      }
      #igbobolo-chatbot-root #igb-chat-panel {
        position: absolute;
        bottom: 4.25rem;
        right: 0;
        transform-origin: bottom right;
        transition: opacity 220ms cubic-bezier(0.22, 1, 0.36, 1),
                    transform 220ms cubic-bezier(0.22, 1, 0.36, 1),
                    visibility 220ms;
      }
      #igbobolo-chatbot-root #igb-chat-toggle {
        transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1),
                    background-color 200ms ease,
                    box-shadow 200ms ease;
      }
      #igbobolo-chatbot-root #igb-chat-panel[data-open="false"] {
        opacity: 0;
        transform: translateY(12px) scale(0.96);
        visibility: hidden;
        pointer-events: none;
      }
      #igbobolo-chatbot-root #igb-chat-panel[data-open="true"] {
        opacity: 1;
        transform: translateY(0) scale(1);
        visibility: visible;
        pointer-events: auto;
      }
      #igbobolo-chatbot-root #igb-chat-messages::-webkit-scrollbar {
        width: 6px;
      }
      #igbobolo-chatbot-root #igb-chat-messages::-webkit-scrollbar-track {
        background: transparent;
      }
      #igbobolo-chatbot-root #igb-chat-messages::-webkit-scrollbar-thumb {
        background: rgba(6, 78, 59, 0.2);
        border-radius: 9999px;
      }
      #igbobolo-chatbot-root .igb-dot {
        width: 7px;
        height: 7px;
        border-radius: 9999px;
        background-color: #064e3b;
        display: inline-block;
        animation: igbDotPulse 1.2s infinite ease-in-out;
      }
      #igbobolo-chatbot-root .igb-dot:nth-child(2) {
        animation-delay: 0.16s;
      }
      #igbobolo-chatbot-root .igb-dot:nth-child(3) {
        animation-delay: 0.32s;
      }
      @keyframes igbDotPulse {
        0%, 80%, 100% {
          opacity: 0.3;
          transform: translateY(0);
        }
        40% {
          opacity: 1;
          transform: translateY(-4px);
        }
      }
      #igbobolo-chatbot-root button:focus-visible,
      #igbobolo-chatbot-root a:focus-visible,
      #igbobolo-chatbot-root input:focus-visible {
        outline: 2px solid #34d399;
        outline-offset: 2px;
      }
      @media (prefers-reduced-motion: reduce) {
        #igbobolo-chatbot-root #igb-chat-panel,
        #igbobolo-chatbot-root #igb-chat-toggle {
          transition: none !important;
        }
        #igbobolo-chatbot-root .igb-dot {
          animation: none !important;
          opacity: 0.75;
        }
      }
    `;
    document.head.appendChild(style);
  }

  function buildWidget() {
    injectStyles();

    const root = document.createElement('div');
    root.id = 'igbobolo-chatbot-root';
    root.className = 'fixed z-50 flex flex-col items-end pointer-events-none';

    root.innerHTML = `
      <section
        id="igb-chat-panel"
        data-open="false"
        role="dialog"
        aria-label="Igbobolo Sanctuary Availability Assistant"
        aria-hidden="true"
        class="w-[calc(100vw-2rem)] sm:w-[390px] max-w-[390px] max-h-[min(560px,calc(100dvh-6.25rem))] bg-[#f8faf9] rounded-[1.5rem] shadow-2xl border border-[#022c22]/15 flex flex-col overflow-hidden"
      >
        <header
          class="px-4 py-3.5 text-white flex items-center justify-between gap-3 shrink-0"
          style="background: linear-gradient(135deg, #022c22 0%, #064e3b 100%);"
        >
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-10 h-10 rounded-full bg-white/10 border border-white/15 flex items-center justify-center shrink-0">
              <svg class="w-5 h-5 text-[#34d399]" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 20h18L13.5 6.5a1.7 1.7 0 0 0-3 0L3 20z"></path>
                <path d="M9.5 14l2.5 2 3-3.5"></path>
              </svg>
            </div>
            <div class="min-w-0">
              <h2 class="igb-serif text-base sm:text-lg font-semibold leading-tight text-white truncate">
                Igbobolo Concierge
              </h2>
              <p class="text-xs text-emerald-100 mt-0.5">
                Live date &amp; sanctuary guide
              </p>
            </div>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button
              type="button"
              id="igb-chat-reset"
              class="w-9 h-9 rounded-full text-emerald-100 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors"
              aria-label="Start new conversation"
              title="New conversation"
            >
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 12a9 9 0 1 0 3-6.7L3 8"></path>
                <path d="M3 3v5h5"></path>
              </svg>
            </button>
            <button
              type="button"
              id="igb-chat-close"
              class="w-9 h-9 rounded-full text-emerald-100 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors"
              aria-label="Close availability assistant"
            >
              <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M18 6L6 18M6 6l12 12"></path>
              </svg>
            </button>
          </div>
        </header>

        <div
          id="igb-chat-messages"
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          class="flex-1 overflow-y-auto px-4 py-4 space-y-3.5 text-sm text-gray-800"
        ></div>
        <form id="igb-chat-form" class="bg-white border-t border-[#064e3b]/10 p-3 shrink-0" novalidate>
          <div class="flex items-center gap-2">
            <label for="igb-chat-input" class="sr-only">Ask about dates or sanctuary experiences</label>
            <input
              id="igb-chat-input"
              type="text"
              maxlength="1500"
              autocomplete="off"
              placeholder="Ask about dates, pool, or trails..."
              class="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-[#f8faf9] border border-gray-300 text-gray-800 text-base sm:text-sm placeholder:text-gray-500 focus:outline-none focus:border-[#064e3b] focus:bg-white transition-colors"
            />
            <button
              type="submit"
              id="igb-chat-submit"
              class="w-11 h-11 rounded-xl bg-[#064e3b] hover:bg-[#1e56a0] text-white flex items-center justify-center shrink-0 shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              aria-label="Send message"
            >
              <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M22 2L11 13"></path>
                <path d="M22 2l-7 20-4-9-9-4 20-7z"></path>
              </svg>
            </button>
          </div>
          <p class="text-[11px] text-gray-600 mt-1.5 px-1 flex items-center justify-between gap-2">
            <span>Checked live against confirmed bookings</span>
            <a href="${RESERVATION_URL}" class="text-[#064e3b] hover:text-[#1e56a0] font-medium transition-colors">Book now</a>
          </p>
        </form>
      </section>

      <button
        type="button"
        id="igb-chat-toggle"
        aria-label="Open availability assistant"
        aria-expanded="false"
        aria-controls="igb-chat-panel"
        class="pointer-events-auto relative w-14 h-14 rounded-full bg-[#064e3b] hover:bg-[#1e56a0] text-white shadow-xl border border-[#34d399]/30 flex items-center justify-center hover:-translate-y-0.5 active:scale-95"
      >
        <span class="igb-icon-open flex items-center justify-center">
          <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path>
          </svg>
        </span>
        <span class="igb-icon-close hidden items-center justify-center">
          <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M18 6L6 18M6 6l12 12"></path>
          </svg>
        </span>
      </button>
    `;

    document.body.appendChild(root);

    const panel = document.getElementById('igb-chat-panel');
    const toggleBtn = document.getElementById('igb-chat-toggle');
    const closeBtn = document.getElementById('igb-chat-close');
    const resetBtn = document.getElementById('igb-chat-reset');
    const messagesEl = document.getElementById('igb-chat-messages');
    const form = document.getElementById('igb-chat-form');
    const input = document.getElementById('igb-chat-input');
    const submitBtn = document.getElementById('igb-chat-submit');
    const openIcon = toggleBtn.querySelector('.igb-icon-open');
    const closeIcon = toggleBtn.querySelector('.igb-icon-close');

    function scrollToBottom() {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }

    function setOpen(nextOpen) {
      state.isOpen = nextOpen;
      panel.setAttribute('data-open', nextOpen ? 'true' : 'false');
      panel.setAttribute('aria-hidden', nextOpen ? 'false' : 'true');
      toggleBtn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
      toggleBtn.setAttribute(
        'aria-label',
        nextOpen ? 'Close availability assistant' : 'Open availability assistant'
      );
      document.body.dataset.igbChatOpen = nextOpen ? 'true' : 'false';
      window.dispatchEvent(new CustomEvent('igb-chat-toggle', { detail: { isOpen: nextOpen } }));

      if (nextOpen) {
        openIcon.classList.add('hidden');
        closeIcon.classList.remove('hidden');
        closeIcon.classList.add('flex');
        scrollToBottom();
        setTimeout(() => {
          input.focus();
        }, 60);
      } else {
        closeIcon.classList.add('hidden');
        closeIcon.classList.remove('flex');
        openIcon.classList.remove('hidden');
      }
    }

    function createAssistantBubble(text, options = {}) {
      const wrapper = document.createElement('div');
      wrapper.className = 'flex flex-col items-start gap-2 max-w-[90%]';

      const bubble = document.createElement('div');
      bubble.className =
        'bg-white border border-[#064e3b]/10 text-gray-800 px-3.5 py-2.5 rounded-2xl rounded-bl-sm shadow-sm leading-relaxed space-y-1';
      bubble.innerHTML = formatAssistantHtml(text);
      wrapper.appendChild(bubble);

      if (options.showCta) {
        const cta = document.createElement('a');
        cta.href = RESERVATION_URL;
        cta.className =
          'inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-[#064e3b] hover:bg-[#1e56a0] text-white text-xs font-semibold tracking-wide shadow-sm transition-colors';
        cta.innerHTML = `
          <span>Reserve on Services Page</span>
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M5 12h14"></path>
            <path d="M12 5l7 7-7 7"></path>
          </svg>
        `;
        wrapper.appendChild(cta);
      }

      return wrapper;
    }

    function createUserBubble(text) {
      const wrapper = document.createElement('div');
      wrapper.className = 'flex justify-end';

      const bubble = document.createElement('div');
      bubble.className =
        'max-w-[85%] bg-[#064e3b] text-white px-3.5 py-2.5 rounded-2xl rounded-br-sm shadow-sm leading-relaxed break-words';
      bubble.textContent = text;
      wrapper.appendChild(bubble);

      return wrapper;
    }

    function createQuickPrompts() {
      const container = document.createElement('div');
      container.id = 'igb-quick-prompts';
      container.className = 'flex flex-wrap gap-2 pt-1';

      QUICK_PROMPTS.forEach((promptText) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.textContent = promptText;
        chip.className =
          'text-xs font-medium text-[#064e3b] bg-[#ecfdf5] hover:bg-[#064e3b] hover:text-white border border-[#064e3b]/20 px-3 py-2 rounded-full transition-colors cursor-pointer min-h-[36px]';
        chip.addEventListener('click', () => {
          sendMessage(promptText);
        });
        container.appendChild(chip);
      });

      return container;
    }

    function createLoadingBubble() {
      const wrapper = document.createElement('div');
      wrapper.id = 'igb-chat-loading';
      wrapper.className = 'flex items-start';
      wrapper.innerHTML = `
        <div class="bg-white border border-[#064e3b]/10 px-4 py-3 rounded-2xl rounded-bl-sm shadow-sm flex items-center gap-1.5" aria-label="Checking availability">
          <span class="igb-dot"></span>
          <span class="igb-dot"></span>
          <span class="igb-dot"></span>
        </div>
      `;
      return wrapper;
    }

    function createErrorBubble(message, retryMessage) {
      const wrapper = document.createElement('div');
      wrapper.className = 'flex flex-col items-start gap-2 max-w-[90%]';

      const bubble = document.createElement('div');
      bubble.className =
        'bg-red-50 border border-red-200 text-red-900 px-3.5 py-2.5 rounded-2xl rounded-bl-sm text-xs leading-relaxed';
      bubble.textContent = message;
      wrapper.appendChild(bubble);

      if (retryMessage) {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.textContent = 'Retry message';
        retryBtn.className =
          'text-xs font-semibold text-[#064e3b] hover:text-[#1e56a0] underline underline-offset-2 py-1';
        retryBtn.addEventListener('click', () => {
          wrapper.remove();
          sendMessage(retryMessage, { isRetry: true });
        });
        wrapper.appendChild(retryBtn);
      }

      return wrapper;
    }

    function renderInitialMessages() {
      messagesEl.innerHTML = '';
      messagesEl.appendChild(createAssistantBubble(WELCOME_TEXT));

      if (state.history.length === 0) {
        messagesEl.appendChild(createQuickPrompts());
        return;
      }

      state.history.forEach((turn) => {
        if (turn.role === 'user') {
          messagesEl.appendChild(createUserBubble(turn.text));
        } else {
          messagesEl.appendChild(
            createAssistantBubble(turn.text, {
              showCta: shouldShowReservationCta(turn.text),
            })
          );
        }
      });
    }

    function setLoadingState(loading) {
      state.isLoading = loading;
      input.disabled = loading;
      submitBtn.disabled = loading;
      resetBtn.disabled = loading;
    }

    function getChatEndpoints() {
      const { hostname, port } = window.location;
      const isLocalHost = hostname === '127.0.0.1' || hostname === 'localhost';
      if (isLocalHost && port && port !== '3000') {
        return ['/api/chat', 'http://127.0.0.1:3000/api/chat'];
      }
      return ['/api/chat'];
    }

    async function postChatRequest(payload) {
      const endpoints = getChatEndpoints();
      let lastResponse = null;

      for (let i = 0; i < endpoints.length; i++) {
        try {
          const response = await fetch(endpoints[i], {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          if ((response.status === 404 || response.status === 405) && i + 1 < endpoints.length) {
            lastResponse = response;
            continue;
          }
          return { response, usedFallback: i > 0 };
        } catch (err) {
          if (i + 1 < endpoints.length) continue;
          throw err;
        }
      }

      return { response: lastResponse, usedFallback: false };
    }

    async function sendMessage(rawText, options = {}) {
      const text = typeof rawText === 'string' ? rawText.trim() : '';
      if (!text || state.isLoading) return;

      const quickPromptsEl = document.getElementById('igb-quick-prompts');
      if (quickPromptsEl) quickPromptsEl.remove();

      const priorHistory = state.history.slice(-MAX_STORED_TURNS);

      if (!options.isRetry) {
        state.history.push({ role: 'user', text });
        state.history = state.history.slice(-MAX_STORED_TURNS);
        saveHistory();
        messagesEl.appendChild(createUserBubble(text));
        input.value = '';
      }

      setLoadingState(true);
      const loadingBubble = createLoadingBubble();
      messagesEl.appendChild(loadingBubble);
      scrollToBottom();

      const isStaticPreview =
        (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost') &&
        window.location.port &&
        window.location.port !== '3000';

      try {
        const { response } = await postChatRequest({ message: text, history: priorHistory });

        let data = {};
        try {
          data = response ? await response.json() : {};
        } catch {
          data = {};
        }

        loadingBubble.remove();

        if (!response || !response.ok || !data.success || typeof data.reply !== 'string') {
          const errMsg =
            data.message ||
            (isStaticPreview
              ? 'Local preview cannot run /api/chat on its own. Start the backend with "npm run dev" and retry.'
              : 'Unable to reach the availability assistant right now. Please try again.');
          state.lastFailedMessage = text;
          messagesEl.appendChild(createErrorBubble(errMsg, text));
        } else {
          state.lastFailedMessage = null;
          state.history.push({ role: 'model', text: data.reply });
          state.history = state.history.slice(-MAX_STORED_TURNS);
          saveHistory();
          messagesEl.appendChild(
            createAssistantBubble(data.reply, {
              showCta: shouldShowReservationCta(data.reply),
            })
          );
        }
      } catch {
        loadingBubble.remove();
        state.lastFailedMessage = text;
        messagesEl.appendChild(
          createErrorBubble(
            isStaticPreview
              ? 'Could not connect to the local backend. Start it with "npm run dev" and retry.'
              : 'Connection error while checking availability. Please check your internet and try again.',
            text
          )
        );
      } finally {
        setLoadingState(false);
        scrollToBottom();
        if (state.isOpen) input.focus();
      }
    }

    renderInitialMessages();

    toggleBtn.addEventListener('click', () => {
      setOpen(!state.isOpen);
    });

    closeBtn.addEventListener('click', () => {
      setOpen(false);
      toggleBtn.focus();
    });

    resetBtn.addEventListener('click', () => {
      if (state.isLoading) return;
      state.history = [];
      state.lastFailedMessage = null;
      try {
        sessionStorage.removeItem(STORAGE_KEY);
      } catch {
        // Ignore storage errors.
      }
      renderInitialMessages();
      scrollToBottom();
      input.focus();
    });

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      sendMessage(input.value);
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && state.isOpen) {
        setOpen(false);
        toggleBtn.focus();
      }
    });

    window.igboboloChat = {
      open: () => setOpen(true),
      close: () => setOpen(false),
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildWidget);
  } else {
    buildWidget();
  }
})();