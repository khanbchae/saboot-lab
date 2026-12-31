/**
 * Verishard motion layer (UI v3).
 *
 * Pure presentation: canvas shard particles, cursor glow + trail,
 * magnetic buttons, 3D tilt cards, scroll reveal, animated counters,
 * click ripples, scroll progress and a shrinking header.
 *
 * Rules kept:
 * - No fake numbers: counters only animate real values already on screen
 *   (system parameters 10/6/4/256, or measured results passed in via
 *   data-count by the render functions).
 * - prefers-reduced-motion: no loop, no trail, everything visible at once.
 * - Touch devices: no cursor effects, fewer particles.
 * - One requestAnimationFrame loop total; pauses when the tab is hidden.
 */

import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const finePointer = window.matchMedia('(pointer: fine)');

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  angle: number;
  spin: number;
  hue: number; // 0 = teal accent, 1 = blue accent
  alpha: number;
  wobble: number;
}

interface TrailDot {
  x: number;
  y: number;
  life: number;
  size: number;
}

export function initMotion(): void {
  document.body.classList.add('motion-on');
  buildBackdrop();
  initScrollChrome();
  initRevealAndCounters();
  initParallax();
  initSpotlight();
  initGsapChoreography();
  initCursorRing();
  initV6();
  if (finePointer.matches && !reducedMotion.matches) {
    initCursor();
    initMagneticAndTilt();
    initRipples();
  } else if (!reducedMotion.matches) {
    initRipples();
  }
}

// ------------------------------------------------------------ backdrop
function buildBackdrop(): void {
  const canvas = document.createElement('canvas');
  canvas.id = 'bg-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.prepend(canvas);

  for (let i = 0; i < 3; i++) {
    const orb = document.createElement('div');
    orb.className = `orb orb-${i + 1}`;
    orb.setAttribute('aria-hidden', 'true');
    document.body.prepend(orb);
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  let width = 0;
  let height = 0;
  let particles: Particle[] = [];
  const trail: TrailDot[] = [];
  const mouse = { x: -9999, y: -9999, active: false };
  let raf = 0;
  let running = false;
  let lastTrail = 0;

  const accent = () =>
    getComputedStyle(document.documentElement)
      .getPropertyValue('--accent')
      .trim() || '#0d9488';
  const accent2 = () =>
    getComputedStyle(document.documentElement)
      .getPropertyValue('--accent2')
      .trim() || '#2563eb';
  let colorA = accent();
  let colorB = accent2();
  new MutationObserver(() => {
    colorA = accent();
    colorB = accent2();
  }).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  function resize(): void {
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cap = width < 640 ? 14 : 30;
    const count = Math.min(cap, Math.floor((width * height) / 52000));
    particles = Array.from({ length: count }, () => spawn(true));
  }

  function spawn(anywhere: boolean): Particle {
    return {
      x: Math.random() * width,
      y: anywhere ? Math.random() * height : height + 20,
      vx: (Math.random() - 0.5) * 0.35,
      vy: -(0.18 + Math.random() * 0.5),
      size: 1.5 + Math.random() * 3,
      angle: Math.random() * Math.PI,
      spin: (Math.random() - 0.5) * 0.02,
      hue: Math.random(),
      alpha: 0.10 + Math.random() * 0.22,
      wobble: Math.random() * Math.PI * 2,
    };
  }

  function drawShard(p: Particle): void {
    if (!ctx) return;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle);
    ctx.globalAlpha = p.alpha;
    ctx.fillStyle = p.hue < 0.6 ? colorA : colorB;
    const s = p.size;
    // Diamond shard shape.
    ctx.beginPath();
    ctx.moveTo(0, -s);
    ctx.lineTo(s * 0.72, 0);
    ctx.lineTo(0, s);
    ctx.lineTo(-s * 0.72, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function frame(now: number): void {
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);

    // Connecting lines between nearby shards.
    ctx.lineWidth = 1;
    for (let i = 0; i < particles.length; i++) {
      const a = particles[i] as Particle;
      for (let j = i + 1; j < particles.length; j++) {
        const b = particles[j] as Particle;
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const dist2 = dx * dx + dy * dy;
        if (dist2 < 130 * 130) {
          ctx.globalAlpha = 0.14 * (1 - Math.sqrt(dist2) / 130);
          ctx.strokeStyle = colorA;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;

    for (const p of particles) {
      p.wobble += 0.012;
      p.x += p.vx + Math.sin(p.wobble) * 0.22;
      p.y += p.vy;
      p.angle += p.spin;
      if (mouse.active) {
        const dx = p.x - mouse.x;
        const dy = p.y - mouse.y;
        const dist2 = dx * dx + dy * dy;
        if (dist2 < 150 * 150 && dist2 > 0.01) {
          const dist = Math.sqrt(dist2);
          const force = ((150 - dist) / 150) * 1.6;
          p.x += (dx / dist) * force;
          p.y += (dy / dist) * force;
        }
      }
      if (p.y < -24 || p.x < -30 || p.x > width + 30) {
        Object.assign(p, spawn(false));
      }
      drawShard(p);
    }

    // Cursor trail dots.
    for (let i = trail.length - 1; i >= 0; i--) {
      const dot = trail[i] as TrailDot;
      dot.life -= 0.035;
      dot.y -= 0.6;
      if (dot.life <= 0) {
        trail.splice(i, 1);
        continue;
      }
      ctx.globalAlpha = dot.life * 0.55;
      ctx.fillStyle = colorA;
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, dot.size * dot.life, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    if (running) raf = requestAnimationFrame(frame);
    void now;
  }

  function start(): void {
    if (running || reducedMotion.matches) return;
    running = true;
    raf = requestAnimationFrame(frame);
  }
  function stop(): void {
    running = false;
    cancelAnimationFrame(raf);
  }

  resize();
  if (reducedMotion.matches) {
    // One static frame, no motion.
    for (const p of particles) drawShard(p);
  } else {
    start();
  }

  let resizeTimer = 0;
  window.addEventListener(
    'resize',
    () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(resize, 160);
    },
    { passive: true },
  );
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else start();
  });
  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches) {
      stop();
      ctx.clearRect(0, 0, width, height);
      for (const p of particles) drawShard(p);
    } else {
      start();
    }
  });

  if (finePointer.matches) {
    window.addEventListener(
      'pointermove',
      (event) => {
        mouse.x = event.clientX;
        mouse.y = event.clientY;
        mouse.active = true;
        const now = performance.now();
        if (!reducedMotion.matches && now - lastTrail > 24) {
          lastTrail = now;
          trail.push({
            x: event.clientX + (Math.random() - 0.5) * 8,
            y: event.clientY + (Math.random() - 0.5) * 8,
            life: 1,
            size: 2.5 + Math.random() * 3,
          });
          if (trail.length > 42) trail.shift();
        }
        // Gentle parallax on the background grid.
        document.documentElement.style.setProperty(
          '--px',
          `${((event.clientX / Math.max(width, 1)) - 0.5) * 18}px`,
        );
        document.documentElement.style.setProperty(
          '--py',
          `${((event.clientY / Math.max(height, 1)) - 0.5) * 18}px`,
        );
      },
      { passive: true },
    );
    document.addEventListener('pointerleave', () => {
      mouse.active = false;
    });
  }
}

