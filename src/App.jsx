import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Waves,
  Mountain,
  Flame,
  Calendar,
  MapPin,
  ArrowUpRight,
  ChevronRight,
  ChevronLeft,
  X,
  Star,
  MessageCircle,
  Send,
  Sparkles,
  CheckCircle2,
  Clock,
  Users,
  Compass,
  Sun,
  ShieldCheck,
  Search,
  ArrowUp,
  Phone,
  Mail,
  ExternalLink,
  Camera,
  Loader2,
  AlertCircle,
  Tag
} from 'lucide-react';

// --- Package Pricing (consistent with chatbot rates) ---
const PACKAGE_PRICING = {
  'Day Tour & Pool Access': {
    rate: 150,
    unit: 'guest',
    type: 'per-head',
    label: 'Day Tour & Spring Pool'
  },
  'Sunrise Hike & Ridge Pass': {
    rate: 350,
    unit: 'tent/person',
    type: 'per-head',
    label: 'Tent Pitching & Sunrise Hike'
  },
  'Overnight Camping & Kubo': {
    rate: 1200,
    unit: 'night',
    type: 'flat',
    label: 'Native Poolside Kubo'
  },
  'Private Whole-Grounds Event': {
    rate: 5000,
    unit: 'event',
    type: 'flat',
    label: 'Whole-Grounds Rental'
  }
};

const formatPHP = (amount) => `₱${Number(amount).toLocaleString('en-PH')}`;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const STANDARD_MONTHS = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11
};

function getTodayIsoManila() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

/**
 * Lightweight fallback for unambiguous standard dates (YYYY-MM-DD, MM/DD/YYYY, Month DD, YYYY)
 * used ONLY when /api/parse-date is unreachable or returns a 5xx outage so guests are never
 * dead-ended after following the fallback hint.
 */
function tryParseStandardDateFallback(trimmed) {
  let y;
  let m;
  let d;

  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const slashMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const namedMatch = trimmed.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/);

  if (isoMatch) {
    y = Number(isoMatch[1]);
    m = Number(isoMatch[2]) - 1;
    d = Number(isoMatch[3]);
  } else if (slashMatch) {
    m = Number(slashMatch[1]) - 1;
    d = Number(slashMatch[2]);
    y = Number(slashMatch[3]);
  } else if (namedMatch && Object.prototype.hasOwnProperty.call(STANDARD_MONTHS, namedMatch[1].toLowerCase())) {
    m = STANDARD_MONTHS[namedMatch[1].toLowerCase()];
    d = Number(namedMatch[2]);
    y = Number(namedMatch[3]);
  } else {
    return null;
  }

  const utc = new Date(Date.UTC(y, m, d));
  if (
    Number.isNaN(utc.getTime()) ||
    utc.getUTCFullYear() !== y ||
    utc.getUTCMonth() !== m ||
    utc.getUTCDate() !== d
  ) {
    return {
      valid: false,
      isoDate: null,
      formattedDate: null,
      detectedLanguage: 'en',
      transient: false,
      errorMessage: 'That calendar date does not exist. Please check the month and day.'
    };
  }

  const isoDate = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const formattedDate = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  }).format(utc);

  if (isoDate < getTodayIsoManila()) {
    return {
      valid: false,
      isoDate: null,
      formattedDate: null,
      detectedLanguage: 'en',
      transient: false,
      errorMessage: `${formattedDate} is in the past. Please choose today or a future date.`
    };
  }

  return {
    valid: true,
    isoDate,
    formattedDate,
    detectedLanguage: 'en',
    transient: false,
    errorMessage: null
  };
}

/**
 * Computes the next calendar day (YYYY-MM-DD) in pure UTC so check_out is always
 * strictly after check_in for /api/reservations without local timezone drift.
 */
function addOneDayIso(isoDate) {
  if (!ISO_DATE_RE.test(isoDate)) return '';
  const [y, m, d] = isoDate.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  const ny = next.getUTCFullYear();
  const nm = String(next.getUTCMonth() + 1).padStart(2, '0');
  const nd = String(next.getUTCDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

/**
 * Sends the guest's natural-language preferred date (English, Tagalog, or Kinaray-a)
 * to the Gemini-backed /api/parse-date endpoint. Supports AbortController cancellation
 * and falls back to strict standard-date parsing if the API is temporarily unreachable.
 *
 * @param {string} rawInput
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ valid: boolean, isoDate: string | null, formattedDate: string | null, detectedLanguage: string, transient?: boolean, errorMessage: string | null }>}
 */
async function analyzePreferredDate(rawInput, { signal } = {}) {
  const trimmed = typeof rawInput === 'string' ? rawInput.trim() : '';

  if (!trimmed) {
    return {
      valid: false,
      isoDate: null,
      formattedDate: null,
      detectedLanguage: 'en',
      transient: false,
      errorMessage: 'Please enter a preferred date (e.g., "Dec 14", "bukas", or "buas").'
    };
  }

  let response;
  try {
    response = await fetch('/api/parse-date', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: trimmed }),
      signal
    });
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) {
      throw err;
    }
    const fallback = tryParseStandardDateFallback(trimmed);
    if (fallback) return fallback;
    return {
      valid: false,
      isoDate: null,
      formattedDate: null,
      detectedLanguage: 'en',
      transient: true,
      errorMessage:
        'Unable to analyze that date right now. Try a standard date (e.g., "Dec 14, 2026") or retry.'
    };
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (
    response.ok &&
    data &&
    data.valid === true &&
    typeof data.isoDate === 'string' &&
    ISO_DATE_RE.test(data.isoDate)
  ) {
    return {
      valid: true,
      isoDate: data.isoDate,
      formattedDate:
        typeof data.formattedDate === 'string' && data.formattedDate.trim()
          ? data.formattedDate.trim()
          : data.isoDate,
      detectedLanguage: data.detectedLanguage || 'en',
      transient: false,
      errorMessage: null
    };
  }

  // If the backend is having a 5xx outage, allow unambiguous standard dates to succeed.
  if (response.status >= 500) {
    const fallback = tryParseStandardDateFallback(trimmed);
    if (fallback) return fallback;
  }

  const serverMessage =
    (typeof data?.errorMessage === 'string' && data.errorMessage.trim()) ||
    (typeof data?.reason === 'string' && data.reason.trim()) ||
    '';

  return {
    valid: false,
    isoDate: null,
    formattedDate: null,
    detectedLanguage: data?.detectedLanguage || 'en',
    transient: response.status === 429 || response.status >= 500,
    errorMessage:
      serverMessage ||
      'Unable to analyze that date right now. Try a standard date (e.g., "Dec 14, 2026") or retry.'
  };
}

// --- Local Mt. Igbobolo Resort & Mountain Sanctuary Imagery ---
const HERO_IMAGE = '/images/mountain_view2.webp';

const EXPERIENCE_GROUNDS = [
  {
    id: 'pool',
    badge: '01 / POOL',
    title: 'Spring-Fed Pool',
    subtitle: 'Fresh mountain water, no chlorine',
    description: 'Cold, running spring water surrounded by trees and shaded benches.',
    elevation: '380 MASL',
    capacity: 'Up to 35 Day Guests',
    highlights: ['Flowing spring water', 'Shaded benches', 'Shallow & deep ends'],
    image: '/images/poolactivity.webp',
    icon: Waves,
    packageTag: 'Day Tour & Pool Access'
  },
  {
    id: 'trails',
    badge: '02 / TRAILS',
    title: 'Ridge Trails & Viewpoints',
    subtitle: 'Overlooking Hamtic and the coast',
    description: '25-minute morning hike to the ridge with clear views of Hamtic.',
    elevation: '490 MASL',
    capacity: 'Guided or Self-Paced',
    highlights: ['25-min summit hike', 'Hamtic & sea views', 'Bamboo forest path'],
    image: '/images/hike2.webp',
    icon: Mountain,
    packageTag: 'Sunrise Hike & Ridge Pass'
  },
  {
    id: 'huts',
    badge: '03 / HUTS & CAMPING',
    title: 'Native Huts & Campgrounds',
    subtitle: 'Bamboo kubo cottages and tent grounds',
    description: 'Open-air bamboo huts, grilling areas, and grassy spots for overnight tents.',
    elevation: '395 MASL',
    capacity: '4–6 Guests per Hut',
    highlights: ['Bonfire pit & firewood', 'Grilling & dining tables', 'Overnight tent area'],
    image: '/images/hut.webp',
    icon: Flame,
    packageTag: 'Overnight Camping & Kubo'
  }
];

const SANCTUARY_GALLERY = [
  {
    id: 'ridge-walk',
    category: 'trails',
    tag: 'TRAIL',
    title: 'Morning Ridge Path',
    caption: 'Early morning walk up the green hills of Mt. Igbobolo.',
    location: 'East Trail',
    span: 'md:col-span-5 md:row-span-2 md:min-h-[540px]',
    image: '/images/hike.webp'
  },
  {
    id: 'poolside',
    category: 'pool',
    tag: 'POOL',
    title: 'Spring Swimming Pool',
    caption: 'Fed directly by mountain spring water under coconut trees.',
    location: 'Main Pool',
    span: 'md:col-span-7 md:row-span-1 md:min-h-[260px]',
    image: '/images/pool_view.webp'
  },
  {
    id: 'native-hut',
    category: 'huts',
    tag: 'KUBO',
    title: 'Poolside Bamboo Hut',
    caption: 'Shaded native hut right beside the water for meals and rest.',
    location: 'Poolside',
    span: 'md:col-span-4 md:row-span-1 md:min-h-[250px]',
    image: '/images/pool_hut.webp'
  },
  {
    id: 'camp-clearing',
    category: 'huts',
    tag: 'CAMPING',
    title: 'Overnight Tent Grounds',
    caption: 'Flat grassy terrace with space for tents and a night bonfire.',
    location: 'Upper Grounds',
    span: 'md:col-span-3 md:row-span-1 md:min-h-[250px]',
    image: '/images/scenery.webp'
  },
  {
    id: 'valley-vista',
    category: 'trails',
    tag: 'VIEWPOINT',
    title: 'Hamtic & Coast View',
    caption: 'Wide view of the valley and sea from the upper ridge.',
    location: 'West Viewpoint',
    span: 'md:col-span-6 md:row-span-1 md:min-h-[230px]',
    image: '/images/mountain_view4.webp'
  },
  {
    id: 'local-harvest',
    category: 'huts',
    tag: 'GROUNDS',
    title: 'Local Farm & Fruits',
    caption: 'Fresh buko and seasonal fruit grown right on the hill.',
    location: 'Orchard',
    span: 'md:col-span-6 md:row-span-1 md:min-h-[230px]',
    image: '/images/coconuts.webp'
  }
];

