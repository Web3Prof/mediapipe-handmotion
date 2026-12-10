import { FilesetResolver, ImageSegmenter, type GestureRecognizerResult } from "@mediapipe/tasks-vision";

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
//   Mess:     SWAY is the side to side wobble in px/s, WIND is the shared gust that
//             pushes everything one way. Each piece also gets its own fall speed,
//             spin, and falls slower while flat and faster while edge-on.
//             BURST_MS only sets how long spawning takes, not the fall time.
//   Amount:   FULL_COUNT is the piece count at 100% density (the slider scales it).
//             MAX_PARTICLES is a hard safety cap applied after that scaling. Keep it
//             at or above FULL_COUNT, or the top of the density slider stops doing anything.
//   Swell:    START_SCALE is the smallest launch size. GROW_SHARE of pieces then ease
//             toward a random size up to GROW_MAX, at GROW_RATE.

// Each burst takes the next set, then wraps around. A string is a flat color,
// an array is the stops of a gradient across the piece and renders as shiny foil.
const COLOR_SETS: (string | string[])[][] = [
    ["#fd0094", "#9cc835", "#f5e9c8", "#ee7705"],
    [
        ["#e6c35c", "#fff6c9", "#d4a93a"], // light gold
        ["#b8860b", "#f7d774", "#a67508"], // gold
        ["#7a5408", "#c99a2e", "#5c3d04"], // deep gold
    ],
];
const BURST_MS = 10; // spawn window, short so it reads as one pop
const MAX_PARTICLES = 2000;
const DRAG = 8; // pop velocity, slowing down for ease out, higher drag means faster pop
const SWAY = 90; // max side wobble while falling, px/s at 600px
const WIND = 70; // shared gust strength, px/s at 600px

// 100% density spawns this many pieces, 100% size makes them this many px wide.
const FULL_COUNT = 1000;
const FULL_SIZE = 18;

// Pieces pop at 0.5..1x their size, then a random share swells toward up to GROW_MAX.
const START_SCALE = 0.8; // smallest launch scale, the largest is 1x
const GROW_SHARE = 0.7; // fraction of pieces that scale up after the pop
const GROW_MAX = 2; // largest a growing piece can get, relative to its size
const GROW_RATE = 1.5; // per second, lower = slower swell
// Swollen pieces read as close to the camera, so they go out of focus.
// Blur is baked into sprites once per color, so it costs nothing per frame.
const BLUR_FROM = 1.3; // scale where blur starts, ramps up to BLUR_MAX at GROW_MAX
const BLUR_MAX = 0.4; // blur radius as a fraction of the piece width, so big pieces blur more
const BLUR_STEPS = 3; // higher value = smoother blur, recommend 1-3
const SPRITE = 64; // sprite px for the unit piece, enough for a 2x piece on a retina screen
// Foil flashes when a piece flips flat to the camera, plus a soft bloom around it.
const SHINE_SHARPNESS = 12; // higher = shorter, crisper glints
const SHINE_GLOW = 0.6; // bloom strength, 0 disables it
const SHINE_GLOW_SIZE = 3; // bloom diameter relative to the piece width

// Same scale as the accuracy tolerance setting: higher counts more pixels as person.
const SEGMENTER_TOLERANCE = 20; // %
const PERSON_THRESHOLD = 0.6 - SEGMENTER_TOLERANCE / 100;
const MASK_FEATHER = 0.2; // confidence band that blends the edge instead of a hard cut
const MASK_WIDTH = 256; // model input width, also keeps the per frame readback cheap
const BEHIND_SHARE = 0.5; // fraction of pieces that fall behind the person
const BEHIND_SCALE = 0.7; // rear pieces are 30% smaller, reads as distance
const BEHIND_SHADE = "rgba(0, 0, 0, 0.3)"; // dims rear pieces for depth, raise alpha for darker
const SEGMENTER_MODEL =
    "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter_landscape/float16/1/selfie_segmenter_landscape.tflite";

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

