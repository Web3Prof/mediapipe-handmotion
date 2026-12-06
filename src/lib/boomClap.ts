import type { GestureRecognizerResult } from "@mediapipe/tasks-vision";

// Both hands open palm -> confetti pops from the center, then every piece
// just falls out of the frame.
//
// Tuning guide (all in createConfetti.burst / tick unless noted):
//   Width:    `(w / 2) * reach` in burst. Change `w / 2` to spread wider or narrower.
//             `reach` has a 1.15 overshoot past the edges, and a sqrt that pushes
//             pieces toward the edges (drop the sqrt to cluster them in the middle).
//   Height:   `h * 0.35` shifts the whole pop upward. `up` (1.5) is the extra reach
//             for pieces thrown upward. `(h / 2)` is the base vertical spread.
//   Duration: no single knob, it comes from three:
//             DRAG: lower = floatier, longer throw. Higher = snappier.
//             gravity (inline in tick): lower = slower fall, more hang time.
//             gravity * 0.9 (the fall speed cap): lower = paper-like drift.
//             BURST_MS only sets how long spawning takes, not the fall time.
//   Amount:   FULL_COUNT is the piece count at 100% density (the slider scales it).
//             MAX_PARTICLES is a hard safety cap applied after that scaling. Keep it
//             at or above FULL_COUNT, or the top of the density slider stops doing anything.

const COLORS = ["#f94144", "#f3722c", "#f9c74f", "#90be6d", "#43aa8b", "#4d908e", "#577590", "#c77dff"];
const BURST_MS = 120; // spawn window, short so it reads as one pop
const MAX_PARTICLES = 1000;
const DRAG = 3.2; // pop velocity decays exponentially, which is an ease-out

// 100% density spawns this many pieces, 100% size makes them this many px wide.
const FULL_COUNT = 600;
const FULL_SIZE = 18;

export type ConfettiOptions = {
    densityPct: number; // 1..100
    sizePct: number; // 1..100
};

export type BoomClapOptions = {
    gesture?: string; // gesture both hands must show, default Open_Palm
    holdFrames?: number; // frames both hands must hold it (debounce)
    cooldownMs?: number; // minimum gap between bursts
};

// Fires once per clap-open, then re-arms only after the pose breaks.
export function createBoomClap(options: BoomClapOptions = {}) {
    const { gesture = "Open_Palm", holdFrames = 1, cooldownMs = 1500 } = options;
    let held = 0;
    let latched = false;
    let lastFire = -Infinity;

    function detect(result: GestureRecognizerResult, now: number): boolean {
        const both =
            result.gestures.length >= 2 &&
            result.gestures.slice(0, 2).every((g) => g[0]?.categoryName === gesture);

        if (!both) {
            held = 0;
            latched = false;
            return false;
        }
        held++;
        if (latched || held < holdFrames || now - lastFire < cooldownMs) return false;
        latched = true;
        lastFire = now;
        return true;
    }

    function reset() {
        held = 0;
        latched = false;
        lastFire = -Infinity;
    }

    return { detect, reset };
}

type Piece = {
    x: number;
    y: number;
    vx: number;
    vy: number;
    fy: number; // fall speed, builds up under gravity after the pop
    w: number;
    h: number;
    rot: number;
    vr: number;
    tilt: number; // phase for the flutter
    color: string;
    delay: number; // ms after burst start, spreads the pop over BURST_MS
};

// Canvas confetti. Owns its own rAF loop that sleeps when nothing is left.
export function createConfetti(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d")!;
    let pieces: Piece[] = [];
    let raf = 0;
    let last = 0;
    let t0 = 0;

    function fit() {
        const dpr = window.devicePixelRatio || 1;
        const w = canvas.clientWidth;
        const h = canvas.clientHeight;
        if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
            canvas.width = w * dpr;
            canvas.height = h * dpr;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        return { w, h };
    }

    function burst({ densityPct, sizePct }: ConfettiOptions) {
        const { w, h } = fit();
        const count = Math.min(MAX_PARTICLES, Math.round((FULL_COUNT * densityPct) / 100));
        const base = (FULL_SIZE * sizePct) / 100;

        t0 = performance.now();
        for (let i = 0; i < count; i++) {
            const angle = Math.random() * Math.PI * 2;
            // With exponential drag a piece travels v0 / DRAG, so pick the
            // distance it should reach and derive the launch speed. sqrt biases
            // toward the edges and 1.15 overshoots so corners get covered.
            const reach = Math.sqrt(Math.random()) * 1.15;
            const dx = Math.cos(angle) * (w / 2) * reach;
            // Upward throws go further and the whole pop is shifted up, so
            // pieces shoot past the top edge before gravity drags them back.
            const up = Math.sin(angle) < 0 ? 1.5 : 1;
            const dy = Math.sin(angle) * (h / 2) * reach * up - h * 0.35;
            const size = Math.max(2, base * (0.6 + Math.random() * 0.8));
            pieces.push({
                x: w / 2,
                y: h / 2,
                vx: dx * DRAG,
                vy: dy * DRAG,
                fy: 0,
                w: size,
                h: size * (0.4 + Math.random() * 0.5),
                rot: Math.random() * Math.PI * 2,
                vr: (Math.random() - 0.5) * 12,
                tilt: Math.random() * Math.PI * 2,
                color: COLORS[(Math.random() * COLORS.length) | 0],
                delay: Math.random() * BURST_MS,
            });
        }
        if (!raf) {
            last = performance.now();
            raf = requestAnimationFrame(tick);
        }
    }

    function tick(now: number) {
        const { w, h } = fit();
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        const age = now - t0;
        const gravity = 1300 * (Math.min(w, h) / 600);

        ctx.clearRect(0, 0, w, h);
        const next: Piece[] = [];
        for (const p of pieces) {
            if (age < p.delay) {
                next.push(p);
                continue;
            }
            // Pop eases out via drag while gravity builds a separate fall speed.
            const k = Math.exp(-DRAG * dt);
            p.vx *= k;
            p.vy *= k;
            p.fy = Math.min(p.fy + gravity * dt, gravity * 0.9);
            p.x += p.vx * dt;
            p.y += (p.vy + p.fy) * dt;
            p.rot += p.vr * dt;
            p.tilt += 8 * dt;

            if (p.y - p.w > h) continue; // fell out of frame

            ctx.save();
            ctx.translate(p.x, p.y);
            ctx.rotate(p.rot);
            ctx.scale(1, Math.cos(p.tilt)); // flutter
            ctx.fillStyle = p.color;
            ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
            ctx.restore();
            next.push(p);
        }
        pieces = next;

        raf = pieces.length ? requestAnimationFrame(tick) : 0;
    }

    function clear() {
        cancelAnimationFrame(raf);
        raf = 0;
        pieces = [];
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    return { burst, clear };
}