const INITIAL_REVIEWS = [
  {
    id: 1,
    name: 'Clarissa M.',
    date: 'October 2026',
    rating: 5,
    package: 'Overnight Camping & Pool',
    comment:
      'Cold spring water feels amazing after the morning ridge hike, and booking took seconds.'
  },
  {
    id: 2,
    name: 'Marco & Family',
    date: 'November 2026',
    rating: 5,
    package: 'Private Day Tour',
    comment:
      'Quiet, clean, and private. Our kids swam for five hours while we grilled by the hut.'
  }
];

const BOOKED_DATES_DEMO = ['2026-12-12', '2026-12-19', '2026-12-25', '2026-12-31'];

export default function App() {
  // --- Interactive Grounds State ---
  const [activeGroundIdx, setActiveGroundIdx] = useState(0);
  const [autoCyclePaused, setAutoCyclePaused] = useState(false);

  // --- Sanctuary Gallery & Lightbox State ---
  const [galleryFilter, setGalleryFilter] = useState('all');
  const [lightboxItem, setLightboxItem] = useState(null);

  // --- Guest Booking & Tracking Modal State (No Login Required) ---
  const [bookingOpen, setBookingOpen] = useState(false);
  const [trackOpen, setTrackOpen] = useState(false);
  const [bookingStep, setBookingStep] = useState('form'); // 'form' | 'confirmed'
  const [bookingForm, setBookingForm] = useState({
    packageType: 'Day Tour & Pool Access',
    visitDate: '',
    guests: '1',
    fullName: '',
    email: '',
    phone: '',
    notes: ''
  });
  const [bookingSubmitting, setBookingSubmitting] = useState(false);
  const [bookingSubmitError, setBookingSubmitError] = useState('');
  const [generatedRef, setGeneratedRef] = useState('');
  const [trackCodeInput, setTrackCodeInput] = useState('');
  const [trackedResult, setTrackedResult] = useState(null);

  // --- AI Date Parsing State ---
  const [dateText, setDateText] = useState('');
  // 'idle' | 'analyzing' | 'valid' | 'error'
  const [dateStatus, setDateStatus] = useState('idle');
  const [parsedDateInfo, setParsedDateInfo] = useState(null);
  const [dateError, setDateError] = useState('');
  const dateDebounceRef = useRef(null);
  const dateAbortRef = useRef(null);
  const dateInputRef = useRef(null);
  const dateRequestIdRef = useRef(0);
  const lastAnalyzedTextRef = useRef('');
  const bookingSubmitIdRef = useRef(0);
  const bookingDialogRef = useRef(null);
  const bookingConfirmHeadingRef = useRef(null);
  const lastBookingTriggerRef = useRef(null);

  // --- AI Support Drawer State ---
  const [chatOpen, setChatOpen] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [messages, setMessages] = useState([
    {
      sender: 'ai',
      text: 'Maayong adlaw! Ask me about open dates, pool and camping rates, or directions to Mt. Igbobolo.'
    }
  ]);

  // --- Guest Reviews State ---
  const [reviews, setReviews] = useState(INITIAL_REVIEWS);
  const [reviewForm, setReviewForm] = useState({ name: '', rating: 0, comment: '' });
  const [reviewSubmitted, setReviewSubmitted] = useState(false);
  const [starError, setStarError] = useState(false);

  // --- Scroll & Navbar State ---
  const [scrolled, setScrolled] = useState(false);
  const chatEndRef = useRef(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 48);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Auto-advance on Grounds showcase while cursor is not hovering #grounds
  useEffect(() => {
    if (autoCyclePaused) return;
    const timer = setInterval(() => {
      setActiveGroundIdx((prev) => (prev + 1) % EXPERIENCE_GROUNDS.length);
    }, 5000);
    return () => clearInterval(timer);
  }, [autoCyclePaused]);

  const closeBookingModal = useCallback(() => {
    if (bookingSubmitting) return;
    if (dateDebounceRef.current) {
      clearTimeout(dateDebounceRef.current);
      dateDebounceRef.current = null;
    }
    if (dateAbortRef.current) {
      dateAbortRef.current.abort();
      dateAbortRef.current = null;
    }
    dateRequestIdRef.current += 1;
    bookingSubmitIdRef.current += 1;
    setBookingOpen(false);
    const trigger = lastBookingTriggerRef.current;
    if (trigger && typeof trigger.focus === 'function') {
      requestAnimationFrame(() => trigger.focus());
    }
  }, [bookingSubmitting]);

  // Focus management when reservation modal opens or transitions to confirmed view
  useEffect(() => {
    if (!bookingOpen) return;
    if (bookingStep === 'confirmed') {
      requestAnimationFrame(() => bookingConfirmHeadingRef.current?.focus());
    } else {
      requestAnimationFrame(() => {
        const nameInput = bookingDialogRef.current?.querySelector('#booking-fullname');
        if (nameInput instanceof HTMLElement) {
          nameInput.focus();
        }
      });
    }
  }, [bookingOpen, bookingStep]);

  // Keyboard Escape handler for modals & lightbox
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setLightboxItem(null);
        if (bookingOpen) closeBookingModal();
        setTrackOpen(false);
        setChatOpen(false);
      }
      if (lightboxItem) {
        const filtered = getFilteredGallery();
        const idx = filtered.findIndex((i) => i.id === lightboxItem.id);
        if (e.key === 'ArrowRight') {
          setLightboxItem(filtered[(idx + 1) % filtered.length]);
        } else if (e.key === 'ArrowLeft') {
          setLightboxItem(filtered[(idx - 1 + filtered.length) % filtered.length]);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isTyping]);

  const activeGround = EXPERIENCE_GROUNDS[activeGroundIdx];

  const getFilteredGallery = () => {
    if (galleryFilter === 'all') return SANCTUARY_GALLERY;
    return SANCTUARY_GALLERY.filter((item) => item.category === galleryFilter);
  };

  // Cleanup any pending date debounce timer & in-flight request on unmount
  useEffect(() => {
    return () => {
      if (dateDebounceRef.current) clearTimeout(dateDebounceRef.current);
      if (dateAbortRef.current) dateAbortRef.current.abort();
    };
  }, []);

  // --- Preferred Date Analysis via /api/parse-date (Gemini) ---
  const runDateAnalysis = useCallback(async (text) => {
    const trimmed = text.trim();
    const requestId = ++dateRequestIdRef.current;

    if (dateAbortRef.current) {
      dateAbortRef.current.abort();
      dateAbortRef.current = null;
    }

    if (!trimmed) {
      lastAnalyzedTextRef.current = '';
      setDateStatus('idle');
      setParsedDateInfo(null);
      setDateError('');
      setBookingForm((prev) => ({ ...prev, visitDate: '' }));
      return;
    }

    const controller = new AbortController();
    dateAbortRef.current = controller;
    setDateStatus('analyzing');
    setParsedDateInfo(null);
    setDateError('');
    setBookingSubmitError('');
    setBookingForm((prev) => ({ ...prev, visitDate: '' }));

    try {
      const result = await analyzePreferredDate(trimmed, { signal: controller.signal });
      // Ignore stale responses if the user continued typing or closed the modal
      if (requestId !== dateRequestIdRef.current || controller.signal.aborted) return null;

      if (result.valid && result.isoDate) {
        lastAnalyzedTextRef.current = trimmed;
        setDateStatus('valid');
        setParsedDateInfo(result);
        setDateError('');
        setBookingForm((prev) => ({ ...prev, visitDate: result.isoDate }));
      } else {
        // Keep lastAnalyzedTextRef cleared on transient errors so blur/retry works immediately
        lastAnalyzedTextRef.current = result.transient ? '' : trimmed;
        setDateStatus('error');
        setParsedDateInfo(null);
        setDateError(
          result.errorMessage ||
            'Could not recognize that date. Try "Dec 14", "bukas", or "buas".'
        );
        setBookingForm((prev) => ({ ...prev, visitDate: '' }));
      }
      return result;
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return null;
      if (requestId !== dateRequestIdRef.current) return null;
      lastAnalyzedTextRef.current = '';
      setDateStatus('error');
      setParsedDateInfo(null);
      setDateError(
        'Unable to analyze that date right now. Try a standard date (e.g., "Dec 14, 2026") or retry.'
      );
      setBookingForm((prev) => ({ ...prev, visitDate: '' }));
      return null;
    }
  }, []);

  const handleDateTextChange = (text) => {
    setDateText(text);
    setBookingSubmitError('');
    if (dateDebounceRef.current) clearTimeout(dateDebounceRef.current);
    if (dateAbortRef.current) {
      dateAbortRef.current.abort();
      dateAbortRef.current = null;
    }

    const trimmed = text.trim();
    if (!trimmed) {
      dateRequestIdRef.current += 1;
      lastAnalyzedTextRef.current = '';
      setDateStatus('idle');
      setParsedDateInfo(null);
      setDateError('');
      setBookingForm((prev) => ({ ...prev, visitDate: '' }));
      return;
    }

    // Clear previously resolved date while the user is editing
    setDateStatus('idle');
    setParsedDateInfo(null);
    setDateError('');
    setBookingForm((prev) => ({ ...prev, visitDate: '' }));

    dateDebounceRef.current = setTimeout(() => {
      runDateAnalysis(text);
    }, 600);
  };

  const handleDateBlur = (e) => {
    // Let a direct click on the submit button resolve & submit in one action without disabling mid-click
    if (e?.relatedTarget instanceof HTMLButtonElement && e.relatedTarget.type === 'submit') {
      return;
    }
    if (dateStatus === 'analyzing') return;

    const trimmed = dateText.trim();
    if (!trimmed) return;
    if (dateDebounceRef.current) {
      clearTimeout(dateDebounceRef.current);
      dateDebounceRef.current = null;
    }
    if (dateStatus === 'idle' || trimmed !== lastAnalyzedTextRef.current) {
      runDateAnalysis(trimmed);
    }
  };

  // --- Pricing Calculation ---
  const currentPricing = PACKAGE_PRICING[bookingForm.packageType];
  const guestCount = Math.max(1, parseInt(bookingForm.guests, 10) || 1);
  const estimatedTotal = currentPricing
    ? currentPricing.type === 'per-head'
      ? currentPricing.rate * guestCount
      : currentPricing.rate
    : 0;

  // --- Guest Reservation Submit (POST /api/reservations) ---
  const handleBookingSubmit = async (e) => {
    e.preventDefault();
    if (bookingSubmitting) return;

    const formEl = e.currentTarget;
    const trimmedDate = dateText.trim();
    setBookingSubmitError('');

    if (!trimmedDate) {
      setDateStatus('error');
      setParsedDateInfo(null);
      setDateError('Please enter your preferred visit date (e.g., "Dec 14", "bukas", or "buas").');
      dateInputRef.current?.focus();
      return;
    }

    if (dateStatus === 'analyzing') {
      dateInputRef.current?.focus();
      return;
    }

    let resolvedIsoDate = bookingForm.visitDate;

    // If the user pressed Enter/Submit before the 600ms debounce fired (or after a transient error),
    // resolve the date immediately so they don't have to submit twice.
    if (
      dateStatus === 'idle' ||
      (dateStatus === 'error' && trimmedDate !== lastAnalyzedTextRef.current)
    ) {
      if (dateDebounceRef.current) {
        clearTimeout(dateDebounceRef.current);
        dateDebounceRef.current = null;
      }
      const analysis = await runDateAnalysis(trimmedDate);
      if (!analysis || !analysis.valid || !analysis.isoDate) {
        dateInputRef.current?.focus();
        return;
      }
      resolvedIsoDate = analysis.isoDate;
    } else if (dateStatus !== 'valid' || !resolvedIsoDate || !ISO_DATE_RE.test(resolvedIsoDate)) {
      dateInputRef.current?.focus();
      return;
    }

    if (!formEl.reportValidity()) {
      return;
    }

    const checkIn = resolvedIsoDate;
    const checkOut = addOneDayIso(checkIn);
    const rateSummary = currentPricing
      ? currentPricing.type === 'per-head'
        ? `${formatPHP(currentPricing.rate)} / ${currentPricing.unit} • Estimated Total: ${formatPHP(estimatedTotal)} (${guestCount} guests)`
        : `${formatPHP(currentPricing.rate)} / ${currentPricing.unit} • Flat Rate`
      : '';

    const payload = {
      guest_name: bookingForm.fullName.trim(),
      email: bookingForm.email.trim(),
      phone: bookingForm.phone.trim(),
      check_in: checkIn,
      check_out: checkOut,
      guests: guestCount,
      service_type: bookingForm.packageType,
      notes: rateSummary
    };

    const submitId = ++bookingSubmitIdRef.current;
    setBookingSubmitting(true);
    try {
      const response = await fetch('/api/reservations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await response.json().catch(() => ({}));
      if (submitId !== bookingSubmitIdRef.current) return;

      if (response.ok && data.success) {
        const refId =
          typeof data.reservation?.id === 'string' && data.reservation.id.trim()
            ? `MTB-${data.reservation.id.slice(0, 8).toUpperCase()}`
            : `MTB-2026-${Math.floor(1000 + Math.random() * 9000)}`;
        setGeneratedRef(refId);
        setBookingStep('confirmed');
      } else {
        const fieldMessages =
          data.error === 'validation_error' && data.fields && typeof data.fields === 'object'
            ? Object.values(data.fields).filter(Boolean).join(' ')
            : '';
        const msg =
          fieldMessages ||
          data.message ||
          'Unable to complete your reservation right now. Please review your details and try again.';
        setBookingSubmitError(msg);
        if (data.error === 'date_conflict') {
          dateInputRef.current?.focus();
        }
      }
    } catch {
      if (submitId !== bookingSubmitIdRef.current) return;
      setBookingSubmitError(
        'Network error while submitting your reservation. Please check your connection and try again.'
      );
    } finally {
      if (submitId === bookingSubmitIdRef.current) {
        setBookingSubmitting(false);
      }
    }
  };

  const openBookingWithPackage = (pkgName) => {
    lastBookingTriggerRef.current = document.activeElement;
    if (dateDebounceRef.current) {
      clearTimeout(dateDebounceRef.current);
      dateDebounceRef.current = null;
    }
    if (dateAbortRef.current) {
      dateAbortRef.current.abort();
      dateAbortRef.current = null;
    }
    dateRequestIdRef.current += 1;
    bookingSubmitIdRef.current += 1;
    lastAnalyzedTextRef.current = '';
    setBookingForm((prev) => ({ ...prev, packageType: pkgName, visitDate: '', guests: '1' }));
    setDateText('');
    setDateStatus('idle');
    setParsedDateInfo(null);
    setDateError('');
    setBookingSubmitError('');
    setBookingSubmitting(false);
    setBookingStep('form');
    setBookingOpen(true);
  };

  const handleTrackLookup = (e) => {
    e.preventDefault();
    const cleaned = trackCodeInput.trim().toUpperCase();
    if (!cleaned) return;
    setTrackedResult({
      code: cleaned.startsWith('MTB-') ? cleaned : `MTB-2026-${cleaned}`,
      status: 'Confirmed — Slot Reserved',
      package: bookingForm.packageType,
      date: bookingForm.visitDate,
      guests: `${bookingForm.guests} Guests`
    });
  };

  // --- AI Chatbot Logic ---
  const handleSendChat = (customPrompt) => {
    const query = (customPrompt || chatInput).trim();
    if (!query) return;

    const userMsg = { sender: 'user', text: query };
    setMessages((prev) => [...prev, userMsg]);
    setChatInput('');
    setIsTyping(true);

    setTimeout(() => {
      const lower = query.toLowerCase();
      let reply = '';
      if (lower.includes('dec 25') || lower.includes('christmas') || lower.includes('dec 31')) {
        reply =
          'Dec 25 and Dec 31 are currently fully booked for overnight camping. However, Dec 26–28 still have 2 native huts and open pool day-tour slots! Would you like to reserve one now without signing up?';
      } else if (lower.includes('available') || lower.includes('date') || lower.includes('open') || lower.includes('weekend')) {
        reply =
          'Good news! This coming weekend has open slots for both Spring-Fed Pool Day Tours (₱150/head) and Overnight Camping + Kubo rentals (₱1,200/night). You can lock in your date immediately using the Reserve button—no account required.';
      } else if (lower.includes('rate') || lower.includes('price') || lower.includes('how much') || lower.includes('camping')) {
        reply =
          '• Day Tour & Spring Pool: ₱150 / guest\n• Native Poolside Kubo: ₱800 (day) / ₱1,200 (overnight)\n• Tent Pitching & Sunrise Hike: ₱350 / tent\nSubmit your booking form anytime to get your MTB reference code.';
      } else {
        reply =
          'Mt. Igbobolo in Hamtic, Antique is open daily from 6:00 AM to 8:00 PM (and overnight for campers). You can check specific dates here or tap "Message Owner on Messenger" below to chat directly with our caretakers.';
      }
      setMessages((prev) => [...prev, { sender: 'ai', text: reply }]);
      setIsTyping(false);
    }, 650);
  };

  // --- Review Submit ---
  const handleReviewSubmit = (e) => {
    e.preventDefault();
    if (!reviewForm.name.trim() || !reviewForm.comment.trim()) return;
    if (reviewForm.rating === 0) { setStarError(true); return; }
    setReviews((prev) => [
      {
        id: Date.now(),
        name: reviewForm.name.trim(),
        date: 'Just now',
        rating: reviewForm.rating,
        package: 'Verified Guest',
        comment: reviewForm.comment.trim()
      },
      ...prev
    ]);
    setReviewForm({ name: '', rating: 0, comment: '' });
    setStarError(false);
    setReviewSubmitted(true);
    setTimeout(() => setReviewSubmitted(false), 3500);
  };

  const ownerMessengerUrl = 'https://www.facebook.com/natnat.yu.14';

  return (
    <div className="min-h-screen bg-[#F7F6F1] text-[#17281F] selection:bg-[#134734] selection:text-white">
      {/* ==================== 1. GLASSMORPHIC NAVIGATION ==================== */}
      <header
        className={`fixed top-0 inset-x-0 z-40 transition-all duration-300 font-sans-ui ${
          scrolled
            ? 'bg-[#0F2A1F]/92 backdrop-blur-md border-b border-white/10 py-3.5 shadow-lg'
            : 'bg-gradient-to-b from-black/50 to-transparent py-6'
        }`}
      >
        <div className="max-w-7xl mx-auto px-5 sm:px-8 flex items-center justify-between gap-4">
          <a href="#top" className="flex items-center gap-2.5 group shrink-0">
            <span className="w-8 h-8 rounded-full bg-white/15 border border-white/25 flex items-center justify-center text-white group-hover:bg-white group-hover:text-[#134734] transition-colors">
              <Mountain className="w-4 h-4" />
            </span>
            <span className="font-serif-editorial text-2xl tracking-[0.18em] font-semibold text-white">
              IGBOBOLO
            </span>
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-white/85 whitespace-nowrap">
            <a href="#grounds" className="hover:text-white transition-colors">
              Grounds
            </a>
            <a href="#sanctuary" className="hover:text-white transition-colors">
              Gallery
            </a>
            <a href="#reviews" className="hover:text-white transition-colors">
              Reviews
            </a>
          </nav>

          <div className="flex items-center gap-2.5 shrink-0">
            <form
              onSubmit={(e) => {
                handleTrackLookup(e);
                setTrackOpen(true);
              }}
              className="hidden md:flex items-center gap-2 rounded-full bg-white/12 hover:bg-white/18 focus-within:bg-white/20 border border-white/25 focus-within:border-white/55 backdrop-blur-md pl-3.5 pr-1.5 py-1 transition-all w-56 lg:w-64"
            >
              <Search className="w-3.5 h-3.5 text-white/75 shrink-0" aria-hidden="true" />
              <input
                type="text"
                aria-label="Track booking reference code"
                value={trackCodeInput}
                onChange={(e) => setTrackCodeInput(e.target.value)}
                placeholder="Track ID (MTB-...)"
                className="w-full min-w-0 bg-transparent text-xs text-white placeholder:text-white/65 focus:outline-none uppercase"
              />
              <button
                type="submit"
                className="px-2.5 py-1 rounded-full bg-white/15 hover:bg-white text-white hover:text-[#134734] text-[11px] font-semibold transition-colors shrink-0 cursor-pointer"
              >
                Track
              </button>
            </form>

            <button
              onClick={() => setTrackOpen(true)}
              className="md:hidden inline-flex items-center gap-1.5 px-3 py-2 rounded-full text-xs font-medium text-white/90 bg-white/10 border border-white/25 hover:bg-white/15 transition cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              Track ID
            </button>
            <button
              onClick={() => openBookingWithPackage('Day Tour & Pool Access')}
              className="px-4 sm:px-5 py-2.5 rounded-full bg-white text-[#134734] hover:bg-[#E7F0EC] text-xs sm:text-sm font-semibold tracking-wide transition-all shadow-sm hover:shadow cursor-pointer whitespace-nowrap"
            >
              Reserve
            </button>
          </div>
        </div>
      </header>

      {/* ==================== 2. EDITORIAL HERO SECTION ==================== */}
      <section
        id="top"
        className="relative min-h-[88vh] flex items-end overflow-hidden bg-[#0E261C]"
      >
        <img
          src={HERO_IMAGE}
          alt="Lush green mountain ridges of Mt. Igbobolo in Hamtic, Antique"
          className="absolute inset-0 w-full h-full object-cover object-center animate-ken-burns opacity-85"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#0C2218] via-[#0C2218]/45 to-black/30" />

        <div className="relative z-10 max-w-7xl mx-auto w-full px-5 sm:px-8 pb-16 sm:pb-24 pt-36">
          <div className="max-w-2xl">
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/12 backdrop-blur-md border border-white/20 text-white/90 text-xs font-sans-ui font-medium mb-6">
              <MapPin className="w-3.5 h-3.5 text-[#8CE0B8]" />
              <span>Hamtic, Antique • Open Daily 6:00 AM – 8:00 PM & Overnight</span>
            </div>

            <h1 className="font-serif-editorial text-5xl sm:text-6xl lg:text-7xl font-semibold text-white leading-[1.03] tracking-tight mb-5">
              Your Private Mountain Retreat
            </h1>

            <p className="font-sans-ui text-base sm:text-lg text-white/85 leading-relaxed max-w-xl mb-8">
              Spring-fed pool, ridge trails, and family camping in Hamtic, Antique.
            </p>

            <div className="flex flex-wrap items-center gap-3.5 font-sans-ui">
              <button
                onClick={() => openBookingWithPackage('Day Tour & Pool Access')}
                className="px-6 py-3.5 rounded-full bg-[#1C6E4F] hover:bg-[#23825E] text-white font-semibold text-sm flex items-center gap-2 transition-all shadow-lg shadow-black/25 cursor-pointer"
              >
                <Calendar className="w-4 h-4" />
                Reserve Your Visit
              </button>

              <a
                href="#grounds"
                className="px-6 py-3.5 rounded-full bg-white/12 hover:bg-white/20 backdrop-blur-md border border-white/25 text-white font-medium text-sm flex items-center gap-2 transition-all"
              >
                Explore the Grounds
                <ChevronRight className="w-4 h-4" />
              </a>
            </div>
          </div>

          {/* Quick Sanctuary Strip */}
          <div className="mt-12 pt-6 border-t border-white/15 grid grid-cols-2 sm:grid-cols-4 gap-6 font-sans-ui text-white/90">
            <div>
              <p className="text-xs text-white/60">Water Source</p>
              <p className="text-sm sm:text-base font-semibold mt-0.5">100% Mountain Spring</p>
            </div>
            <div>
              <p className="text-xs text-white/60">Summit Elevation</p>
              <p className="text-sm sm:text-base font-semibold mt-0.5">490 MASL Ridge View</p>
            </div>
            <div>
              <p className="text-xs text-white/60">Guest Booking</p>
              <p className="text-sm sm:text-base font-semibold mt-0.5">Instant Reference Code</p>
            </div>
            <div>
              <p className="text-xs text-white/60">Live Assistance</p>
              <button
                onClick={() => setChatOpen(true)}
                className="text-sm sm:text-base font-semibold mt-0.5 text-[#8CE0B8] hover:underline flex items-center gap-1 cursor-pointer"
              >
                AI Support <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 3. REDESIGNED: THE POOL OASIS & MOUNTAIN GROUNDS ==================== */}
      <section
        id="grounds"
        onMouseEnter={() => setAutoCyclePaused(true)}
        onMouseLeave={() => setAutoCyclePaused(false)}
        className="py-20 sm:py-28 px-5 sm:px-8 max-w-7xl mx-auto"
      >
        {/* Editorial Section Header */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 mb-12">
          <div className="max-w-2xl">
            <span className="font-sans-ui text-xs font-semibold tracking-[0.2em] text-[#1C6E4F] uppercase">
              What Awaits at Igbobolo
            </span>
            <h2 className="font-serif-editorial text-4xl sm:text-5xl font-semibold text-[#132A1E] mt-2 leading-tight">
              The Spring Pool &amp; Mountain Grounds
            </h2>
          </div>
          <p className="font-sans-ui text-sm sm:text-base text-[#46594E] max-w-md leading-relaxed">
            Pick an area below to preview elevation, amenities, and rates.
          </p>
        </div>

        {/* Interactive Split-Stage Showcase */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-stretch">
          {/* LEFT: Immersive Viewport Stage (7 cols) */}
          <div className="lg:col-span-7 relative rounded-3xl overflow-hidden bg-[#132A1E] min-h-[420px] sm:min-h-[520px] shadow-xl shadow-[#132A1E]/10 group">
            {EXPERIENCE_GROUNDS.map((item, idx) => {
              const isActive = idx === activeGroundIdx;
              return (
                <div
                  key={item.id}
                  aria-hidden={!isActive}
                  className={`absolute inset-0 transition-all duration-700 ease-out ${
                    isActive
                      ? 'opacity-100 scale-100 z-10'
                      : 'opacity-0 scale-105 z-0 pointer-events-none'
                  }`}
                >
                  <img
                    src={item.image}
                    alt={item.title}
                    className="w-full h-full object-cover object-center"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#0C2016]/90 via-[#0C2016]/25 to-black/20" />
                </div>
              );
            })}

            {/* Top Floating Spec Pills */}
            <div className="relative z-20 p-3 sm:p-7 flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 font-sans-ui">
              <span className="px-2.5 py-1 sm:px-3.5 sm:py-1.5 rounded-full bg-black/45 backdrop-blur-md border border-white/15 text-white text-[11px] sm:text-xs font-semibold tracking-wider">
                {activeGround.badge}
              </span>
              <div className="flex items-center gap-1.5 sm:gap-2">
                <span className="px-2.5 py-1 sm:px-3 sm:py-1.5 rounded-full bg-white/90 text-[#132A1E] text-[11px] sm:text-xs font-semibold shadow-sm flex items-center gap-1 sm:gap-1.5">
                  <Compass className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-[#1C6E4F]" />
                  {activeGround.elevation}
                </span>
                <span className="px-2.5 py-1 sm:px-3 sm:py-1.5 rounded-full bg-black/45 backdrop-blur-md border border-white/15 text-white text-[11px] sm:text-xs font-medium flex items-center gap-1 sm:gap-1.5">
                  <Users className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-[#8CE0B8]" />
                  {activeGround.capacity}
                </span>
              </div>
            </div>

            {/* Bottom Glassmorphic Info & Direct Action Bar */}
            <div className="absolute bottom-0 inset-x-0 z-20 p-3 sm:p-7">
              <div className="rounded-xl sm:rounded-2xl bg-[#0F261B]/80 backdrop-blur-md border border-white/15 p-3 sm:p-6 text-white">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4">
                  <div className="min-w-0">
                    <h3 className="font-serif-editorial text-lg leading-tight sm:leading-normal sm:text-3xl font-semibold">
                      {activeGround.title}
                    </h3>
                    <p className="font-sans-ui text-[11px] sm:text-sm text-white/80 mt-0.5 sm:mt-1">
                      {activeGround.subtitle}
                    </p>
                  </div>
                  <button
                    onClick={() => openBookingWithPackage(activeGround.packageTag)}
                    className="self-start sm:self-auto shrink-0 px-3 py-1.5 sm:px-4 sm:py-2.5 rounded-full bg-white text-[#132A1E] hover:bg-[#E7F0EC] font-sans-ui text-[11px] sm:text-xs font-semibold flex items-center gap-1 sm:gap-1.5 transition cursor-pointer"
                  >
                    Reserve This Space
                    <ArrowUpRight className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                  </button>
                </div>

                {/* Feature Chips */}
                <div className="mt-2.5 pt-2 sm:mt-4 sm:pt-3.5 border-t border-white/12 flex flex-wrap gap-1.5 sm:gap-2 font-sans-ui">
                  {activeGround.highlights.map((feat) => (
                    <span
                      key={feat}
                      className="inline-flex items-center gap-1 sm:gap-1.5 text-[10px] sm:text-xs text-white/90 bg-white/10 px-2 py-0.5 sm:px-3 sm:py-1 rounded-full"
                    >
                      <CheckCircle2 className="w-2.5 h-2.5 sm:w-3 sm:h-3 text-[#8CE0B8] shrink-0" />
                      {feat}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT: Interactive Selector Cards (5 cols on desktop, < > switcher on mobile) */}
          <div className="lg:col-span-5 flex flex-col justify-between gap-4 font-sans-ui">
            {/* Mobile (< lg): Spacious Single-Card Arrow Switcher */}
            <div className="lg:hidden rounded-2xl bg-white border border-[#1C6E4F]/30 shadow-md p-4 relative overflow-hidden">
              {!autoCyclePaused && (
                <div
                  key={activeGroundIdx}
                  className="absolute top-0 left-0 h-0.5 bg-[#1C6E4F] animate-progress-bar"
                />
              )}
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() =>
                    setActiveGroundIdx(
                      (prev) => (prev - 1 + EXPERIENCE_GROUNDS.length) % EXPERIENCE_GROUNDS.length
                    )
                  }
                  aria-label="Previous ground"
                  className="w-10 h-10 rounded-full bg-[#E9EFEA] hover:bg-[#134734] text-[#134734] hover:text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>

                <div className="flex-1 min-w-0 text-center">
                  <div className="flex items-center justify-center gap-1.5 mb-1.5">
                    {EXPERIENCE_GROUNDS.map((item, idx) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setActiveGroundIdx(idx)}
                        aria-label={`View ${item.title}`}
                        className={`h-1.5 rounded-full transition-all cursor-pointer ${
                          idx === activeGroundIdx ? 'w-5 bg-[#134734]' : 'w-1.5 bg-[#134734]/25'
                        }`}
                      />
                    ))}
                  </div>
                  <h3 className="font-serif-editorial text-xl font-semibold text-[#132A1E] truncate">
                    {activeGround.title}
                  </h3>
                  <p className="text-xs text-[#4A5D52] mt-0.5 leading-relaxed">
                    {activeGround.description}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    setActiveGroundIdx((prev) => (prev + 1) % EXPERIENCE_GROUNDS.length)
                  }
                  aria-label="Next ground"
                  className="w-10 h-10 rounded-full bg-[#E9EFEA] hover:bg-[#134734] text-[#134734] hover:text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Desktop (lg+): Stacked Interactive Selector Cards */}
            <div className="hidden lg:block space-y-3.5">
              {EXPERIENCE_GROUNDS.map((item, idx) => {
                const Icon = item.icon;
                const isSelected = idx === activeGroundIdx;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onMouseEnter={() => setActiveGroundIdx(idx)}
                    onClick={() => setActiveGroundIdx(idx)}
                    className={`group w-full text-left rounded-2xl p-5 hover:-translate-y-1 hover:border-[#1C6E4F]/50 hover:shadow-xl transition-all duration-300 ease-out border relative overflow-hidden cursor-pointer ${
                      isSelected
                        ? 'bg-white border-[#1C6E4F]/40 shadow-lg shadow-[#132A1E]/5 ring-1 ring-[#1C6E4F]/20'
                        : 'bg-white/60 hover:bg-white border-[#132A1E]/10 opacity-85 hover:opacity-100'
                    }`}
                  >
                    {/* Animated Progress Bar when active & auto-cycling */}
                    {isSelected && !autoCyclePaused && (
                      <div className="absolute top-0 left-0 h-0.5 bg-[#1C6E4F] animate-progress-bar" />
                    )}
                    {isSelected && autoCyclePaused && (
                      <div className="absolute top-0 left-0 h-0.5 w-full bg-[#1C6E4F]" />
                    )}

                    <div className="flex items-start gap-4">
                      <div
                        className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform ${
                          isSelected
                            ? 'bg-[#134734] text-white'
                            : 'bg-[#E9EFEA] text-[#134734]'
                        }`}
                      >
                        <Icon className="w-5 h-5" />
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="font-serif-editorial text-xl sm:text-2xl font-semibold text-[#132A1E]">
                            {item.title}
                          </h3>
                          <ChevronRight
                            className={`w-4 h-4 shrink-0 transition-transform ${
                              isSelected ? 'text-[#1C6E4F] translate-x-0.5' : 'text-[#7A8C82]'
                            }`}
                          />
                        </div>
                        <p className="text-xs sm:text-sm text-[#4A5D52] mt-1.5 leading-relaxed">
                          {item.description}
                        </p>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Bottom Action Footer */}
            <div className="rounded-2xl bg-[#EBF1EC] border border-[#134734]/12 p-4 sm:p-5 flex items-center justify-between gap-4">
              <div>
                <p className="text-xs font-semibold text-[#134734]">Not sure which date is open?</p>
                <p className="text-xs text-[#4A5D52] mt-0.5">
                  Ask AI Support for open pool and camping dates.
                </p>
              </div>
              <button
                onClick={() => setChatOpen(true)}
                className="shrink-0 px-4 py-2.5 rounded-full bg-[#134734] hover:bg-[#1B5E45] text-white text-xs font-semibold transition cursor-pointer"
              >
                Check Dates
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 4. REDESIGNED: AROUND THE SANCTUARY (BENTO + LIGHTBOX) ==================== */}
      <section
        id="sanctuary"
        className="py-20 sm:py-28 bg-[#EFECE4] border-y border-[#132A1E]/8"
      >
        <div className="max-w-7xl mx-auto px-5 sm:px-8">
          {/* Header + Filter Pills */}
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-10">
            <div>
              <span className="font-sans-ui text-xs font-semibold tracking-[0.2em] text-[#1C6E4F] uppercase">
                Vistas &amp; Spaces
              </span>
              <h2 className="font-serif-editorial text-4xl sm:text-5xl font-semibold text-[#132A1E] mt-2">
                Around Mt. Igbobolo
              </h2>
              <p className="font-sans-ui text-sm sm:text-base text-[#4A5D52] mt-2 max-w-xl">
                See the pool, ridge trails, bamboo huts, and open views.
              </p>
            </div>

            {/* Interactive Category Filter Tabs */}
            <div
              role="tablist"
              aria-label="Filter gallery spaces"
              className="flex flex-wrap gap-2 font-sans-ui"
            >
              {[
                { id: 'all', label: 'All Spaces' },
                { id: 'pool', label: 'Waters & Pool' },
                { id: 'trails', label: 'Trails & Vistas' },
                { id: 'huts', label: 'Huts & Harvest' }
              ].map((tab) => {
                const active = galleryFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    role="tab"
                    aria-selected={active}
                    onClick={() => setGalleryFilter(tab.id)}
                    className={`px-4 py-2 rounded-full text-xs font-semibold transition-all cursor-pointer ${
                      active
                        ? 'bg-[#134734] text-white shadow-sm'
                        : 'bg-white/75 text-[#374B40] hover:bg-white border border-[#132A1E]/10'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Curated Architectural Bento Grid */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
            {getFilteredGallery().map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setLightboxItem(item)}
                className={`group relative h-56 md:h-auto rounded-3xl overflow-hidden text-left bg-[#17281F] shadow-md hover:shadow-xl transition-all duration-500 focus:outline-none focus-visible:ring-4 focus-visible:ring-[#1C6E4F] cursor-pointer ${
                  galleryFilter === 'all' ? item.span : 'md:col-span-6 md:min-h-[300px]'
                }`}
              >
                <img
                  src={item.image}
                  alt={item.title}
                  loading="lazy"
                  className="absolute inset-0 md:static w-full h-full object-cover object-center transition-transform duration-700 ease-out group-hover:scale-105"
                />

                {/* Balanced Gradient Vignette */}
                <div className="absolute inset-0 bg-gradient-to-t from-[#0B1E14]/90 via-[#0B1E14]/20 to-transparent opacity-85 group-hover:opacity-95 transition-opacity" />

                {/* Top Right Expand Icon */}
                <div className="absolute top-4 right-4 w-9 h-9 rounded-full bg-black/35 backdrop-blur-md border border-white/20 text-white flex items-center justify-center opacity-80 group-hover:opacity-100 group-hover:bg-white group-hover:text-[#132A1E] transition-all">
                  <ArrowUpRight className="w-4 h-4" />
                </div>

                {/* Bottom Editorial Caption */}
                <div className="absolute bottom-0 inset-x-0 p-5 sm:p-6 text-white">
                  <div className="flex items-center gap-2 font-sans-ui text-[11px] font-semibold tracking-[0.16em] text-[#8CE0B8] uppercase">
                    <span>{item.tag}</span>
                    <span>•</span>
                    <span className="text-white/75 font-normal tracking-normal normal-case">
                      {item.location}
                    </span>
                  </div>

                  <h3 className="font-serif-editorial text-2xl sm:text-[26px] font-semibold leading-snug mt-1">
                    {item.title}
                  </h3>

                  <p className="font-sans-ui text-xs sm:text-sm text-white/80 mt-1.5 line-clamp-2 max-w-lg transform translate-y-1 opacity-90 group-hover:translate-y-0 group-hover:opacity-100 transition-all duration-300">
                    {item.caption}
                  </p>
                </div>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* ==================== 5. GUEST REVIEWS SECTION ==================== */}
      <section id="reviews" className="py-20 sm:py-28 px-5 sm:px-8 max-w-7xl mx-auto">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-12">
          <div>
            <span className="font-sans-ui text-xs font-semibold tracking-[0.2em] text-[#1C6E4F] uppercase">
              Visitor Stories
            </span>
            <h2 className="font-serif-editorial text-4xl sm:text-5xl font-semibold text-[#132A1E] mt-2">
              Guest Reviews
            </h2>
          </div>
          <p className="font-sans-ui text-sm text-[#4A5D52]">
            {reviews.length} verified stories from recent hikers and families
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Review Submission Card */}
          <form
            onSubmit={handleReviewSubmit}
            className="lg:col-span-5 bg-white rounded-3xl p-6 sm:p-8 border border-[#132A1E]/10 shadow-sm font-sans-ui"
          >
            <h3 className="font-serif-editorial text-2xl sm:text-3xl font-semibold text-[#132A1E]">
              Share Your Visit
            </h3>
            <p className="text-xs sm:text-sm text-[#4A5D52] mt-1 mb-6">
              Rate your visit from 1 to 5 stars below.
            </p>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#132A1E] mb-1.5">
                  Your Name *
                </label>
                <input
                  type="text"
                  required
                  value={reviewForm.name}
                  onChange={(e) => setReviewForm({ ...reviewForm, name: e.target.value })}
                  placeholder="e.g., Andrea Reyes"
                  className="w-full px-4 py-2.5 rounded-xl border border-[#132A1E]/15 text-sm focus:outline-none focus:border-[#1C6E4F]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#132A1E] mb-1.5">
                  Star Rating *
                </label>
                <div className="flex items-center gap-2">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => { setReviewForm({ ...reviewForm, rating: star }); setStarError(false); }}
                      aria-label={`Rate ${star} stars`}
                      className={`w-10 h-10 rounded-xl border flex items-center justify-center transition cursor-pointer ${
                        reviewForm.rating >= star
                          ? 'bg-amber-50 border-amber-400 text-amber-500'
                          : 'bg-white border-gray-200 text-gray-300'
                      }`}
                    >
                      <Star className="w-4 h-4 fill-current" />
                    </button>
                  ))}
                  <span className="text-xs font-medium text-[#4A5D52] ml-2">
                    {reviewForm.rating === 0 ? 'Select a rating' : `${reviewForm.rating} / 5`}
                  </span>
                </div>
                {starError && (
                  <p className="text-xs text-red-500 mt-1.5">Please select a star rating before publishing.</p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#132A1E] mb-1.5">
                  Review Description *
                </label>
                <textarea
                  rows={3}
                  required
                  maxLength={500}
                  value={reviewForm.comment}
                  onChange={(e) => setReviewForm({ ...reviewForm, comment: e.target.value })}
                  placeholder="Share what stood out during your visit to the pool, trails, or huts..."
                  className="w-full px-4 py-2.5 rounded-xl border border-[#132A1E]/15 text-sm focus:outline-none focus:border-[#1C6E4F]"
                />
              </div>

              <button
                type="submit"
                className="w-full py-3 rounded-full bg-[#134734] hover:bg-[#1B5E45] text-white text-sm font-semibold transition cursor-pointer"
              >
                Publish Review
              </button>

              {reviewSubmitted && (
                <p className="text-xs text-[#1C6E4F] font-medium text-center">
                  Thank you! Your guest story is now live.
                </p>
              )}
            </div>
          </form>

          {/* Published Stories Feed */}
          <div className="lg:col-span-7 space-y-4 font-sans-ui">
            {reviews.map((rev) => (
              <div
                key={rev.id}
                className="bg-white rounded-3xl p-6 sm:p-7 border border-[#132A1E]/10 shadow-sm"
              >
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div className="min-w-0">
                    <h4 className="font-semibold text-[#132A1E] text-base">{rev.name}</h4>
                    <p className="text-xs text-[#5E7066] mt-0.5">
                      {rev.package} • {rev.date}
                    </p>
                  </div>
                  <div className="flex items-center gap-0.5 text-amber-500 shrink-0 pt-0.5">
                    {Array.from({ length: rev.rating }).map((_, i) => (
                      <Star key={i} className="w-4 h-4 fill-current" />
                    ))}
                  </div>
                </div>
                <p className="text-sm text-[#35473D] leading-relaxed">{rev.comment}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ==================== 6. CALL-TO-ACTION BANNER & FOOTER ==================== */}
      <section className="relative bg-[#113325] text-white overflow-hidden">
        <img
          src={HERO_IMAGE}
          alt=""
          aria-hidden="true"
          className="absolute inset-0 w-full h-full object-cover opacity-20 mix-blend-luminosity"
        />
        <div className="relative z-10 max-w-7xl mx-auto px-5 sm:px-8 py-16 sm:py-20 flex flex-col lg:flex-row lg:items-center justify-between gap-8 border-b border-white/10">
          <div className="max-w-xl">
            <span className="font-sans-ui text-xs font-semibold tracking-[0.2em] text-[#8CE0B8] uppercase">
              Plan Your Visit
            </span>
            <h2 className="font-serif-editorial text-4xl sm:text-5xl font-semibold mt-2">
              Ready to Visit Mt. Igbobolo?
            </h2>
            <p className="font-sans-ui text-sm sm:text-base text-white/80 mt-3 leading-relaxed">
              Open daily in Hamtic, Antique for swimming, hiking, and camping.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3.5 font-sans-ui">
            <button
              onClick={() => openBookingWithPackage('Overnight Camping & Kubo')}
              className="px-6 py-3.5 rounded-full bg-white text-[#132A1E] hover:bg-[#E7F0EC] font-semibold text-sm transition cursor-pointer"
            >
              Book a Reservation
            </button>
            <button
              onClick={() => setChatOpen(true)}
              className="px-6 py-3.5 rounded-full bg-white/10 hover:bg-white/20 border border-white/25 text-white font-medium text-sm transition cursor-pointer"
            >
              Check Open Dates
            </button>
          </div>
        </div>

        {/* Footer */}
        <footer className="relative z-10 bg-[#0B2118] py-12 px-5 sm:px-8 font-sans-ui">
          <div className="max-w-7xl mx-auto grid grid-cols-1 md:grid-cols-12 gap-8 text-sm text-white/75">
            <div className="md:col-span-6">
              <p className="font-serif-editorial text-2xl tracking-[0.18em] font-semibold text-white">
                IGBOBOLO
              </p>
              <p className="mt-2.5 max-w-sm text-xs sm:text-sm leading-relaxed text-white/65">
                Family-run mountain pool, hiking trails, and camp in Hamtic, Antique.
              </p>
            </div>

            <div className="md:col-span-3 space-y-2">
              <p className="text-xs font-semibold tracking-wider text-white uppercase">Explore</p>
              <ul className="space-y-1.5 text-xs sm:text-sm">
                <li>
                  <a href="#top" className="hover:text-white transition">
                    Home
                  </a>
                </li>
                <li>
                  <a href="#grounds" className="hover:text-white transition">
                    Pool &amp; Grounds
                  </a>
                </li>
                <li>
                  <a href="#sanctuary" className="hover:text-white transition">
                    Photo Gallery
                  </a>
                </li>
                <li>
                  <button
                    onClick={() => setTrackOpen(true)}
                    className="hover:text-white transition cursor-pointer"
                  >
                    Track Reference ID
                  </button>
                </li>
              </ul>
            </div>

            <div className="md:col-span-3 space-y-2">
              <p className="text-xs font-semibold tracking-wider text-white uppercase">Contact</p>
              <p className="text-xs sm:text-sm">Mt. Igbobolo, Hamtic, Antique</p>
              <p className="text-xs sm:text-sm flex items-center gap-1.5">
                <Phone className="w-3.5 h-3.5 text-[#8CE0B8]" /> +63 966 633 5727
              </p>
              <p className="text-xs sm:text-sm flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-[#8CE0B8]" /> Mtigbobolo@gmail.com
              </p>
            </div>
          </div>
        </footer>
      </section>

      {/* ==================== 7. FLOATING ACTION CONTROLS (BACK TO TOP + AI CONCIERGE) ==================== */}
      <div className="fixed bottom-5 right-5 z-40 flex flex-col items-end gap-3 font-sans-ui">
        {scrolled && (
          <a
            href="#top"
            aria-label="Scroll back to top"
            className="w-11 h-11 rounded-full bg-[#132A1E]/90 hover:bg-[#134734] text-white border border-white/15 shadow-lg flex items-center justify-center transition"
          >
            <ArrowUp className="w-4 h-4" />
          </a>
        )}

        <button
          onClick={() => setChatOpen((prev) => !prev)}
          aria-label="Open AI Support"
          className="h-12 px-4 rounded-full bg-[#134734] hover:bg-[#1A5E45] text-white shadow-xl shadow-black/25 border border-white/15 flex items-center gap-2.5 transition-all cursor-pointer"
        >
          <MessageCircle className="w-5 h-5 text-[#8CE0B8]" />
          <span className="text-xs font-semibold hidden sm:inline">AI Support</span>
        </button>
      </div>

      {/* ==================== 8. LIGHTBOX MODAL FOR GALLERY ==================== */}
      {lightboxItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lightboxItem.title}
          className="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex items-center justify-center p-4 sm:p-8"
          onClick={() => setLightboxItem(null)}
        >
          <div
            className="relative max-w-5xl w-full bg-[#10241A] rounded-3xl overflow-hidden border border-white/15 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setLightboxItem(null)}
              aria-label="Close gallery view"
              className="absolute top-4 right-4 z-20 w-10 h-10 rounded-full bg-black/50 hover:bg-white text-white hover:text-[#132A1E] flex items-center justify-center transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="relative aspect-[16/10] bg-black">
              <img
                src={lightboxItem.image}
                alt={lightboxItem.title}
                className="w-full h-full object-cover"
              />
            </div>

            <div className="p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-white">
              <div>
                <span className="font-sans-ui text-xs font-semibold tracking-widest text-[#8CE0B8] uppercase">
                  {lightboxItem.tag} • {lightboxItem.location}
                </span>
                <h3 className="font-serif-editorial text-2xl sm:text-3xl font-semibold mt-1">
                  {lightboxItem.title}
                </h3>
                <p className="font-sans-ui text-sm text-white/80 mt-1">{lightboxItem.caption}</p>
              </div>

              <button
                onClick={() => {
                  setLightboxItem(null);
                  openBookingWithPackage('Day Tour & Pool Access');
                }}
                className="shrink-0 px-5 py-3 rounded-full bg-white text-[#132A1E] hover:bg-[#E7F0EC] font-sans-ui text-xs font-semibold transition cursor-pointer"
              >
                Reserve Visit
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== 9. GUEST RESERVATION MODAL (NO LOGIN REQUIRED) ==================== */}
      {bookingOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Guest Reservation Form"
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4 font-sans-ui"
          onClick={closeBookingModal}
        >
          <div
            ref={bookingDialogRef}
            className="bg-white rounded-3xl max-w-lg w-full p-6 sm:p-8 shadow-2xl border border-[#132A1E]/10 relative max-h-[92vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={closeBookingModal}
              disabled={bookingSubmitting}
              aria-label="Close reservation form"
              className="absolute top-5 right-5 w-9 h-9 rounded-full bg-gray-100 hover:bg-gray-200 flex items-center justify-center text-gray-600 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <X className="w-4 h-4" />
            </button>

            {bookingStep === 'form' ? (
              <form onSubmit={handleBookingSubmit} noValidate className="space-y-4">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#EBF3EE] text-[#134734] text-xs font-semibold">
                  <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  Guest Checkout — No Sign-Up Required
                </div>

                <h3 className="font-serif-editorial text-3xl font-semibold text-[#132A1E]">
                  Reserve Your Visit
                </h3>
                <p className="text-xs sm:text-sm text-[#4A5D52]">
                  Complete your details below to receive an instant booking reference code.
                </p>

                {/* Line 1: Full Name */}
                <div>
                  <label
                    htmlFor="booking-fullname"
                    className="block text-xs font-semibold text-[#132A1E] mb-1"
                  >
                    Full Name *
                  </label>
                  <input
                    id="booking-fullname"
                    type="text"
                    required
                    maxLength={120}
                    value={bookingForm.fullName}
                    onChange={(e) =>
                      setBookingForm((prev) => ({ ...prev, fullName: e.target.value }))
                    }
                    placeholder="Juan Dela Cruz"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:border-[#1C6E4F] focus:ring-2 focus:ring-[#1C6E4F]/15 transition-colors"
                  />
                </div>

                {/* Line 2: Email Address & Mobile Number */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="min-w-0">
                    <label
                      htmlFor="booking-email"
                      className="block text-xs font-semibold text-[#132A1E] mb-1"
                    >
                      Email Address *
                    </label>
                    <input
                      id="booking-email"
                      type="email"
                      required
                      maxLength={120}
                      value={bookingForm.email}
                      onChange={(e) =>
                        setBookingForm((prev) => ({ ...prev, email: e.target.value }))
                      }
                      placeholder="juan@example.com"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:border-[#1C6E4F] focus:ring-2 focus:ring-[#1C6E4F]/15 transition-colors"
                    />
                  </div>

                  <div className="min-w-0">
                    <label
                      htmlFor="booking-phone"
                      className="block text-xs font-semibold text-[#132A1E] mb-1"
                    >
                      Mobile Number *
                    </label>
                    <input
                      id="booking-phone"
                      type="tel"
                      required
                      maxLength={120}
                      value={bookingForm.phone}
                      onChange={(e) =>
                        setBookingForm((prev) => ({ ...prev, phone: e.target.value }))
                      }
                      placeholder="0917 123 4567"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:border-[#1C6E4F] focus:ring-2 focus:ring-[#1C6E4F]/15 transition-colors"
                    />
                  </div>
                </div>

                {/* Line 3: Experience Package (~65%) & Number of Guests (~35%) */}
                <div className="grid grid-cols-[minmax(0,13fr)_minmax(0,7fr)] gap-3 items-end">
                  <div className="min-w-0">
                    <label
                      htmlFor="booking-package"
                      className="block text-xs font-semibold text-[#132A1E] mb-1"
                    >
                      Experience Package
                    </label>
                    <select
                      id="booking-package"
                      value={bookingForm.packageType}
                      onChange={(e) =>
                        setBookingForm((prev) => ({ ...prev, packageType: e.target.value }))
                      }
                      className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:border-[#1C6E4F] focus:ring-2 focus:ring-[#1C6E4F]/15 transition-colors"
                    >
                      <option>Day Tour &amp; Pool Access</option>
                      <option>Sunrise Hike &amp; Ridge Pass</option>
                      <option>Overnight Camping &amp; Kubo</option>
                      <option>Private Whole-Grounds Event</option>
                    </select>
                  </div>

                  <div className="min-w-0">
                    <label
                      htmlFor="booking-guests"
                      className="block text-xs font-semibold text-[#132A1E] mb-1"
                    >
                      Number of Guests *
                    </label>
                    <input
                      id="booking-guests"
                      type="number"
                      min="1"
                      max="60"
                      required
                      placeholder="1"
                      value={bookingForm.guests}
                      onChange={(e) =>
                        setBookingForm((prev) => ({ ...prev, guests: e.target.value }))
                      }
                      className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:border-[#1C6E4F] focus:ring-2 focus:ring-[#1C6E4F]/15 transition-colors tabular-nums"
                    />
                  </div>
                </div>

                {/* Line 4: Automated Price Readout Pill */}
                {currentPricing && (
                  <output
                    id="booking-package-price"
                    htmlFor="booking-package booking-guests"
                    aria-live="polite"
                    aria-atomic="true"
                    className="-mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3.5 py-2.5 rounded-xl bg-[#F4F7F5] border border-[#134734]/15 text-xs select-none"
                  >
                    <span className="inline-flex items-center gap-1.5 text-[#4A5D52] font-medium">
                      <Tag className="w-3.5 h-3.5 text-[#1C6E4F] shrink-0" aria-hidden="true" />
                      <span className="tabular-nums">
                        {`${formatPHP(currentPricing.rate)} / ${currentPricing.unit}`}
                      </span>
                    </span>
                    <span className="font-semibold text-[#134734] tabular-nums">
                      {currentPricing.type === 'per-head'
                        ? `Estimated Total: ${formatPHP(estimatedTotal)}`
                        : `${formatPHP(currentPricing.rate)} Flat Rate`}
                    </span>
                  </output>
                )}

                {/* Line 5: Preferred Date Text Field */}
                <div>
                  <label
                    htmlFor="booking-date-text"
                    className="block text-xs font-semibold text-[#132A1E] mb-1"
                  >
                    Preferred Date *
                  </label>
                  <input
                    ref={dateInputRef}
                    id="booking-date-text"
                    type="text"
                    maxLength={120}
                    autoComplete="off"
                    value={dateText}
                    onChange={(e) => handleDateTextChange(e.target.value)}
                    onBlur={handleDateBlur}
                    placeholder="e.g., Dec 14, bukas, or buas"
                    aria-required="true"
                    aria-describedby="booking-date-status"
                    aria-invalid={dateStatus === 'error'}
                    className={`w-full px-3.5 py-2.5 rounded-xl border text-sm bg-white transition-colors focus:outline-none focus:ring-2 ${
                      dateStatus === 'valid'
                        ? 'border-emerald-600 focus:border-emerald-700 focus:ring-emerald-600/20'
                        : dateStatus === 'error'
                          ? 'border-red-500 focus:border-red-600 focus:ring-red-500/20'
                          : dateStatus === 'analyzing'
                            ? 'border-[#1C6E4F]/60 focus:border-[#1C6E4F] focus:ring-[#1C6E4F]/15'
                            : 'border-gray-200 focus:border-[#1C6E4F] focus:ring-[#1C6E4F]/15'
                    }`}
                  />
                  <input type="hidden" name="visitDate" value={bookingForm.visitDate} />
                </div>

                {/* Line 6: AI Date Analyzation Pill */}
                <div
                  id="booking-date-status"
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                  className={`-mt-2 min-h-[38px] px-3 py-2 rounded-xl border text-xs flex items-center justify-between gap-2 select-none transition-colors ${
                    dateStatus === 'valid'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800 font-medium'
                      : dateStatus === 'error'
                        ? 'bg-red-50 border-red-200 text-red-700 font-medium'
                        : dateStatus === 'analyzing'
                          ? 'bg-[#EFF6F3] border-[#1C6E4F]/20 text-[#134734] font-medium'
                          : 'bg-[#F7F9F8] border-[#132A1E]/10 text-[#4A5D52]'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {dateStatus === 'analyzing' && (
                      <>
                        <Loader2
                          className="w-3.5 h-3.5 text-[#1C6E4F] animate-spin motion-reduce:animate-none shrink-0"
                          aria-hidden="true"
                        />
                        <span>Analyzing date...</span>
                      </>
                    )}
                    {dateStatus === 'valid' && parsedDateInfo && (
                      <>
                        <CheckCircle2
                          className="w-3.5 h-3.5 text-emerald-600 shrink-0"
                          aria-hidden="true"
                        />
                        <span>Selected date: {parsedDateInfo.formattedDate}</span>
                      </>
                    )}
                    {dateStatus === 'error' && (
                      <>
                        <AlertCircle
                          className="w-3.5 h-3.5 text-red-600 shrink-0"
                          aria-hidden="true"
                        />
                        <span>{dateError}</span>
                      </>
                    )}
                    {dateStatus === 'idle' && (
                      <>
                        <Calendar
                          className="w-3.5 h-3.5 text-[#5E7066] shrink-0"
                          aria-hidden="true"
                        />
                        <span>Type a date in English, Tagalog, or Kinaray-a</span>
                      </>
                    )}
                  </div>
                  {dateStatus === 'error' && dateText.trim() && (
                    <button
                      type="button"
                      onClick={() => runDateAnalysis(dateText)}
                      className="shrink-0 px-2.5 py-1 rounded-lg bg-red-100 hover:bg-red-200 text-red-800 text-[11px] font-semibold transition-colors cursor-pointer"
                    >
                      Retry
                    </button>
                  )}
                </div>

                {dateStatus === 'valid' && BOOKED_DATES_DEMO.includes(bookingForm.visitDate) && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">
                    Note: {parsedDateInfo?.formattedDate || bookingForm.visitDate} has high overnight
                    demand. Day-tour pool slots may still be confirmed by our caretaker.
                  </div>
                )}

                {/* <!-- GCash Payment Option Section --> */}
                <div id="gcash-payment-section" className="pt-1" />

                {bookingSubmitError && (
                  <div
                    role="alert"
                    className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium flex items-start gap-2"
                  >
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{bookingSubmitError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={bookingSubmitting || dateStatus === 'analyzing'}
                  className="w-full py-3.5 rounded-full bg-[#134734] hover:bg-[#1B5E45] text-white font-semibold text-sm transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {(bookingSubmitting || dateStatus === 'analyzing') && (
                    <Loader2
                      className="w-4 h-4 animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                  )}
                  <span>
                    {bookingSubmitting
                      ? 'Submitting Reservation...'
                      : dateStatus === 'analyzing'
                        ? 'Analyzing date...'
                        : 'Generate Reservation Code'}
                  </span>
                </button>
              </form>
            ) : (
              <div className="text-center py-4 space-y-4">
                <div className="w-14 h-14 rounded-full bg-[#EBF3EE] text-[#1C6E4F] flex items-center justify-center mx-auto">
                  <CheckCircle2 className="w-8 h-8" aria-hidden="true" />
                </div>
                <h3
                  ref={bookingConfirmHeadingRef}
                  tabIndex={-1}
                  className="font-serif-editorial text-3xl font-semibold text-[#132A1E] focus:outline-none"
                >
                  Slot Held!
                </h3>
                <p className="text-xs sm:text-sm text-[#4A5D52]">
                  Save your reference ID below to track your reservation anytime without logging in:
                </p>
                <div className="p-4 rounded-2xl bg-[#F4F6F4] border border-[#134734]/20">
                  <p className="text-[11px] uppercase tracking-widest text-[#5E7066]">
                    Booking Reference Code
                  </p>
                  <p className="text-2xl font-bold text-[#134734] tracking-wider mt-1">
                    {generatedRef}
                  </p>
                </div>
                <div className="pt-2 flex flex-col sm:flex-row gap-2.5">
                  <a
                    href={ownerMessengerUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="flex-1 py-3 px-4 rounded-full bg-[#0068CC] hover:bg-[#0057AD] text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
                  >
                    Send Receipt on Messenger
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </a>
                  <button
                    type="button"
                    onClick={closeBookingModal}
                    className="py-3 px-5 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-800 text-xs font-semibold cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== 10. TRACK BOOKING LOOKUP MODAL ==================== */}
      {trackOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Track Reservation"
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4 font-sans-ui"
          onClick={() => setTrackOpen(false)}
        >
          <div
            className="bg-white rounded-3xl max-w-md w-full p-6 sm:p-8 shadow-2xl relative"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setTrackOpen(false)}
              aria-label="Close tracking modal"
              className="absolute top-5 right-5 w-9 h-9 rounded-full bg-gray-100 hover:bg-gray-200 flex items-center justify-center text-gray-600 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            <h3 className="font-serif-editorial text-3xl font-semibold text-[#132A1E]">
              Track Your Booking
            </h3>
            <p className="text-xs sm:text-sm text-[#4A5D52] mt-1 mb-5">
              Enter your reference code (e.g., <code className="font-semibold">MTB-2026-4821</code>) to check status.
            </p>

            <form onSubmit={handleTrackLookup} className="flex gap-2">
              <input
                type="text"
                required
                value={trackCodeInput}
                onChange={(e) => setTrackCodeInput(e.target.value)}
                placeholder="MTB-2026-XXXX"
                className="flex-1 px-4 py-2.5 rounded-xl border border-gray-200 text-sm uppercase focus:outline-none focus:border-[#1C6E4F]"
              />
              <button
                type="submit"
                className="px-5 py-2.5 rounded-xl bg-[#134734] text-white text-xs font-semibold hover:bg-[#1B5E45] cursor-pointer"
              >
                Lookup
              </button>
            </form>

            {trackedResult && (
              <div className="mt-5 p-4 rounded-2xl bg-[#F2F7F4] border border-[#1C6E4F]/25 space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#134734] text-sm">{trackedResult.code}</span>
                  <span className="px-2.5 py-0.5 rounded-full bg-[#1C6E4F] text-white font-semibold">
                    {trackedResult.status}
                  </span>
                </div>
                <p className="text-[#3A4D43]">Package: {trackedResult.package}</p>
                <p className="text-[#3A4D43]">
                  Date: {trackedResult.date} ({trackedResult.guests})
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== 11. AI SUPPORT + MESSENGER HANDOFF ==================== */}
      {chatOpen && (
        <div
          role="dialog"
          aria-label="Mt. Igbobolo AI Support"
          className="fixed bottom-20 right-5 z-50 w-[calc(100vw-2.5rem)] max-w-[380px] bg-white rounded-3xl shadow-2xl border border-[#132A1E]/15 overflow-hidden font-sans-ui flex flex-col"
        >
          {/* Header */}
          <div className="bg-[#134734] text-white px-4 py-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="relative w-9 h-9 rounded-full bg-white/15 flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4 text-[#8CE0B8]" />
                <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#8CE0B8] ring-2 ring-[#134734]" />
              </div>
              <p className="text-sm font-semibold tracking-wide truncate">AI Support</p>
            </div>
            <button
              onClick={() => setChatOpen(false)}
              aria-label="Close AI Support"
              className="w-8 h-8 rounded-full hover:bg-white/15 flex items-center justify-center shrink-0 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Messages */}
          <div className="p-4 h-64 overflow-y-auto space-y-3 bg-[#F9FAF8]">
            {messages.map((m, i) => (
              <div
                key={i}
                className={`flex ${m.sender === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-line ${
                    m.sender === 'user'
                      ? 'bg-[#134734] text-white rounded-tr-sm'
                      : 'bg-white border border-[#132A1E]/10 text-[#1D3026] rounded-tl-sm shadow-xs'
                  }`}
                >
                  {m.text}
                </div>
              </div>
            ))}
            {isTyping && (
              <div className="text-xs text-[#5E7066] italic px-1">Checking open dates...</div>
            )}
            <div ref={chatEndRef} />
          </div>

          {/* Quick Prompts */}
          <div className="px-4 py-2.5 bg-white border-t border-gray-100 flex flex-wrap gap-1.5">
            {['Is this weekend open?', 'Camping & pool rates?', 'Is Dec 25 available?'].map(
              (chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => handleSendChat(chip)}
                  className="px-3 py-1 rounded-full bg-[#EEF4F0] hover:bg-[#DCEAE1] text-[#134734] text-[11px] font-medium transition-colors cursor-pointer"
                >
                  {chip}
                </button>
              )
            )}
          </div>

          {/* Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSendChat();
            }}
            className="px-4 py-3 bg-white border-t border-gray-100 flex items-center gap-2"
          >
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Ask about dates or rates..."
              className="flex-1 min-w-0 h-9 text-xs px-3.5 rounded-full bg-gray-100 focus:outline-none focus:bg-white focus:ring-1 focus:ring-[#1C6E4F]"
            />
            <button
              type="submit"
              aria-label="Send message"
              className="w-9 h-9 rounded-full bg-[#134734] text-white flex items-center justify-center shrink-0 hover:bg-[#1B5E45] transition-colors cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>

          {/* Direct Messenger Escalation Bar */}
          <a
            href={ownerMessengerUrl}
            target="_blank"
            rel="noreferrer"
            className="px-4 py-3 bg-[#F0F7FF] hover:bg-[#E1F0FF] border-t border-blue-100 text-[#0066CC] text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
          >
            <span>Talk directly to Owner on Messenger</span>
            <ExternalLink className="w-3.5 h-3.5 shrink-0" />
          </a>
        </div>
      )}
    </div>
  );
}
