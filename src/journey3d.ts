/**
 * Verishard v7 WebGL journey (Three.js, MIT).
 * Seaplane standard: scroll is the camera, one continuous shot.
 * A file box approaches, rings compress it, it shatters into 10 shard
 * boxes, 4 parity shards fall, 6 return and the file reforms.
 * Presentation only — every real number still comes from src/core.
 * Lazy-loaded by motion.ts when the journey nears the viewport.
 */
import * as THREE from "three";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const phase = (p: number, a: number, b: number) => clamp01((p - a) / (b - a));
const ease = (t: number) => t * t * (3 - 2 * t);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function numberTexture(n: number): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 160;
  const ctx = c.getContext("2d") as CanvasRenderingContext2D;
  ctx.fillStyle = "rgba(255,255,255,0)";
  ctx.clearRect(0, 0, 160, 160);
  ctx.fillStyle = "#ffffff";
  ctx.font = "900 84px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(n), 80, 84);
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  return tex;
}

export function initJourney3D(): void {
  const stage = document.querySelector<HTMLElement>(".journey-stage");
  const journey = document.querySelector<HTMLElement>(".journey");
  if (!stage || !journey) return;
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  } catch {
    return; // DOM journey remains as the fallback.
  }
  gsap.registerPlugin(ScrollTrigger);
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  renderer.setPixelRatio(
    Math.min(window.devicePixelRatio || 1, coarse ? 1 : 1.6),
  );
  renderer.domElement.className = "journey-canvas";
  renderer.domElement.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    renderer.domElement.remove();
    stage.classList.remove("journey-webgl"); // DOM journey fallback returns
  });
  renderer.domElement.setAttribute("aria-hidden", "true");
  stage.prepend(renderer.domElement);
  stage.classList.add("journey-webgl");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1.6, 0.1, 100);
  camera.position.set(0, 1.6, 15);

  scene.add(new THREE.AmbientLight(0xffffff, 0.85));
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(5, 8, 7);
  scene.add(key);
  const rim = new THREE.PointLight(0x2dd4bf, 60, 40);
  rim.position.set(-7, 3, 4);
  scene.add(rim);
  const rim2 = new THREE.PointLight(0x7c3aed, 50, 40);
  rim2.position.set(7, -2, 4);
  scene.add(rim2);

  // The file: a clean document slab with edge lines.
  const fileMat = new THREE.MeshPhysicalMaterial({
    color: 0xf4f8fb,
    roughness: 0.32,
    metalness: 0.05,
    clearcoat: 0.6,
    transparent: true,
  });
  const file = new THREE.Mesh(new THREE.BoxGeometry(2.9, 3.7, 0.36), fileMat);
  const fileEdges = new THREE.LineSegments(
    new THREE.EdgesGeometry(file.geometry),
    new THREE.LineBasicMaterial({
      color: 0x0d9488,
      transparent: true,
      opacity: 0.9,
    }),
  );
  file.add(fileEdges);
  // Text lines on the file face.
  for (let i = 0; i < 5; i++) {
    const line = new THREE.Mesh(
      new THREE.BoxGeometry(i === 4 ? 1.1 : 1.8, 0.13, 0.02),
      new THREE.MeshBasicMaterial({
        color: 0x0d9488,
        transparent: true,
        opacity: 0.55,
      }),
    );
    line.position.set(i === 4 ? -0.35 : 0, 0.95 - i * 0.46, 0.18);
    file.add(line);
  }
  scene.add(file);

  // Compression rings.
  const rings: THREE.Mesh[] = [];
  for (let i = 0; i < 2; i++) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(2.85 + i * 0.6, 0.045, 12, 90),
      new THREE.MeshBasicMaterial({
        color: i === 0 ? 0x0d9488 : 0x2563eb,
        transparent: true,
        opacity: 0,
      }),
    );
    ring.rotation.x = Math.PI / 2.4 + i * 0.35;
    scene.add(ring);
    rings.push(ring);
  }

  // Ten shard boxes with real numbers.
  interface Shard {
    mesh: THREE.Mesh;
    mat: THREE.MeshPhysicalMaterial;
    ring: THREE.Vector3;
  }
  const shards: Shard[] = [];
  for (let i = 0; i < 10; i++) {
    const parity = i >= 6;
    const mat = new THREE.MeshPhysicalMaterial({
      color: parity ? 0x6d28d9 : 0x0b7c6e,
      roughness: 0.22,
      metalness: 0.1,
      clearcoat: 0.8,
      transparent: true,
      opacity: 0,
      emissive: parity ? 0x3b1478 : 0x074f45,
    });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1.05, 1.05, 1.05), mat);
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(0.8, 0.8),
      new THREE.MeshBasicMaterial({
        map: numberTexture(i + 1),
        transparent: true,
        opacity: 0,
      }),
    );
    label.position.z = 0.47;
    mesh.add(label);
    const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
    const ringPos = new THREE.Vector3(
      Math.cos(a) * 4.4,
      Math.sin(a) * 2.45,
      Math.sin(a * 2) * 0.7,
    );
    scene.add(mesh);
    shards.push({ mesh, mat, ring: ringPos });
  }

  // Subtle depth particles (clean, sparse).
  const pCount = coarse ? 50 : 110;
  const pGeo = new THREE.BufferGeometry();
  const pPos = new Float32Array(pCount * 3);
  for (let i = 0; i < pCount; i++) {
    pPos[i * 3] = (Math.random() - 0.5) * 20;
    pPos[i * 3 + 1] = (Math.random() - 0.5) * 11;
    pPos[i * 3 + 2] = -4 - Math.random() * 7;
  }
  pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
  const particles = new THREE.Points(
    pGeo,
    new THREE.PointsMaterial({
      color: 0x2dd4bf,
      size: 0.055,
      transparent: true,
      opacity: 0.5,
    }),
  );
  scene.add(particles);

  let target = 0;
  let progress = 0;
  let mouseX = 0;
  let mouseY = 0;
  ScrollTrigger.create({
    trigger: journey,
    start: "top top",
    end: "+=240%",
    scrub: 0.65,
    onUpdate: (self) => {
      target = self.progress;
    },
  });
  window.addEventListener(
    "pointermove",
    (e) => {
      mouseX = e.clientX / Math.max(window.innerWidth, 1) - 0.5;
      mouseY = e.clientY / Math.max(window.innerHeight, 1) - 0.5;
    },
    { passive: true },
  );

  const resize = () => {
    const w = stage.clientWidth || 900;
    const h = stage.clientHeight || 540;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  resize();
  new ResizeObserver(resize).observe(stage);

  let visible = true;
  new IntersectionObserver((entries) => {
    visible = entries[0]?.isIntersecting ?? true;
  }).observe(stage);

  const clock = new THREE.Clock();
  const render = () => {
    requestAnimationFrame(render);
    if (!visible || document.hidden) return;
    const t = clock.getElapsedTime();
    progress += (target - progress) * 0.16;
    const p = progress;

    const approach = ease(phase(p, 0, 0.16));
    const compress = ease(phase(p, 0.16, 0.36));
    const shatter = ease(phase(p, 0.36, 0.56));
    const back = ease(phase(p, 0.74, 0.93));

    // Camera: fly in, orbit slightly, pull back for the ring, return.
    const camZ = lerp(14.5, 8.6, approach) + shatter * 1.7 - back * 2.1;
    camera.position.set(
      mouseX * 1.6 + Math.sin(p * Math.PI * 1.15) * 2.1,
      1.5 - mouseY * 1.1 + Math.sin(p * Math.PI) * 1.15,
      camZ,
    );
    camera.lookAt(0, 0, 0);

    // File: approaches, compresses, vanishes at shatter, reforms.
    const fileIn = approach * (1 - phase(p, 0.36, 0.46)) + back;
    file.visible = fileIn > 0.02;
    const fileScale =
      lerp(0.55, 1, approach) * (1 - compress * 0.3) * (1 - shatter * 0.55) +
      back * 0.35;
    file.scale.setScalar(Math.max(0.05, fileScale));
    file.position.y = Math.sin(t * 0.9) * 0.09 + (1 - approach) * -1.4;
    file.rotation.y = Math.sin(t * 0.45) * 0.16 + compress * 0.5 - back * 0.5;
    file.rotation.x = (1 - approach) * 0.35;
    fileMat.opacity = Math.min(1, fileIn * 1.6);

    rings.forEach((ring, i) => {
      const mat = ring.material as THREE.MeshBasicMaterial;
      mat.opacity = compress * (1 - phase(p, 0.36, 0.45)) * (i === 0 ? 0.9 : 0.55);
      const s = lerp(1.45, 0.92, compress) + Math.sin(t * 1.6 + i) * 0.02;
      ring.scale.setScalar(s);
      ring.rotation.z = t * (0.25 + i * 0.14);
    });

    shards.forEach((shard, i) => {
      const parity = i >= 6;
      const local = ease(phase(p, 0.36 + i * 0.008, 0.56 + i * 0.008));
      const dieLocal = parity ? ease(phase(p, 0.56 + (i - 6) * 0.03, 0.74)) : 0;
      const backLocal = !parity ? ease(phase(p, 0.74 + i * 0.012, 0.93)) : 0;
      const pos = shard.ring.clone().multiplyScalar(local);
      pos.y += Math.sin(t * 1.15 + i * 1.7) * 0.09 * local;
      pos.y -= dieLocal * 3.6;
      pos.multiplyScalar(1 - backLocal * 0.96);
      shard.mesh.position.copy(pos);
      shard.mesh.rotation.set(
        t * 0.35 + i + dieLocal * 1.6,
        t * 0.5 + i * 0.7,
        dieLocal * 0.9,
      );
      const opacity = Math.min(1, local * 1.9) * (1 - dieLocal * 0.92) * (1 - backLocal);
      shard.mat.opacity = opacity;
      const label = shard.mesh.children[0] as THREE.Mesh;
      (label.material as THREE.MeshBasicMaterial).opacity = opacity;
      shard.mesh.visible = opacity > 0.02;
      const s = lerp(0.25, 1, local) * (1 - dieLocal * 0.35);
      shard.mesh.scale.setScalar(Math.max(0.05, s));
    });

    particles.rotation.y = t * 0.016;
    particles.position.y = Math.sin(t * 0.3) * 0.18;
    renderer.render(scene, camera);
  };
  render();
}