// ------------------------------------------------------------ cursor glow
function initCursor(): void {
  const glow = document.createElement('div');
  glow.className = 'cursor-glow';
  glow.setAttribute('aria-hidden', 'true');
  document.body.append(glow);

  let targetX = -400;
  let targetY = -400;
  let x = -400;
  let y = -400;
  let raf = 0;
  let active = false;

  const loop = () => {
    x += (targetX - x) * 0.16;
    y += (targetY - y) * 0.16;
    glow.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
    if (Math.abs(targetX - x) > 0.4 || Math.abs(targetY - y) > 0.4) {
      raf = requestAnimationFrame(loop);
    } else {
      active = false;
    }
  };

  window.addEventListener(
    'pointermove',
    (event) => {
      targetX = event.clientX;
      targetY = event.clientY;
      glow.classList.add('on');
      if (!active) {
        active = true;
        raf = requestAnimationFrame(loop);
      }
    },
    { passive: true },
  );
  document.addEventListener('pointerleave', () => glow.classList.remove('on'));
  window.addEventListener('pointerdown', () => glow.classList.add('press'));
  window.addEventListener('pointerup', () => glow.classList.remove('press'));
  void raf;
}

// ------------------------------------------------- magnetic + tilt + glare
function initMagneticAndTilt(): void {
  const tiltSelector = '.node, .claim, .stat-card, .notice, .drop-zone, .bento-card, .tile';
  let currentButton: HTMLElement | null = null;
  let currentCard: HTMLElement | null = null;

  const resetButton = () => {
    if (currentButton) currentButton.style.transform = '';
    currentButton = null;
  };
  const resetCard = () => {
    if (currentCard) {
      currentCard.style.transition = 'transform .45s cubic-bezier(.22,1,.36,1)';
      currentCard.style.transform = '';
      currentCard.classList.remove('tilting');
    }
    currentCard = null;
  };

  document.addEventListener(
    'pointermove',
    (event) => {
      const target = event.target as HTMLElement;

      const button = target.closest<HTMLElement>('button');
      if (button !== currentButton) resetButton();
      if (button && !button.hasAttribute('disabled')) {
        currentButton = button;
        const rect = button.getBoundingClientRect();
        const dx = event.clientX - (rect.left + rect.width / 2);
        const dy = event.clientY - (rect.top + rect.height / 2);
        const pullX = Math.max(-5, Math.min(5, dx * 0.16));
        const pullY = Math.max(-4, Math.min(4, dy * 0.22));
        button.style.transform = `translate(${pullX}px, ${pullY - 1}px)`;
      }

      const card = target.closest<HTMLElement>(tiltSelector);
      if (card !== currentCard) resetCard();
      if (card) {
        currentCard = card;
        const rect = card.getBoundingClientRect();
        const px = (event.clientX - rect.left) / rect.width;
        const py = (event.clientY - rect.top) / rect.height;
        card.classList.add('tilting');
        card.style.transition = 'transform .08s ease-out';
        card.style.setProperty('--mx', `${px * 100}%`);
        card.style.setProperty('--my', `${py * 100}%`);
        const rotateY = (px - 0.5) * 9;
        const rotateX = (0.5 - py) * 9;
        card.style.transform =
          `perspective(760px) rotateX(${rotateX.toFixed(2)}deg) ` +
          `rotateY(${rotateY.toFixed(2)}deg) translateY(-2px)`;
      }
    },
    { passive: true },
  );
  document.addEventListener('pointerleave', () => {
    resetButton();
    resetCard();
  });
}

