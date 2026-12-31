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
    const cap = width < 640 ? 38 : 85;
    const count = Math.min(cap, Math.floor((width * height) / 16000));
    particles = Array.from({ length: count }, () => spawn(true));
  }

  function spawn(anywhere: boolean): Particle {
    return {
      x: Math.random() * width,
      y: anywhere ? Math.random() * height : height + 20,
      vx: (Math.random() - 0.5) * 0.35,
      vy: -(0.18 + Math.random() * 0.5),
      size: 2 + Math.random() * 5,
      angle: Math.random() * Math.PI,
      spin: (Math.random() - 0.5) * 0.02,
      hue: Math.random(),
      alpha: 0.25 + Math.random() * 0.55,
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