// Person silhouette as an alpha mask, so confetti can pass behind them.
// Any failure just leaves the mask empty and every piece draws in front.
export function createPersonMask() {
    const input = document.createElement("canvas");
    const output = document.createElement("canvas");
    const inputCtx = input.getContext("2d")!;
    const outputCtx = output.getContext("2d")!;
    let segmenter: ImageSegmenter | null = null;
    let image: ImageData | null = null;
    let loading = false;
    let closed = false;
    let ready = false;
    let lastFrame = -1;

    async function load(wasmUrl: string) {
        if (loading || closed) return;
        loading = true;
        try {
            const vision = await FilesetResolver.forVisionTasks(wasmUrl);
            const task = await ImageSegmenter.createFromOptions(vision, {
                baseOptions: { modelAssetPath: SEGMENTER_MODEL, delegate: "GPU" },
                runningMode: "VIDEO",
                outputConfidenceMasks: true,
                outputCategoryMask: false,
            });
            if (closed) task.close();
            else segmenter = task;
        } catch (e) {
            loading = false; // retry next time the mode is opened
            console.warn("Person segmentation unavailable", e);
        }
    }

    function update(video: HTMLVideoElement, now: number) {
        if (!segmenter || video.currentTime === lastFrame) return;
        lastFrame = video.currentTime;

        // Masks come back at input resolution, so feed a small frame.
        const height = Math.round((MASK_WIDTH * video.videoHeight) / video.videoWidth);
        if (input.width !== MASK_WIDTH || input.height !== height) {
            input.width = output.width = MASK_WIDTH;
            input.height = output.height = height;
            image = null;
        }
        inputCtx.drawImage(video, 0, 0, MASK_WIDTH, height);

        try {
            segmenter.segmentForVideo(input, now, (result) => {
                // Person is the last channel, whether the model emits one or two.
                const mask = result.confidenceMasks?.at(-1);
                if (!mask) return;
                const confidence = mask.getAsFloat32Array();
                image ??= outputCtx.createImageData(mask.width, mask.height);
                for (let i = 0; i < confidence.length; i++) {
                    // alpha only, the clamped array handles the 0..255 bounds
                    image.data[i * 4 + 3] = ((confidence[i] - PERSON_THRESHOLD) / MASK_FEATHER + 0.5) * 255;
                }
                outputCtx.putImageData(image, 0, 0);
                ready = true;
            });
        } catch (e) {
            console.warn("Person segmentation stopped", e);
            segmenter.close();
            segmenter = null;
            ready = false;
        }
    }

    // Drops the last silhouette so a stale one never cuts into new confetti.
    function reset() {
        ready = false;
        lastFrame = -1;
    }

    function close() {
        closed = true;
        reset();
        segmenter?.close();
        segmenter = null;
    }

    return { load, update, reset, close, get: () => (ready ? output : null) };
}

type Piece = {
    x: number;
    y: number;
    vx: number;
    vy: number;
    fy: number; // fall speed, builds up under gravity after the pop
    w: number;
    h: number;
    scale: number; // current size multiplier
    growTo: number; // scale it eases toward, equal to scale when it doesn't grow
    rot: number;
    vr: number;
    tilt: number; // phase for the flutter
    tiltRate: number; // flutter speed, so pieces flip out of sync
    term: number; // personal fall speed cap, 0..1 of the global cap
    sway: number; // side wobble strength
    swayRate: number;
    swayPhase: number;
    paint: Paint;
    delay: number; // ms after burst start, spreads the pop over BURST_MS
    behind: boolean; // hidden where the person is
};

type Paint = {
    fill: string | CanvasGradient; // sharp pieces fill a rect directly
    blurred: HTMLCanvasElement[]; // one sprite per blur level, empty if canvas filters are unsupported
    foil: boolean; // catches the light
};

// Gaussian blur fades out around 3 radii, so pad the sprite that far to keep the edge soft.
const BLUR_PX = BLUR_MAX * SPRITE;
const PAD_PX = Math.ceil(BLUR_PX * 3);
const SPRITE_PAD = PAD_PX / SPRITE; // same padding in unit piece space

function makeFill(c: CanvasRenderingContext2D, color: string | string[]) {
    if (typeof color === "string") return color;
    const gradient = c.createLinearGradient(-0.5, -0.5, 0.5, 0.5);
    color.forEach((stop, i) => gradient.addColorStop(i / (color.length - 1), stop));
    return gradient;
}

