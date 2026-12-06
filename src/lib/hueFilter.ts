import type { NormalizedLandmark } from "@mediapipe/tasks-vision";

// Hue filter: builds the adjusted areas between adjacent fingers. Each area is a
// quad spanning both hands (left tips + right tips) and applies a canvas filter
// to the video inside it. Whether the effect shows at all is decided by the
// gesture recognizer in HandTracker (a Closed_Fist hides it), so this file only
// needs tip positions, no per-finger open/closed math.

export type Finger = "thumb" | "index" | "middle" | "ring" | "pinky";

export type Point = { x: number; y: number };

// Tip landmark per finger (MediaPipe hand landmark model).
const TIP: Record<Finger, number> = {
    thumb: 4,
    index: 8,
    middle: 12,
    ring: 16,
    pinky: 20,
};

// The joint we compare the tip against to tell open from curled. For the four
// fingers this is the PIP knuckle; the thumb uses a different test entirely.
const IP: Record<Exclude<Finger, "thumb">, number> = {
    index: 6,
    middle: 10,
    ring: 14,
    pinky: 18,
};

const WRIST = 0;
const MIDDLE_MCP = 9; // wrist -> here is the palm's "up" axis
const THUMB_MCP = 2;
const PINKY_MCP = 17;

const FINGERS: Finger[] = ["thumb", "index", "middle", "ring", "pinky"];

// Per-section adjustment. Any field can be omitted to leave that channel
// untouched. Values follow the CSS filter functions:
//   brightness/contrast/saturate -> 1 is unchanged, <1 darker/flatter, >1 more.
//   hue -> degrees to rotate the hue wheel.
type Adjust = {
    brightness?: number;
    contrast?: number;
    saturate?: number;
    hue?: number;
};

// The gap between a finger and the one just inside it, keyed by the OUTER
// finger. Thumb is never an outer finger: it only acts as the inner edge of the
// first (thumb->index) strip. Tweak brightness/contrast/etc per section here;
// `swatch` is only the color shown in the UI badge.
const STRIP: Partial<Record<Finger, { adjust: Adjust; swatch: string }>> = {
    index: { adjust: { brightness: 1.2, saturate: 1.1, contrast: 1.5, hue: 30 }, swatch: "#fff2b8" }, // thumb -> index
    middle: { adjust: { brightness: 1.2, saturate: 1.1, contrast: 1.5, hue: 90 }, swatch: "#5a5a5a" }, // index -> middle
    ring: { adjust: { brightness: 1.2, saturate: 1.1, contrast: 1.5, hue: 135 }, swatch: "#35d07f" }, // middle -> ring
    pinky: { adjust: { brightness: 1.2, saturate: 1.1, contrast: 1.5, hue: 180 }, swatch: "#ffd0d0" }, // ring -> pinky
};

// Build a canvas/CSS filter string, skipping untouched channels so their
// defaults apply. Returns "none" when nothing is set.
function toFilter(a: Adjust): string {
    const parts: string[] = [];
    if (a.brightness != null) parts.push(`brightness(${a.brightness})`);
    if (a.contrast != null) parts.push(`contrast(${a.contrast})`);
    if (a.saturate != null) parts.push(`saturate(${a.saturate})`);
    if (a.hue != null) parts.push(`hue-rotate(${a.hue}deg)`);
    return parts.join(" ") || "none";
}

export type Strip = { filter: string; swatch: string; outer: Finger; quad: Point[] };

export type HueReading = {
    open: Record<Finger, boolean>;
    tips: Record<Finger, Point>; // all five tips, normalized 0..1
};

function dot(ax: number, ay: number, bx: number, by: number) {
    return ax * bx + ay * by;
}