// ---------------------------------------------------------------- ripples
function initRipples(): void {
  document.addEventListener('pointerdown', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>(
      'button',
    );
    if (!button || button.hasAttribute('disabled')) return;
    const rect = button.getBoundingClientRect();
    const ripple = document.createElement('span');
    ripple.className = 'ripple';
    const size = Math.max(rect.width, rect.height) * 2;
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${event.clientX - rect.left - size / 2}px`;
    ripple.style.top = `${event.clientY - rect.top - size / 2}px`;
    button.classList.add('has-ripple');
    button.append(ripple);
    window.setTimeout(() => ripple.remove(), 650);
  });
}

// ------------------------------------------- scroll progress + header
function initScrollChrome(): void {
  const bar = document.createElement('div');
  bar.className = 'scroll-progress';
  bar.setAttribute('aria-hidden', 'true');
  document.body.append(bar);
  const topbar = document.querySelector('.topbar');

  let ticking = false;
  const update = () => {
    ticking = false;
    const max =
      document.documentElement.scrollHeight - window.innerHeight;
    const ratio = max > 0 ? window.scrollY / max : 0;
    bar.style.transform = `scaleX(${Math.min(1, Math.max(0, ratio))})`;
    topbar?.classList.toggle('scrolled', window.scrollY > 24);
  };
  window.addEventListener(
    'scroll',
    () => {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(update);
      }
    },
    { passive: true },
  );
  update();
}

// --------------------------------------------- reveal + animated counters
function animateCounter(element: HTMLElement): void {
  const target = Number(element.dataset.count);
  if (!Number.isFinite(target)) return;
  const decimals = Number(element.dataset.decimals ?? 0);
  const suffix = element.dataset.suffix ?? '';
  const prefix = element.dataset.prefix ?? '';
  const finalText = `${prefix}${target.toFixed(decimals)}${suffix}`;
  element.setAttribute('aria-label', finalText);
  if (reducedMotion.matches) {
    element.textContent = finalText;
    return;
  }
  const duration = 1100;
  const start = performance.now();
  const tick = (now: number) => {
    const progress = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    element.textContent = `${prefix}${(target * eased).toFixed(decimals)}${suffix}`;
    if (progress < 1) requestAnimationFrame(tick);
    else element.textContent = finalText;
  };
  requestAnimationFrame(tick);
}

function initRevealAndCounters(): void {
  const revealSelector =
    '.notice, .stats, .tabs, section[role="tabpanel"], footer, ' +
    '.claim, .table-scroll, .verdict, .success, .failure, .stat-card, .bento-card, .hero-copy, .hero-visual';
  const seen = new WeakSet<Element>();

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const element = entry.target as HTMLElement;
        element.classList.add('revealed');
        element
          .querySelectorAll<HTMLElement>('[data-count]:not([data-counted])')
          .forEach((counter) => {
            counter.dataset.counted = '1';
            animateCounter(counter);
          });
        if (element.matches('[data-count]') && !element.dataset.counted) {
          element.dataset.counted = '1';
          animateCounter(element);
        }
        observer.unobserve(element);
      }
    },
    { threshold: 0.12, rootMargin: '0px 0px -4% 0px' },
  );

  const register = (root: ParentNode) => {
    root.querySelectorAll<HTMLElement>(revealSelector).forEach((element) => {
      if (seen.has(element)) return;
      seen.add(element);
      if (reducedMotion.matches) {
        element.classList.add('revealed');
        element
          .querySelectorAll<HTMLElement>('[data-count]:not([data-counted])')
          .forEach((counter) => {
            counter.dataset.counted = '1';
            animateCounter(counter);
          });
      } else {
        element.classList.add('reveal');
        observer.observe(element);
      }
    });
    // Counters that live outside reveal containers.
    root
      .querySelectorAll<HTMLElement>('[data-count]:not([data-counted])')
      .forEach((counter) => {
        if (!counter.closest(revealSelector)) observer.observe(counter);
      });
  };

  register(document);
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      mutation.addedNodes.forEach((node) => {
        if (node instanceof HTMLElement) register(node.parentNode ?? node);
      });
    }
  }).observe(document.body, { childList: true, subtree: true });
}

// ------------------------------------------------- v4 parallax layers
function initParallax(): void {
  if (reducedMotion.matches) return;
  const hero = document.querySelector<HTMLElement>('.hero');
  const layers: Array<[string, number]> = [
    ['.hero-mesh', 26], ['.hero-grid', 12], ['.hero-copy', -8],
    ['.hero-visual', 18], ['.shard-orbit', 30], ['.hero-tiles', -14],
  ];
  let tx=0, ty=0, cx=0, cy=0, raf=0, active=false;
  const loop=()=>{
    cx+=(tx-cx)*0.06; cy+=(ty-cy)*0.06;
    for(const [sel,depth] of layers){
      const el=document.querySelector<HTMLElement>(sel);
      if(el) el.style.transform=`translate3d(${(cx*depth).toFixed(1)}px,${(cy*depth).toFixed(1)}px,0)`;
    }
    if(Math.abs(tx-cx)>0.001||Math.abs(ty-cy)>0.001) raf=requestAnimationFrame(loop);
    else active=false;
  };
  const kick=()=>{ if(!active){active=true;raf=requestAnimationFrame(loop);} };
  if(finePointer.matches){
    window.addEventListener('pointermove',(e)=>{
      tx=e.clientX/Math.max(window.innerWidth,1)-0.5;
      ty=e.clientY/Math.max(window.innerHeight,1)-0.5; kick();
    },{passive:true});
  }
  // Scroll parallax: hero drifts slower than page, marquee speeds with scroll.
  let ticking=false;
  window.addEventListener('scroll',()=>{
    if(ticking) return; ticking=true;
    requestAnimationFrame(()=>{
      ticking=false;
      const y=window.scrollY;
      if(hero && y<window.innerHeight*1.2){
        hero.style.setProperty('--scroll', `${y}px`);
      }
      document.documentElement.style.setProperty('--scroll-y', `${y}px`);
    });
  },{passive:true});
  void raf;
}

// ------------------------------------------------- v5 spotlight + heading reveal
function initSpotlight(): void {
  if (reducedMotion.matches || !finePointer.matches) return;
  document.addEventListener('pointermove', (e) => {
    const card = (e.target as HTMLElement).closest<HTMLElement>(
      '.drill-box,.bento-card,.step,.claim',
    );
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${((e.clientX - r.left) / r.width) * 100}%`);
    card.style.setProperty('--my', `${((e.clientY - r.top) / r.height) * 100}%`);
  }, { passive: true });
}


