import type { GestureRecognizerResult } from "@mediapipe/tasks-vision";

export type Move = "rock" | "paper" | "scissors";
export type Outcome = "left" | "right" | "draw";

export type RpsRound = {
    left: Move; // as seen on screen (mirror-corrected)
    right: Move;
    outcome: Outcome;
};

type Pt = { x: number; y: number; z: number };

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// Finger is extended when its tip sits clearly farther from the wrist than its
// PIP joint. Uses world landmarks (metric 3D), so it doesn't care how the hand
// is rotated or tilted, and the preview's aspect ratio can't skew it.
function extended(w: Pt[], pip: number, tip: number) {
    return dist(w[tip], w[0]) > dist(w[pip], w[0]) * 1.1;
}

// Thumb is ignored on purpose: it's ambiguous in all three poses.
function classify(w: Pt[] | undefined): Move | null {
    if (!w) return null;
    const idx = extended(w, 6, 8);
    const mid = extended(w, 10, 12);
    const ring = extended(w, 14, 16);
    const pinky = extended(w, 18, 20);

    if (idx && mid && ring && pinky) return "paper";
    if (idx && mid && !ring && !pinky) return "scissors";
    if (!idx && !mid && !ring && !pinky) return "rock";
    return null;
}

// Index + pinky up, middle + ring curled, thumb out. Trust MediaPipe's own
// label too, but the geometry check keeps it working when the hand is rotated.
function loveYou(w: Pt[] | undefined, gesture: string | undefined) {
    if (gesture === "ILoveYou") return true;
    if (!w) return false;
    const thumbOut = dist(w[4], w[17]) > dist(w[2], w[17]) * 1.2;
    return (
        thumbOut &&
        extended(w, 6, 8) &&
        extended(w, 18, 20) &&
        !extended(w, 10, 12) &&
        !extended(w, 14, 16)
    );
}

const BEATS: Record<Move, Move> = { rock: "scissors", paper: "rock", scissors: "paper" };

export type RpsOptions = {
    holdFrames?: number; // frames both hands must agree before a round counts
    cooldownMs?: number; // minimum lockout after a round
};

// Fires one round when both hands hold a valid move steadily. After a round it
// stays locked until the hands change or drop, so holding a pose can't spam rounds.
export function createRps({ holdFrames = 12, cooldownMs = 2200 }: RpsOptions = {}) {
    let pairKey = "";
    let holdCount = 0;
    let lockedUntil = 0;
    let lockedKey = "";
    let loveCount = 0;
    let loveArmed = true;

    // True once when any hand holds the sign. Must be released before it can
    // fire again, so dismissing while still holding it doesn't reopen it.
    function proposal(result: GestureRecognizerResult): boolean {
        const seen = result.landmarks.some((_, i) =>
            loveYou(result.worldLandmarks[i], result.gestures[i]?.[0]?.categoryName)
        );
        if (!seen) {
            loveCount = 0;
            loveArmed = true;
            return false;
        }
        loveCount++;
        if (loveCount < holdFrames || !loveArmed) return false;
        loveArmed = false;
        return true;
    }

    function detect(result: GestureRecognizerResult, now: number): RpsRound | null {
        // Only exactly two hands, each showing a known move.
        const hands = result.landmarks.map((lm, i) => ({
            // Preview is mirrored, so screen x is 1 - x.
            x: 1 - lm[0].x,
            move: classify(result.worldLandmarks[i]),
        }));
        const [h0, h1] = hands;

        if (hands.length !== 2 || !h0.move || !h1.move) {
            pairKey = "";
            holdCount = 0;
            // Hands dropped or went neutral: re-arm once the cooldown is over.
            if (now >= lockedUntil) lockedKey = "";
            return null;
        }

        const [lm, rm] = h0.x <= h1.x ? [h0.move, h1.move] : [h1.move, h0.move];
        const key = `${lm}|${rm}`;

        if (key !== pairKey) {
            pairKey = key;
            holdCount = 0;
            // A different pair also re-arms, once the cooldown is over.
            if (key !== lockedKey && now >= lockedUntil) lockedKey = "";
        }
        holdCount++;

        if (holdCount < holdFrames || now < lockedUntil || key === lockedKey) return null;

        lockedUntil = now + cooldownMs;
        lockedKey = key;
        return {
            left: lm,
            right: rm,
            outcome:
                lm === rm
                    ? "draw"
                    : BEATS[lm] === rm
                        ? "left"
                        : "right",
        };
    }

    function reset() {
        pairKey = "";
        holdCount = 0;
        lockedUntil = 0;
        lockedKey = "";
        loveCount = 0;
        loveArmed = true;
    }

    return { detect, proposal, reset };
}