// Read which fingers are extended plus their tip positions. Openness is measured
// along the palm's own axis (wrist -> middle MCP), so it holds at any hand
// orientation: a finger is open when its tip sits beyond its IP joint in the
// direction the fingers point. The margin adds hysteresis against jitter.
export function readHue(lm: NormalizedLandmark[]): HueReading {
    const wrist = lm[WRIST];
    const mid = lm[MIDDLE_MCP];
    // Palm up-axis, kept unit-length; its raw length doubles as the hand scale.
    let ux = mid.x - wrist.x;
    let uy = mid.y - wrist.y;
    const handSize = Math.hypot(ux, uy) || 1;
    ux /= handSize;
    uy /= handSize;
    const margin = handSize * 0.1;

    const fingerOpen = (f: Exclude<Finger, "thumb">) => {
        const tip = lm[TIP[f]];
        const ip = lm[IP[f]];
        // Signed projection of (tip - ip) onto the up-axis. Positive = extended.
        return dot(tip.x - ip.x, tip.y - ip.y, ux, uy) > margin;
    };

    // The thumb moves sideways, so the axis test doesn't fit it. Instead: an open
    // thumb pushes its tip past its own base joint, away from the pinky side.
    const thumbTip = lm[TIP.thumb];
    const thumbMcp = lm[THUMB_MCP];
    const pinkyMcp = lm[PINKY_MCP];
    const thumbOpen =
        Math.hypot(thumbTip.x - pinkyMcp.x, thumbTip.y - pinkyMcp.y) >
        Math.hypot(thumbMcp.x - pinkyMcp.x, thumbMcp.y - pinkyMcp.y) + handSize * 0.1;

    const open: Record<Finger, boolean> = {
        thumb: thumbOpen,
        index: fingerOpen("index"),
        middle: fingerOpen("middle"),
        ring: fingerOpen("ring"),
        pinky: fingerOpen("pinky"),
    };

    const tips = {} as Record<Finger, Point>;
    for (const f of FINGERS) tips[f] = { x: lm[TIP[f]].x, y: lm[TIP[f]].y };

    return { open, tips };
}

// Per-hand temporal smoothing for the tips. MediaPipe jitters a few pixels every
// frame even on a still hand, which makes the quads shimmer. An exponential
// moving average low-passes that noise; the dead-zone lets a near-still hand
// settle completely instead of micro-wobbling.
//   alpha    -> follow speed, 0..1. Lower is smoother but laggier (0.4 is a good start).
//   deadZone -> normalized distance below which a tip is held in place.
export function createTipSmoother(alpha = 0.4, deadZone = 0.005) {
    const state: Record<string, Record<Finger, Point>> = {};

    // key identifies the hand across frames (handedness, or an index fallback)
    // so a hand keeps its own smoothed history.
    function smooth(key: string, tips: Record<Finger, Point>): Record<Finger, Point> {
        const prev = state[key];
        if (!prev) {
            state[key] = { ...tips };
            return tips;
        }

        const out = {} as Record<Finger, Point>;
        for (const f of FINGERS) {
            const p = prev[f];
            const t = tips[f];
            const dx = t.x - p.x;
            const dy = t.y - p.y;
            if (Math.hypot(dx, dy) < deadZone) {
                out[f] = p; // inside tolerance: hold to kill micro-jitter
            } else {
                out[f] = { x: p.x + alpha * dx, y: p.y + alpha * dy };
            }
        }
        state[key] = out;
        return out;
    }

    function reset() {
        for (const k of Object.keys(state)) delete state[k];
    }

    return { smooth, reset };
}

// Smallest quad (normalized units) still worth painting. Below this the strip is
// degenerate, e.g. both hands bunched, so it's dropped.
const MIN_STRIP_AREA = 0.0006;

// Signed-area magnitude of a polygon via the shoelace formula.
function polyArea(pts: Point[]): number {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const n = pts[(i + 1) % pts.length];
        s += p.x * n.y - n.x * p.y;
    }
    return Math.abs(s) / 2;
}

// One strip per pair of adjacent fingers open on EITHER hand. Using "either" (not
// "both") means one spread hand keeps the area alive even when the other pinches
// its tips together: there's still a quad to fill. The quad walks the left hand's
// two tips then the right hand's two tips (inner, outer, outer, inner) so it never
// self-crosses. Strips whose quad collapses (both hands bunched) fall below
// MIN_STRIP_AREA and drop out, so closing both hands still clears everything.
// `tipsA`/`tipsB` are passed in separately so the caller can hand over smoothed
// tips while openness stays read from the raw reading.
export function hueStrips(
    a: HueReading,
    b: HueReading,
    tipsA: Record<Finger, Point> = a.tips,
    tipsB: Record<Finger, Point> = b.tips
): Strip[] {
    const openEither = FINGERS.filter((f) => a.open[f] || b.open[f]);
    const strips: Strip[] = [];

    for (let i = 1; i < openEither.length; i++) {
        const inner = openEither[i - 1];
        const outer = openEither[i];
        const s = STRIP[outer];
        if (!s) continue;
        const quad = [tipsA[inner], tipsA[outer], tipsB[outer], tipsB[inner]];
        if (polyArea(quad) < MIN_STRIP_AREA) continue;
        strips.push({
            filter: toFilter(s.adjust),
            swatch: s.swatch,
            outer,
            quad,
        });
    }

    return strips;
}