// ------------------------------------------- v5.1 GSAP choreography (Riwaq standard)
// Riwaq-style: cinematic hero timeline, floating objects with individual
// rhythm, scroll-triggered reveals, velocity-reactive marquee/skew,
// custom cursor ring with lag, intro shard assembly. Presentation only.
function initGsapChoreography(): void {
  if (reducedMotion.matches) return;
  gsap.registerPlugin(ScrollTrigger);

  // Intro: 10 shard chips assemble, then curtain lifts.
  const intro = document.createElement('div');
  intro.className = 'intro-curtain';
  intro.setAttribute('aria-hidden', 'true');
  intro.innerHTML =
    '<div class="intro-shards">' +
    Array.from({ length: 10 }, (_, i) => `<span style="--i:${i}">${i + 1}</span>`).join('') +
    '</div><p>VERISHARD</p>';
  document.body.appendChild(intro);
  const introTl = gsap.timeline({ onComplete: () => intro.remove() });
  introTl
    .fromTo('.intro-shards span',
      { x: () => gsap.utils.random(-260, 260), y: () => gsap.utils.random(-180, 180), rotation: () => gsap.utils.random(-160, 160), opacity: 0, scale: 0.4 },
      { x: 0, y: 0, rotation: 0, opacity: 1, scale: 1, duration: 0.85, stagger: 0.055, ease: 'back.out(1.7)' })
    .fromTo('.intro-curtain p', { opacity: 0, letterSpacing: '0.9em' },
      { opacity: 1, letterSpacing: '0.42em', duration: 0.5, ease: 'power3.out' }, '-=0.35')
    .to(intro, { yPercent: -100, duration: 0.75, ease: 'power4.inOut', delay: 0.25 });

  // Hero timeline after curtain.
  gsap.timeline({ delay: 1.55, defaults: { ease: 'power3.out' } })
    .fromTo('.hero-eyebrow', { y: 26, opacity: 0 }, { y: 0, opacity: 1, duration: 0.7 })
    .fromTo('.hero-title .word',
      { y: 90, opacity: 0, rotateX: -55, transformOrigin: '50% 100%' },
      { y: 0, opacity: 1, rotateX: 0, duration: 1.05, stagger: 0.13, ease: 'back.out(1.4)' }, '-=0.4')
    .fromTo('.hero-sub', { y: 34, opacity: 0 }, { y: 0, opacity: 1, duration: 0.8 }, '-=0.55')
    .fromTo('.badges span', { y: 20, opacity: 0, scale: 0.85 },
      { y: 0, opacity: 1, scale: 1, duration: 0.55, stagger: 0.07, ease: 'back.out(2)' }, '-=0.45')
    .fromTo('.hero-cta button', { y: 26, opacity: 0 },
      { y: 0, opacity: 1, duration: 0.65, stagger: 0.12 }, '-=0.3')
    .fromTo('.hero-tiles .tile',
      { scale: 0, opacity: 0, rotation: () => gsap.utils.random(-50, 50) },
      { scale: 1, opacity: 1, rotation: 0, duration: 0.8, stagger: { each: 0.07, from: 'center' }, ease: 'elastic.out(1, 0.55)' }, '-=0.7')
    .fromTo('.shard-core', { scale: 0.5, opacity: 0 },
      { scale: 1, opacity: 1, duration: 0.9, ease: 'elastic.out(1, 0.5)' }, '-=0.8');

  // Floating tiles: each its own rhythm, like Riwaq's floating books.
  document.querySelectorAll<HTMLElement>('.hero-tiles .tile').forEach((tile, i) => {
    gsap.to(tile, {
      y: gsap.utils.random(-16, -8), rotation: gsap.utils.random(-5, 5),
      duration: gsap.utils.random(2.2, 3.6), delay: 2.4 + i * 0.12,
      repeat: -1, yoyo: true, ease: 'sine.inOut',
    });
  });
  gsap.to('.shard-core', { y: -12, duration: 2.8, repeat: -1, yoyo: true, ease: 'sine.inOut', delay: 2.6 });
  gsap.to('.orbit-ring.r1', { rotation: 360, duration: 46, repeat: -1, ease: 'none' });
  gsap.to('.orbit-ring.r2', { rotation: -360, duration: 64, repeat: -1, ease: 'none' });
  gsap.to('.orbit-ring.r3', { rotation: 360, duration: 88, repeat: -1, ease: 'none' });

  // Hero scroll-out: copy drifts up and fades, visual scales — depth.
  gsap.to('.hero-copy', {
    y: -90, opacity: 0.25, ease: 'none',
    scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true },
  });
  gsap.to('.hero-visual', {
    y: 70, scale: 0.92, ease: 'none',
    scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true },
  });

  // Section reveals with stagger.
  gsap.utils.toArray<HTMLElement>('.bento-card, .stat-card, .step, .claim, .faq').forEach((card) => {
    gsap.fromTo(card,
      { y: 56, opacity: 0, rotateX: 7, transformOrigin: '50% 100%' },
      { y: 0, opacity: 1, rotateX: 0, duration: 0.95, ease: 'power3.out',
        scrollTrigger: { trigger: card, start: 'top 92%', once: true } });
  });
  gsap.utils.toArray<HTMLElement>('main h2').forEach((h) => {
    gsap.fromTo(h, { x: -44, opacity: 0 },
      { x: 0, opacity: 1, duration: 0.85, ease: 'power3.out',
        scrollTrigger: { trigger: h, start: 'top 94%', once: true } });
  });

  // Marquee velocity + scroll skew: page reacts to scroll speed.
  const skewSetter = gsap.quickSetter('.bento-card, .step', 'skewY', 'deg');
  const clampSkew = gsap.utils.clamp(-4, 4);
  ScrollTrigger.create({
    onUpdate: (self) => {
      const skew = clampSkew(self.getVelocity() / -320);
      skewSetter(skew);
      gsap.to('.bento-card, .step', { skewY: 0, duration: 0.7, ease: 'power3.out', overwrite: 'auto' });
      const track = document.querySelector<HTMLElement>('.marquee-track');
      if (track) track.style.animationDuration = `${Math.max(4, 26 - Math.abs(self.getVelocity()) / 220)}s`;
    },
  });

  // Tab panels: children cascade in.
  document.querySelectorAll<HTMLButtonElement>('.tabs [data-screen]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const panel = document.getElementById(`screen-${btn.dataset.screen}`);
      if (!panel) return;
      gsap.fromTo(panel.children,
        { y: 30, opacity: 0 },
        { y: 0, opacity: 1, duration: 0.65, stagger: 0.06, ease: 'power3.out', clearProps: 'transform' });
      ScrollTrigger.refresh();
    });
  });
}