function bakeBlurred(color: string | string[]) {
    const sprites: HTMLCanvasElement[] = [];
    for (let i = 1; i <= BLUR_STEPS; i++) {
        const sprite = document.createElement("canvas");
        sprite.width = sprite.height = SPRITE + PAD_PX * 2;
        const c = sprite.getContext("2d");
        // Safari before 18 has no ctx.filter. Return nothing and every piece draws sharp.
        if (!c || typeof c.filter !== "string") return [];
        c.filter = `blur(${((BLUR_PX * i) / BLUR_STEPS).toFixed(2)}px)`;
        c.translate(sprite.width / 2, sprite.height / 2);
        c.scale(SPRITE, SPRITE);
        c.fillStyle = makeFill(c, color);
        c.fillRect(-0.5, -0.5, 1, 1);
        sprites.push(sprite);
    }
    return sprites;
}

// Warm radial falloff, baked once. A gradient needs no filter, so this works everywhere.
function bakeGlow() {
    const glow = document.createElement("canvas");
    glow.width = glow.height = SPRITE;
    const c = glow.getContext("2d")!;
    const r = SPRITE / 2;
    const gradient = c.createRadialGradient(r, r, 0, r, r, r);
    gradient.addColorStop(0, "rgba(255, 244, 200, 1)");
    gradient.addColorStop(0.3, "rgba(255, 210, 110, 0.45)");
    gradient.addColorStop(1, "rgba(255, 190, 60, 0)");
    c.fillStyle = gradient;
    c.fillRect(0, 0, SPRITE, SPRITE);
    return glow;
}

// Canvas confetti. Owns its own rAF loop that sleeps when nothing is left.
export function createConfetti(canvas: HTMLCanvasElement, getMask: () => HTMLCanvasElement | null) {
    const ctx = canvas.getContext("2d")!;
    let pieces: Piece[] = [];
    let raf = 0;
    let last = 0;
    let t0 = 0;
    let round = 0;

    // Built once in a 1x1 box. draw scales the box to each piece, so one gradient serves them all.
    const palettes: Paint[][] = COLOR_SETS.map((set) =>
        set.map((color) => ({
            fill: makeFill(ctx, color),
            blurred: bakeBlurred(color),
            foil: Array.isArray(color),
        })),
    );
    const glow = bakeGlow();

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

        const colors = palettes[round++ % palettes.length];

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
            const dy = Math.sin(angle) * (h / 2) * reach * up - h * 0.80; // height
            const behind = i < count * BEHIND_SHARE; // angles are random, so index order is fine
            const size = Math.max(2, base * (0.6 + Math.random() * 0.8)) * (behind ? BEHIND_SCALE : 1);
            const scale = START_SCALE + Math.random() * (1 - START_SCALE);
            const growTo = Math.random() < GROW_SHARE ? scale + Math.random() * (GROW_MAX - scale) : scale;
            pieces.push({
                x: w / 2,
                y: h / 2,
                vx: dx * DRAG,
                vy: dy * DRAG,
                fy: 0,
                w: size,
                h: size * (0.4 + Math.random() * 0.5),
                scale,
                growTo,
                rot: Math.random() * Math.PI * 2,
                vr: (Math.random() - 0.5) * 18,
                tilt: Math.random() * Math.PI * 2,
                tiltRate: 4 + Math.random() * 9,
                term: 0.3 + Math.random() * 0.7,
                sway: 0.2 + Math.random() * 0.8,
                swayRate: 1.5 + Math.random() * 3.5,
                swayPhase: Math.random() * Math.PI * 2,
                paint: colors[(Math.random() * colors.length) | 0],
                delay: Math.random() * BURST_MS,
                behind,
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
        const unit = Math.min(w, h) / 600;
        const gravity = 900 * unit;
        const sec = age / 1000;
        // two out of phase sines make a gust that swells, fades and changes direction
        const wind = (Math.sin(sec * 1.3) + Math.sin(sec * 0.55 + 1.7) * 0.8) * WIND * unit;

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
            // Flat pieces catch air and hang, edge-on ones slip through, and each
            // piece has its own cap. Ease toward it so speed never snaps.
            p.tilt += p.tiltRate * dt;
            p.fy += gravity * dt;
            const target = gravity * 1.2 * p.term * (0.45 + 0.55 * Math.abs(Math.sin(p.tilt)));
            if (p.fy > target) p.fy += (target - p.fy) * Math.min(1, 5 * dt);
            // Wobble and wind fade in as the pop slows so they don't bend the throw.
            const settle = Math.min(1, p.fy / (gravity * 0.35));
            const drift = (Math.cos(p.swayPhase + sec * p.swayRate) * p.sway * SWAY * unit + wind) * settle;
            p.x += (p.vx + drift) * dt;
            p.y += (p.vy + p.fy) * dt;
            p.rot += p.vr * dt;
            p.scale += (p.growTo - p.scale) * (1 - Math.exp(-GROW_RATE * dt)); // eased swell

            if (p.y - p.w * p.scale > h) continue; // fell out of frame
            next.push(p);
        }
        pieces = next;

        // One canvas, painted back to front: rear pieces, shade, punch out the person, front pieces.
        for (const p of pieces) if (p.behind && age >= p.delay) draw(p);
        shade(w, h);
        cutOut(w, h);
        for (const p of pieces) if (!p.behind && age >= p.delay) draw(p);

        raf = pieces.length ? requestAnimationFrame(tick) : 0;
    }

    function draw(p: Piece) {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.save();
        ctx.rotate(p.rot);
        ctx.scale(p.w * p.scale, p.h * p.scale * Math.cos(p.tilt)); // size + swell + flutter
        // Rounded to the nearest baked level, so a piece just past BLUR_FROM stays sharp.
        const t = (p.scale - BLUR_FROM) / Math.max(0.01, GROW_MAX - BLUR_FROM);
        const level = Math.min(BLUR_STEPS, Math.round(t * BLUR_STEPS));
        const sprite = level > 0 ? p.paint.blurred[level - 1] : undefined;
        ctx.fillStyle = p.paint.fill;
        const body = () =>
            sprite
                ? ctx.drawImage(sprite, -0.5 - SPRITE_PAD, -0.5 - SPRITE_PAD, 1 + 2 * SPRITE_PAD, 1 + 2 * SPRITE_PAD)
                : ctx.fillRect(-0.5, -0.5, 1, 1);
        body();

        // Peaks once per flip, when the face points straight at the camera.
        const glint = p.paint.foil ? Math.max(0, Math.cos(p.tilt)) ** SHINE_SHARPNESS : 0;
        if (glint > 0.01) {
            // Adding the piece onto itself pushes gold toward white, keeping its shape and blur.
            ctx.globalCompositeOperation = "lighter";
            ctx.globalAlpha = glint;
            body();
        }
        ctx.restore();

        // Bloom is drawn unrotated, it's round anyway.
        if (glint > 0.01 && SHINE_GLOW > 0) {
            const d = p.w * p.scale * SHINE_GLOW_SIZE;
            ctx.globalCompositeOperation = "lighter";
            ctx.globalAlpha = glint * SHINE_GLOW;
            ctx.drawImage(glow, -d / 2, -d / 2, d, d);
        }
        ctx.restore();
    }

    // source-atop only tints what's already painted, so one fill darkens every rear piece.
    function shade(w: number, h: number) {
        ctx.save();
        ctx.globalCompositeOperation = "source-atop";
        ctx.fillStyle = BEHIND_SHADE;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
    }

    // Lines the mask up with the preview video, which is mirrored and object-cover.
    function cutOut(w: number, h: number) {
        const mask = getMask();
        if (!mask) return;
        const scale = Math.max(w / mask.width, h / mask.height);
        const mw = mask.width * scale;
        const mh = mask.height * scale;
        ctx.save();
        ctx.globalCompositeOperation = "destination-out";
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(mask, (w - mw) / 2, (h - mh) / 2, mw, mh);
        ctx.restore();
    }

    function clear() {
        cancelAnimationFrame(raf);
        raf = 0;
        pieces = [];
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    return { burst, clear };
}