// Custom cursor: dot follows instantly, ring lags with physics, grows
// over interactive elements. Native cursor stays visible.
function initCursorRing(): void {
  if (reducedMotion.matches || !finePointer.matches) return;
  const dot = document.createElement('div');
  dot.className = 'cursor-dot';
  const ring = document.createElement('div');
  ring.className = 'cursor-ring';
  dot.setAttribute('aria-hidden', 'true');
  ring.setAttribute('aria-hidden', 'true');
  document.body.append(dot, ring);
  const ringX = gsap.quickTo(ring, 'x', { duration: 0.42, ease: 'power3' });
  const ringY = gsap.quickTo(ring, 'y', { duration: 0.42, ease: 'power3' });
  window.addEventListener('pointermove', (e) => {
    gsap.set(dot, { x: e.clientX, y: e.clientY });
    ringX(e.clientX);
    ringY(e.clientY);
    const interactive = (e.target as HTMLElement).closest(
      'button, a, summary, input, .tile, .node, [role="tab"]',
    );
    gsap.to(ring, {
      scale: interactive ? 2.1 : 1,
      opacity: interactive ? 0.95 : 0.65,
      duration: 0.35, ease: 'power3.out', overwrite: 'auto',
    });
    gsap.to(dot, { scale: interactive ? 0.5 : 1, duration: 0.25, overwrite: 'auto' });
  }, { passive: true });
  window.addEventListener('pointerdown', () =>
    gsap.fromTo(ring, { scale: 0.75 }, { scale: 1, duration: 0.5, ease: 'elastic.out(1,0.4)' }));
}

/* ================= v6 world-class motion =================
   Researched standard, not fast movement:
   - Riwaq (Obaid's site): glyphs drift upward, part around cursor,
     ride scroll kick, burst on success; depth soft/crisp; governor.
   - Apple: pinned section, scroll is the playhead (scrub, reversible).
   - Stripe: mesh gradient, easing cubic-bezier(.2,1,.2,1) ~800ms,
     transform/opacity only.
   - Linear: quiet micro-interactions, press scale .97, edge glow.
   - Awwwards SOTD: Lenis + ScrollTrigger, line-mask headlines,
     DrawSVG lines synced to scroll, velocity blur/chromatic shift,
     metric drum counters, SplitText/Flip choreography. */
import Lenis from 'lenis';
import { SplitText } from 'gsap/SplitText';
import { DrawSVGPlugin } from 'gsap/DrawSVGPlugin';
import { ScrambleTextPlugin } from 'gsap/ScrambleTextPlugin';
import { Flip } from 'gsap/Flip';

const EXPO = 'expo.out';

function initV6(): void {
  if (reducedMotion.matches) return;
  gsap.registerPlugin(ScrollTrigger, SplitText, DrawSVGPlugin, ScrambleTextPlugin, Flip);

  // Lenis inertial smooth scroll, driven by GSAP ticker (Awwwards std).
  const lenis = new Lenis({ duration: 1.25, easing: (t: number) => Math.min(1, 1.001 - Math.pow(2, -10 * t)) });
  lenis.on('scroll', ScrollTrigger.update);
  gsap.ticker.add((time: number) => lenis.raf(time * 1000));
  gsap.ticker.lagSmoothing(0);
  document.querySelectorAll<HTMLButtonElement>('[data-goto]').forEach((b) =>
    b.addEventListener('click', () => {
      const tabs = document.querySelector('.tabs');
      if (tabs) lenis.scrollTo(tabs as HTMLElement, { offset: -90, duration: 1.4 });
    }));

  // SplitText line-mask reveal for section headings (AUGE/Sparkk style).
  document.querySelectorAll<HTMLElement>('main h2').forEach((h) => {
    const split = new SplitText(h, { type: 'lines', mask: 'lines' });
    gsap.from(split.lines, {
      yPercent: 115, duration: 1.15, stagger: 0.09, ease: EXPO,
      scrollTrigger: { trigger: h, start: 'top 92%', once: true },
    });
  });

  // Scramble decode on hero eyebrow (DeepBook terminal style).
  const eyebrow = document.querySelector<HTMLElement>('.hero-eyebrow');
  if (eyebrow) {
    const original = eyebrow.textContent ?? '';
    gsap.to(eyebrow, {
      delay: 1.7, duration: 1.6, ease: 'none',
      scrambleText: { text: original, chars: '01ABCDEF◆', speed: 0.55 },
    });
  }

  // Apple-style pinned scrub story: scroll is the playhead, reversible.
  const marquee = document.querySelector('.marquee');
  if (marquee) {
    const story = document.createElement('section');
    story.className = 'story';
    story.setAttribute('aria-label', 'How recovery works');
    story.innerHTML =
      '<div class="story-pin"><p class="story-kicker">SCROLL — THE FILE BREAKS, THEN RETURNS</p>' +
      '<div class="story-stage">' +
      Array.from({ length: 10 }, (_, i) =>
        `<span class="story-tile ${i < 6 ? 'data' : 'parity'}" style="--i:${i}">${i + 1}</span>`).join('') +
      '<span class="story-core">6 / 10</span></div>' +
      '<p class="story-cap cap-a">One file. Ten shards.</p>' +
      '<p class="story-cap cap-b">Four nodes die. Six remain.</p>' +
      '<p class="story-cap cap-c">Any six rebuild the exact bytes. SHA-256 proves it.</p></div>';
    (marquee.closest('.hero') ?? marquee).after(story);
    const tiles = gsap.utils.toArray<HTMLElement>('.story-tile');
    gsap.set(tiles, {
      x: (i: number) => Math.cos((i / 10) * Math.PI * 2) * 118,
      y: (i: number) => Math.sin((i / 10) * Math.PI * 2) * 118,
    });
    const tl = gsap.timeline({
      scrollTrigger: { trigger: story, start: 'top top', end: '+=160%', scrub: 0.6, pin: true, anticipatePin: 1 },
    });
    tl.fromTo('.story-cap.cap-a', { opacity: 0, y: 30 }, { opacity: 1, y: 0, duration: 0.6, ease: EXPO })
      .to(tiles, {
        x: (i: number) => Math.cos((i / 10) * Math.PI * 2) * 240,
        y: (i: number) => Math.sin((i / 10) * Math.PI * 2) * 150,
        rotation: (i: number) => (i - 5) * 14, duration: 1.4, ease: 'power2.inOut', stagger: 0.04,
      }, '<')
      .to('.story-cap.cap-a', { opacity: 0, y: -24, duration: 0.4 })
      .fromTo('.story-cap.cap-b', { opacity: 0, y: 30 }, { opacity: 1, y: 0, duration: 0.6, ease: EXPO })
      .to(tiles.slice(6), { opacity: 0.12, scale: 0.7, filter: 'grayscale(1)', duration: 0.8, stagger: 0.12 }, '<')
      .to('.story-cap.cap-b', { opacity: 0, y: -24, duration: 0.4 })
      .fromTo('.story-cap.cap-c', { opacity: 0, y: 30 }, { opacity: 1, y: 0, duration: 0.6, ease: EXPO })
      .to(tiles.slice(0, 6), { x: (i: number) => Math.cos((i / 10) * Math.PI * 2) * 118, y: (i: number) => Math.sin((i / 10) * Math.PI * 2) * 118, rotation: 0, duration: 1.2, ease: 'power2.inOut', stagger: 0.05 }, '<')
      .fromTo('.story-core', { scale: 0.6, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.7, ease: 'back.out(1.8)' }, '-=0.5');
  }

  // DrawSVG line that draws itself through the bento as you scroll.
  const bento = document.querySelector<HTMLElement>('.bento');
  if (bento) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'draw-line');
    svg.setAttribute('viewBox', '0 0 1200 60');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.innerHTML = '<path d="M0,30 C200,0 400,60 600,30 S1000,0 1200,30" fill="none" stroke="url(#dlg)" stroke-width="3"/><defs><linearGradient id="dlg" x1="0" x2="1"><stop offset="0" stop-color="#0d9488"/><stop offset="1" stop-color="#2563eb"/></linearGradient></defs>';
    bento.before(svg);
    gsap.fromTo(svg.querySelector('path'), { drawSVG: '0%' }, {
      drawSVG: '100%', ease: 'none',
      scrollTrigger: { trigger: bento, start: 'top 85%', end: 'bottom 55%', scrub: 0.5 },
    });
  }

  // Velocity chromatic aberration on hero title (Huxley style), decays.
  const title = document.querySelector<HTMLElement>('.hero-title');
  if (title) {
    ScrollTrigger.create({
      onUpdate: (self) => {
        const v = Math.min(7, Math.abs(self.getVelocity()) / 420);
        title.style.textShadow = v > 0.4 ? `${v}px 0 rgba(13,148,136,.55), ${-v}px 0 rgba(37,99,235,.55)` : '';
      },
    });
  }

  // Flip: tab active pill morphs between tabs instead of jumping.
  const tabsEl = document.querySelector<HTMLElement>('.tabs');
  if (tabsEl) {
    const pill = document.createElement('span');
    pill.className = 'tab-pill';
    pill.setAttribute('aria-hidden', 'true');
    tabsEl.appendChild(pill);
    const move = (animate: boolean) => {
      const active = tabsEl.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!active) return;
      const state = Flip.getState(pill);
      pill.style.width = `${active.offsetWidth}px`;
      pill.style.height = `${active.offsetHeight}px`;
      pill.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
      if (animate) Flip.from(state, { duration: 0.65, ease: 'expo.out', absolute: false });
    };
    requestAnimationFrame(() => move(false));
    tabsEl.addEventListener('click', () => requestAnimationFrame(() => move(true)));
    window.addEventListener('resize', () => move(false));
  }

  initGlyphDrift();
}

// Riwaq signature: glyphs drift upward, part around the cursor like ink,
// ride the scroll kick, burst when a recovery succeeds. Depth via size,
// soft far glyphs, performance governor halves count on slow frames.
function initGlyphDrift(): void {
  const canvas = document.createElement('canvas');
  canvas.id = 'glyph-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.prepend(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const GLYPHS = '0123456789ABCDEF◆⬡';
  const coarse = !finePointer.matches;
  let W = 0, H = 0;
  const ptr = { x: -999, y: -999 };
  interface G { x: number; y: number; z: number; vx: number; vy: number; r: number; rv: number; ch: string; ph: number }
  let parts: G[] = [];
  let scrollKick = 0, lastScroll = window.scrollY, ema = 16, last = performance.now(), slow = 0;
  const spawn = (anyY: boolean): G => {
    const z = 0.3 + Math.random() * 0.7;
    return { x: Math.random() * W, y: anyY ? Math.random() * H : H + 40, z, vx: 0, vy: -(7 + z * 15),
      r: (Math.random() - 0.5) * 0.7, rv: (Math.random() - 0.5) * 0.4,
      ch: GLYPHS[(Math.random() * GLYPHS.length) | 0] as string, ph: Math.random() * 6.28 };
  };
  const fit = () => {
    W = window.innerWidth; H = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, coarse ? 1 : 2);
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = coarse ? 6 : Math.max(10, Math.min(18, Math.round((W * H) / 90000)));
    while (parts.length < n) parts.push(spawn(true));
    parts.length = Math.min(parts.length, n);
  };
  fit();
  window.addEventListener('resize', fit);
  window.addEventListener('pointermove', (e) => { ptr.x = e.clientX; ptr.y = e.clientY; }, { passive: true });
  const burst = (cx: number, cy: number) => {
    for (const p of parts) {
      const dx = p.x - cx, dy = p.y - cy, d = Math.hypot(dx, dy) || 1;
      const f = 320 / (1 + d / 150) * p.z;
      p.vx += (dx / d) * f; p.vy += (dy / d) * f; p.rv += (Math.random() - 0.5) * 2.2;
    }
  };
  new MutationObserver(() => {
    const ok = document.querySelector('.success');
    if (ok) { const r = ok.getBoundingClientRect(); burst(r.left + r.width / 2, r.top + r.height / 2); }
  }).observe(document.body, { childList: true, subtree: true });
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    if (document.hidden) return;
    const dtms = Math.min(50, now - last || 16); last = now;
    const dt = dtms / 1000;
    ema += (dtms - ema) * 0.08;
    if (ema > 28 && ++slow > 50) { slow = 0; parts.length = Math.max(12, Math.floor(parts.length * 0.7)); }
    scrollKick += (window.scrollY - lastScroll) * 0.6; lastScroll = window.scrollY;
    scrollKick *= Math.pow(0.02, dt);
    ctx.clearRect(0, 0, W, H);
    const t = now * 0.001;
    for (const p of parts) {
      p.x += (Math.sin(t * 0.6 + p.ph) * 9 + p.vx) * dt;
      p.y += (p.vy + scrollKick * p.z) * dt;
      p.vx *= Math.pow(0.05, dt); p.vy += (-(7 + p.z * 15) - p.vy) * dt * 0.7;
      p.r += p.rv * dt; p.rv *= Math.pow(0.1, dt);
      const dx = p.x - ptr.x, dy = p.y - ptr.y, d2 = dx * dx + dy * dy;
      if (d2 < 19600) { const d = Math.sqrt(d2) || 1; p.x += (dx / d) * (140 - d) * dt * 2.4; p.y += (dy / d) * (140 - d) * dt * 2.4; }
      if (p.y < -50) Object.assign(p, spawn(false));
      if (p.x < -50) p.x = W + 40; if (p.x > W + 50) p.x = -40;
      ctx.save();
      ctx.translate(p.x, p.y); ctx.rotate(p.r);
      ctx.font = `700 ${10 + p.z * 13}px ui-monospace, monospace`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = p.z > 0.62 ? 'rgba(13,148,136,0.16)' : 'rgba(37,99,235,0.10)';
      if (p.z <= 0.55) { ctx.shadowColor = 'rgba(45,212,191,0.8)'; ctx.shadowBlur = 6; }
      ctx.fillText(p.ch, 0, 0);
      ctx.restore();
    }
  };
  requestAnimationFrame(frame);
}
