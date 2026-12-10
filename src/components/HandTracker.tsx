import { useEffect, useRef, useState } from "react";
import {
    DrawingUtils,
    FilesetResolver,
    GestureRecognizer,
} from "@mediapipe/tasks-vision";
import { Card, Switch } from "@heroui/react";
import { Camera, CameraOff, ChevronDown, Maximize, Minimize } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { cnm } from "@/utils/style";
import { createPalmBloom } from "@/lib/palmBloom";
import { createTipSmoother, hueStrips, readHue } from "@/lib/hueFilter";
import { createBoomClap, createConfetti, createPersonMask } from "@/lib/boomClap";
import { createRps, type RpsRound } from "@/lib/rps";
import RpsClash, { Proposal, RPS_DURATION_MS } from "@/components/RpsClash";

type HandGesture = {
    handedness: string; // "Left" / "Right" from MediaPipe
    gesture: string;
    score: number;
};

type Flower = { id: number; xPct: number; yPct: number };

type Mode = "bloom" | "hue" | "blur" | "rps" | "confetti";

const MODES: { value: Mode; label: string; about: string }[] = [
    {
        value: "bloom",
        label: "Palm bloom",
        about: "Close and open you hand to pop a flower.",
    },
    {
        value: "hue",
        label: "Color hue",
        about: "Hold up both hands and spread your fingers. Each gap between fingers will show each own color.",
    },
    {
        value: "blur",
        label: "Blur",
        about: "Play with your index and thumb fingers. Hold it upright, upside down, or twisted.",
    },
    {
        value: "rps",
        label: "Rock paper scissors",
        about: "Play rock-paper-scissors with two hands. Psst... There's a hidden animation ;)",
    },
    {
        value: "confetti",
        label: "Confetti",
        about: "Show both open palms and confetti bursts from the middle.",
    },
];

// Pinned to the installed package, an unversioned URL would pull a mismatched wasm.
const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm";

// Tolerance 10% maps to MediaPipe's default 0.5 confidence. Higher is more forgiving.
const confidenceFor = (tolerancePct: number) => Math.min(0.9, Math.max(0.1, 0.6 - tolerancePct / 100));

// Shared by every text field and select so heights and focus states match.
const FIELD =
    "h-9 rounded-lg border border-[#e4dac6] bg-white text-sm outline-none transition-[border-color,box-shadow] focus:border-[#d6c9ad] focus:ring-2 focus:ring-[#d6c9ad]/40 disabled:opacity-50";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="flex flex-col gap-3 border-t border-[#e8e0cf] pt-5 first:border-t-0 first:pt-0">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[#9c9284]">{title}</h3>
            {children}
        </section>
    );
}

// Label left, control right. The label wraps the control so the whole row is clickable.
function Row({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <label className="flex min-h-9 items-center justify-between gap-3 text-sm">
            {label}
            {children}
        </label>
    );
}

function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
    return (
        <Switch isSelected={value} onChange={onChange} className="flex min-h-9 w-full justify-between">
            <Switch.Content className="text-sm">{label}</Switch.Content>
            <Switch.Control>
                <Switch.Thumb />
            </Switch.Control>
        </Switch>
    );
}

// Native select with a custom chevron so the arrow gets proper right spacing.
function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
    return (
        <div className="relative">
            <select {...props} className={cnm(FIELD, "w-full appearance-none pl-3 pr-9")} />
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-[#9c9284]" />
        </div>
    );
}

function PctSlider({
    label,
    value,
    onChange,
}: {
    label: string;
    value: number;
    onChange: (v: number) => void;
}) {
    return (
        <label className="flex flex-col gap-1.5">
            <span className="flex items-center justify-between text-sm">
                {label}
                <span className="tabular-nums text-[#9c9284]">{value}%</span>
            </span>
            <input
                type="range"
                min={5}
                max={100}
                step={5}
                value={value}
                onChange={(e) => onChange(Number(e.target.value))}
                className="accent-[#2e2a20]"
            />
        </label>
    );
}

export default function HandTracker() {
    const videoRef = useRef<HTMLVideoElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const previewRef = useRef<HTMLDivElement>(null);
    const recognizerRef = useRef<GestureRecognizer | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const rafRef = useRef(0);
    const skeletonRef = useRef(true);
    const effectRef = useRef(true);
    const hueModeRef = useRef(false);
    const bloomEnabledRef = useRef(true);
    const bloomRef = useRef<ReturnType<typeof createPalmBloom> | null>(null);
    const tipSmootherRef = useRef<ReturnType<typeof createTipSmoother> | null>(null);
    const flowerIdRef = useRef(0);
    const confettiCanvasRef = useRef<HTMLCanvasElement>(null);
    const confettiRef = useRef<ReturnType<typeof createConfetti> | null>(null);
    const personMaskRef = useRef<ReturnType<typeof createPersonMask> | null>(null);
    const boomClapRef = useRef<ReturnType<typeof createBoomClap> | null>(null);
    const confettiOnRef = useRef(false);
    const confettiOptsRef = useRef({ densityPct: 50, sizePct: 50 });
    const rpsOnRef = useRef(false);
    const proposalRef = useRef(false);
    const rpsRef = useRef<ReturnType<typeof createRps> | null>(null);
    const rpsTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    const [ready, setReady] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [cameraOn, setCameraOn] = useState(true);
    const [skeletonOn, setSkeletonOn] = useState(true);
    const [labelsOn, setLabelsOn] = useState(true);
    const settingsRef = useRef<HTMLDivElement>(null);
    const [moreBelow, setMoreBelow] = useState(false);

    // Show the bottom fade only while there's still something to scroll to.
    const syncMoreBelow = () => {
        const el = settingsRef.current;
        if (el) setMoreBelow(el.scrollTop + el.clientHeight < el.scrollHeight - 1);
    };

    useEffect(() => {
        const el = settingsRef.current;
        if (!el) return;
        const ro = new ResizeObserver(syncMoreBelow);
        ro.observe(el);
        // Content height changes too, e.g. the confetti sliders appearing.
        Array.from(el.children).forEach((c) => ro.observe(c));
        return () => ro.disconnect();
    }, []);
    const [mode, setMode] = useState<Mode>("bloom");
    const [density, setDensity] = useState(100);
    const [size, setSize] = useState(100);
    const [tolerance, setTolerance] = useState(10);
    const [toleranceText, setToleranceText] = useState("10");
    const [effectMode, setEffectMode] = useState<"blur" | "hue" | null>(null);
    const [hueColors, setHueColors] = useState<string[]>([]);
    const [numHands, setNumHands] = useState(2);
    const [handsText, setHandsText] = useState("2");
    const [handsDetected, setHandsDetected] = useState(0);
    const [gestures, setGestures] = useState<HandGesture[]>([]);
    const [flowers, setFlowers] = useState<Flower[]>([]);
    const [cameras, setCameras] = useState<{ id: string; label: string }[]>([]);
    const [cameraId, setCameraId] = useState("");
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [proposal, setProposal] = useState(false);
    const [round, setRound] = useState<(RpsRound & { id: number }) | null>(null);

    // Hue and blur are the pixel effects, the others own the frame differently.
    const bloomOn = mode === "bloom";
    const hueMode = mode === "hue";
    const effectOn = mode === "hue" || mode === "blur";
    const rpsOn = mode === "rps";
    const confettiOn = mode === "confetti";
    const current = MODES.find((m) => m.value === mode)!;

    // Mirror-corrected because the preview is flipped (-scale-x-100).
    if (!bloomRef.current) bloomRef.current = createPalmBloom({ mirror: true });
    if (!tipSmootherRef.current) tipSmootherRef.current = createTipSmoother();
    if (!rpsRef.current) rpsRef.current = createRps();
    if (!boomClapRef.current) boomClapRef.current = createBoomClap();

    // Let the draw loop read the latest toggle without restarting the effect.
    useEffect(() => {
        skeletonRef.current = skeletonOn;
    }, [skeletonOn]);

    useEffect(() => {
        effectRef.current = effectOn;
        hueModeRef.current = hueMode;
    }, [effectOn, hueMode]);

    // Drop any armed fist state when bloom is switched off so it can't fire a
    // stale flower the moment it's switched back on.
    useEffect(() => {
        bloomEnabledRef.current = bloomOn;
        if (!bloomOn) bloomRef.current?.reset();
    }, [bloomOn]);

    // Sliders are read by the draw loop through a ref, so no model restart.
    useEffect(() => {
        confettiOptsRef.current = { densityPct: density, sizePct: size };
    }, [density, size]);

    // Leaving the mode clears what's still falling and re-arms the clap.
    useEffect(() => {
        confettiOnRef.current = confettiOn;
        boomClapRef.current?.reset();
        personMaskRef.current?.reset();
        if (!confettiOn) confettiRef.current?.clear();
    }, [confettiOn]);

    useEffect(() => {
        const person = createPersonMask();
        personMaskRef.current = person;
        confettiRef.current = createConfetti(confettiCanvasRef.current!, person.get);
        return () => {
            confettiRef.current?.clear();
            person.close();
        };
    }, []);

    // Segmenter loads on first use. Waiting for ready also avoids two wasm loads racing.
    useEffect(() => {
        if (ready && confettiOn) personMaskRef.current?.load(WASM_URL);
    }, [ready, confettiOn]);

    // RPS owns the whole frame: it needs exactly 2 hands and replaces the other
    // effects, so clear any round in flight and re-arm when it's toggled.
    useEffect(() => {
        rpsOnRef.current = rpsOn;
        rpsRef.current?.reset();
        clearTimeout(rpsTimerRef.current);
        setRound(null);
        proposalRef.current = false;
        setProposal(false);
    }, [rpsOn]);

    // The proposal stays up until any key or pointer press.
    useEffect(() => {
        if (!proposal) return;
        const close = () => {
            proposalRef.current = false;
            setProposal(false);
        };
        window.addEventListener("keydown", close);
        window.addEventListener("pointerdown", close);
        return () => {
            window.removeEventListener("keydown", close);
            window.removeEventListener("pointerdown", close);
        };
    }, [proposal]);

    // Keep the button icon in sync with the actual fullscreen state, including
    // when the user leaves via Esc.
    useEffect(() => {
        const onChange = () =>
            setIsFullscreen(document.fullscreenElement === previewRef.current);
        document.addEventListener("fullscreenchange", onChange);
        return () => document.removeEventListener("fullscreenchange", onChange);
    }, []);

    const toggleFullscreen = () => {
        if (document.fullscreenElement) document.exitFullscreen();
        else previewRef.current?.requestFullscreen();
    };

    // Load the model once. GestureRecognizer also returns hand landmarks,
    // so we get the skeleton and the gesture from a single pass.
    useEffect(() => {
        let cancelled = false;

        (async () => {
            try {
                const vision = await FilesetResolver.forVisionTasks(WASM_URL);
                const recognizer = await GestureRecognizer.createFromOptions(vision, {
                    baseOptions: {
                        modelAssetPath:
                            "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task",
                        delegate: "GPU",
                    },
                    runningMode: "VIDEO",
                    numHands: 2,
                });

                if (cancelled) {
                    recognizer.close();
                    return;
                }
                recognizerRef.current = recognizer;
                setReady(true);
            } catch {
                setError("Failed to load the hand tracking model.");
            }
        })();

        return () => {
            cancelled = true;
            recognizerRef.current?.close();
            recognizerRef.current = null;
        };
    }, []);

    // Apply hand count changes live, no need to rebuild the model.
    useEffect(() => {
        if (!ready) return;
        const c = confidenceFor(tolerance);
        recognizerRef.current?.setOptions({
            numHands: rpsOn ? 2 : numHands,
            minHandDetectionConfidence: c,
            minHandPresenceConfidence: c,
            minTrackingConfidence: c,
        });
    }, [ready, numHands, rpsOn, tolerance]);

    // Labels only show up once camera permission is granted, so refresh after
    // the stream starts too.
    const refreshCameras = async () => {
        const devices = await navigator.mediaDevices.enumerateDevices();
        setCameras(
            devices
                .filter((d) => d.kind === "videoinput")
                .map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }))
        );
    };

    useEffect(() => {
        refreshCameras();
        navigator.mediaDevices.addEventListener("devicechange", refreshCameras);
        return () => navigator.mediaDevices.removeEventListener("devicechange", refreshCameras);
    }, []);

    // Camera stream + detection loop.
    useEffect(() => {
        if (!ready || !cameraOn) return;

        let active = true;
        let draw: DrawingUtils | null = null;
        const video = videoRef.current!;

        (async () => {
            try {
                const stream = await navigator.mediaDevices.getUserMedia({
                    video: {
                        ...(cameraId
                            ? { deviceId: { exact: cameraId } }
                            : { facingMode: "user" }),
                        width: { ideal: 1280 },
                        height: { ideal: 720 },
                    },
                });
                if (!active) {
                    stream.getTracks().forEach((t) => t.stop());
                    return;
                }
                streamRef.current = stream;
                video.srcObject = stream;
                await video.play();
                refreshCameras();
                loop();
            } catch {
                setError("Camera access was denied or unavailable.");
            }
        })();

        function loop() {
            if (!active) return;

            const recognizer = recognizerRef.current;
            const canvas = canvasRef.current;

            if (recognizer && canvas && video.readyState >= 2) {
                const ctx = canvas.getContext("2d")!;
                if (!draw) draw = new DrawingUtils(ctx);

                if (canvas.width !== video.videoWidth) {
                    canvas.width = video.videoWidth;
                    canvas.height = video.videoHeight;
                }

                const result = recognizer.recognizeForVideo(video, performance.now());
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                setHandsDetected(result.landmarks.length);

                // Pair up each hand's gesture with its handedness.
                setGestures(
                    result.gestures.map((g, i) => ({
                        handedness: result.handedness[i]?.[0]?.categoryName ?? "",
                        gesture: g[0]?.categoryName ?? "None",
                        score: g[0]?.score ?? 0,
                    }))
                );

                // Fist -> open palm pops a flower at the palm center.
                if (bloomEnabledRef.current && !rpsOnRef.current) {
                    for (const bloom of bloomRef.current!.detect(result)) {
                        const id = flowerIdRef.current++;
                        setFlowers((f) => [
                            ...f,
                            { id, xPct: bloom.xPct, yPct: bloom.yPct },
                        ]);
                        setTimeout(() => {
                            setFlowers((f) => f.filter((x) => x.id !== id));
                        }, 3000);
                    }
                }

                if (confettiOnRef.current) {
                    personMaskRef.current?.update(video, performance.now());
                    if (boomClapRef.current!.detect(result, performance.now())) {
                        confettiRef.current?.burst(confettiOptsRef.current);
                    }
                }

                // Hue mode replaces the pinch distortion. It needs two hands: each
                // area is a quad between two adjacent open fingers, spanning the
                // left hand's tips and the right's, with the section's filter applied
                // to the video inside. Curl a finger to collapse its section.
                if (rpsOnRef.current) {
                    setEffectMode(null);
                    setHueColors([]);
                    if (rpsRef.current!.proposal(result) && !proposalRef.current) {
                        proposalRef.current = true;
                        setProposal(true);
                        clearTimeout(rpsTimerRef.current);
                        setRound(null);
                    }
                    const next = proposalRef.current
                        ? null
                        : rpsRef.current!.detect(result, performance.now());
                    if (next) {
                        setRound({ ...next, id: flowerIdRef.current++ });
                        clearTimeout(rpsTimerRef.current);
                        rpsTimerRef.current = setTimeout(() => setRound(null), RPS_DURATION_MS);
                    }
                } else if (effectRef.current && hueModeRef.current && result.landmarks.length >= 2) {
                    const a = readHue(result.landmarks[0]);
                    const b = readHue(result.landmarks[1]);
                    // Key by handedness so each hand keeps its own smoothed track.
                    const k0 = result.handedness[0]?.[0]?.categoryName ?? "0";
                    const k1 = result.handedness[1]?.[0]?.categoryName ?? "1";
                    const smoother = tipSmootherRef.current!;
                    const strips = hueStrips(
                        a,
                        b,
                        smoother.smooth(k0, a.tips),
                        smoother.smooth(k1, b.tips)
                    );

                    for (const strip of strips) {
                        const q = strip.quad;
                        ctx.save();
                        ctx.beginPath();
                        ctx.moveTo(q[0].x * canvas.width, q[0].y * canvas.height);
                        for (let i = 1; i < q.length; i++)
                            ctx.lineTo(q[i].x * canvas.width, q[i].y * canvas.height);
                        ctx.closePath();
                        ctx.clip();
                        // Repaint the video through the clip with the section's
                        // filter. Full-frame draw keeps pixels aligned under the clip.
                        ctx.filter = strip.filter;
                        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                        ctx.restore();
                    }
                    ctx.filter = "none";

                    setEffectMode(strips.length > 0 ? "hue" : null);
                    setHueColors(strips.map((s) => s.swatch));
                } else if (effectRef.current && hueModeRef.current) {
                    setEffectMode(null);
                    setHueColors([]);
                } else if (effectRef.current && !hueModeRef.current && result.landmarks.length > 0) {
                    setHueColors([]);
                    // Thumb (4) + index (8) tips define the area we distort the video in.
                    const hands = result.landmarks.slice(0, 2).map((lm) => ({
                        thumb: { x: lm[4].x * canvas.width, y: lm[4].y * canvas.height },
                        index: { x: lm[8].x * canvas.width, y: lm[8].y * canvas.height },
                    }));
                    const mode = "blur";
                    const filter = "blur(12px)";
                    setEffectMode(mode);

                    const fill = (pts: { x: number; y: number }[]) => {
                        const xs = pts.map((p) => p.x);
                        const ys = pts.map((p) => p.y);
                        const minX = Math.min(...xs);
                        const minY = Math.min(...ys);
                        const w = Math.max(...xs) - minX;
                        const h = Math.max(...ys) - minY;
                        if (w < 2 || h < 2) return;
                        ctx.save();
                        ctx.beginPath();
                        ctx.moveTo(pts[0].x, pts[0].y);
                        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
                        ctx.closePath();
                        ctx.clip();
                        ctx.filter = filter;
                        ctx.drawImage(video, minX, minY, w, h, minX, minY, w, h);
                        ctx.restore();
                    };

                    const [a, b] = hands;
                    if (b) {
                        fill([a.index, b.index, b.thumb, a.thumb]);
                    } else {
                        // Single hand: its own thumb<->index box.
                        fill([
                            a.thumb,
                            { x: a.index.x, y: a.thumb.y },
                            a.index,
                            { x: a.thumb.x, y: a.index.y },
                        ]);
                    }
                    ctx.filter = "none";
                } else {
                    setEffectMode(null);
                    setHueColors([]);
                }

                if (skeletonRef.current) {
                    for (const landmarks of result.landmarks) {
                        draw.drawConnectors(
                            landmarks,
                            GestureRecognizer.HAND_CONNECTIONS,
                            {
                                color: "#d73ba0",
                                lineWidth: 8,
                            }
                        );
                        draw.drawLandmarks(landmarks, {
                            color: "#19c7e2",
                            lineWidth: 5,
                        });
                    }
                }
            }

            rafRef.current = requestAnimationFrame(loop);
        }

        return () => {
            active = false;
            cancelAnimationFrame(rafRef.current);
            streamRef.current?.getTracks().forEach((t) => t.stop());
            streamRef.current = null;
            video.srcObject = null;
            personMaskRef.current?.reset();

            const canvas = canvasRef.current;
            const ctx = canvas?.getContext("2d");
            if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
            setHandsDetected(0);
            setGestures([]);
            setFlowers([]);
            clearTimeout(rpsTimerRef.current);
            setRound(null);
            proposalRef.current = false;
            setProposal(false);
            rpsRef.current?.reset();
            setEffectMode(null);
            setHueColors([]);
            bloomRef.current?.reset();
            tipSmootherRef.current?.reset();
        };
    }, [ready, cameraOn, cameraId]);

    const showUi = cameraOn && ready && !error;

    return (
        <div
            className="light min-h-screen bg-[#f4ecdd] text-[#2e2a20]"
            data-theme="light"
        >
            <div className="mx-auto max-w-6xl px-6 py-10">
                <header className="mb-8">
                    <h1 className="text-2xl font-semibold tracking-tight">MediaPipe Playground</h1>
                    <p className="mt-1 text-sm text-[#8f8474]">
                        Real-time body tracking with MediaPipe library.
                    </p>
                </header>

                <div className="flex flex-col gap-6 lg:flex-row">
                    <div
                        ref={previewRef}
                        className="relative aspect-video flex-1 overflow-hidden rounded-2xl border border-[#e4dac6] bg-[#efe7d6] shadow-sm"
                    >
                        <video
                            ref={videoRef}
                            autoPlay
                            playsInline
                            muted
                            className="h-full w-full -scale-x-100 object-cover"
                        />
                        <canvas
                            ref={canvasRef}
                            className="pointer-events-none absolute inset-0 h-full w-full -scale-x-100 object-cover"
                        />

                        <canvas
                            ref={confettiCanvasRef}
                            className="pointer-events-none absolute inset-0 z-10 h-full w-full"
                        />

                        {/* Coords are already mirror-corrected, so this layer isn't flipped. */}
                        <AnimatePresence>
                            {flowers.map((flower) => (
                                <motion.img
                                    key={flower.id}
                                    src="/assets/images/flower.png"
                                    alt=""
                                    initial={{ scale: 0, opacity: 0, rotate: -30 }}
                                    animate={{ scale: 1, opacity: 1, rotate: 0 }}
                                    exit={{ scale: 0.6, opacity: 0 }}
                                    transition={{ type: "spring", stiffness: 260, damping: 18 }}
                                    style={{
                                        left: `${flower.xPct}%`,
                                        top: `${flower.yPct}%`,
                                    }}
                                    className="pointer-events-none absolute size-24 -translate-x-1/2 -translate-y-1/2 select-none drop-shadow-md"
                                />
                            ))}
                        </AnimatePresence>

                        {round && <RpsClash key={round.id} round={round} />}
                        <AnimatePresence>{proposal && <Proposal />}</AnimatePresence>

                        {showUi && labelsOn && rpsOn && !round && (
                            <div className="absolute inset-x-0 bottom-3 flex justify-center">
                                <p className="rounded-full bg-white/80 px-3 py-1 text-xs backdrop-blur">
                                    {handsDetected === 2
                                        ? "Rock, paper or scissors. Hold it steady."
                                        : "Show both hands"}
                                </p>
                            </div>
                        )}

                        {!cameraOn && (
                            <div className="absolute inset-0 grid place-items-center bg-[#efe7d6] text-sm text-[#9c9284]">
                                Camera is off
                            </div>
                        )}
                        {cameraOn && !ready && !error && (
                            <div className="absolute inset-0 grid place-items-center text-sm text-[#9c9284]">
                                Loading model…
                            </div>
                        )}
                        {error && (
                            <div className="absolute inset-0 grid place-items-center px-6 text-center text-sm text-red-600">
                                {error}
                            </div>
                        )}

                        {showUi && labelsOn && (
                            <div className="absolute left-3 top-3 flex items-center gap-2 bg-white/80 rounded-full px-3 py-1 text-xs backdrop-blur">
                                <span
                                    className={cnm(
                                        "size-2 rounded-full",
                                        handsDetected > 0 ? "bg-green-500" : "bg-neutral-500"
                                    )}
                                />
                                {handsDetected > 0
                                    ? `${handsDetected} hand${handsDetected > 1 ? "s" : ""} tracked`
                                    : "No hands"}
                            </div>
                        )}

                        {showUi && labelsOn && effectMode && (
                            <div className="absolute right-3 top-3 flex items-center gap-2 rounded-full bg-white/80 px-3 py-1 text-xs font-medium capitalize backdrop-blur">
                                {effectMode}
                                {effectMode === "hue" && hueColors.length > 0 && (
                                    <span className="flex items-center gap-1">
                                        {hueColors.map((c) => (
                                            <span
                                                key={c}
                                                className="size-3 rounded-full ring-1 ring-black/10"
                                                style={{ backgroundColor: c }}
                                            />
                                        ))}
                                    </span>
                                )}
                            </div>
                        )}

                        {showUi && labelsOn && gestures.length > 0 && (
                            <div className="absolute left-3 top-12 flex flex-col gap-1.5">
                                {gestures.map((g, i) => (
                                    <div
                                        key={i}
                                        className="flex items-center gap-2 rounded-lg bg-white/80 px-3 py-1.5 text-xs backdrop-blur"
                                    >
                                        <span className="font-medium">
                                            Hand {i + 1}
                                            {g.handedness && (
                                                <span className="text-[#9c9284]">
                                                    {" "}
                                                    ({g.handedness})
                                                </span>
                                            )}
                                            :
                                        </span>
                                        <span className="text-[#d73ba0]">{g.gesture}</span>
                                        {g.score > 0 && (
                                            <span className="text-[#9c9284]">
                                                {Math.round(g.score * 100)}%
                                            </span>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}

                        <div className="absolute bottom-3 right-3 flex gap-2">
                            <button
                                type="button"
                                onClick={() => setCameraOn((on) => !on)}
                                aria-label={cameraOn ? "Close camera" : "Open camera"}
                                className="grid size-9 place-items-center rounded-full bg-white/80 text-[#2e2a20] opacity-70 backdrop-blur transition hover:opacity-100"
                            >
                                {cameraOn ? <Camera className="size-4" /> : <CameraOff className="size-4" />}
                            </button>
                            <button
                                type="button"
                                onClick={toggleFullscreen}
                                aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
                                className="grid size-9 place-items-center rounded-full bg-white/80 text-[#2e2a20] opacity-70 backdrop-blur transition hover:opacity-100"
                            >
                                {isFullscreen ? <Minimize className="size-4" /> : <Maximize className="size-4" />}
                            </button>
                        </div>
                    </div>

                    {/* The wrapper stretches to the preview height, the card is pinned to it. */}
                    <div className="relative w-full shrink-0 lg:w-80">
                        <Card className="border-[#e4dac6] bg-[#fbf7ec] lg:absolute lg:inset-0 lg:overflow-hidden">
                            <Card.Header>
                                <Card.Title>Settings</Card.Title>
                            </Card.Header>
                            <Card.Content
                                ref={settingsRef}
                                onScroll={syncMoreBelow}
                                data-lenis-prevent
                                className="scroll-soft flex flex-col gap-5 overflow-y-auto pr-2 lg:min-h-0 lg:flex-1 lg:pb-10"
                            >
                                <Section title="Mode">
                                    <Select
                                        value={mode}
                                        onChange={(e) => setMode(e.target.value as Mode)}
                                        aria-label="Mode"
                                    >
                                        {MODES.map((m) => (
                                            <option key={m.value} value={m.value}>
                                                {m.label}
                                            </option>
                                        ))}
                                    </Select>
                                    {/* Reserves 5 lines, enough for the longest copy, so rows below hold still. */}
                                    <p className="min-h-[5lh] text-xs leading-5 text-pretty text-[#9c9284]">
                                        {current.about}
                                    </p>
                                    {confettiOn && (
                                        <div className="flex flex-col gap-3">
                                            <PctSlider label="Density" value={density} onChange={setDensity} />
                                            <PctSlider label="Size" value={size} onChange={setSize} />
                                        </div>
                                    )}
                                </Section>

                                <Section title="Tracking">
                                    <Row label="Number of hands">
                                        <input
                                            type="number"
                                            min={1}
                                            max={4}
                                            value={rpsOn ? "2" : handsText}
                                            disabled={rpsOn}
                                            onChange={(e) => {
                                                const t = e.target.value;
                                                // allow empty while typing, only commit valid values
                                                if (t === "" || /^[1-4]$/.test(t)) {
                                                    setHandsText(t);
                                                    if (t !== "") setNumHands(Number(t));
                                                }
                                            }}
                                            onBlur={() => setHandsText(String(numHands))}
                                            className={cnm(FIELD, "w-20 px-3 text-center tabular-nums")}
                                        />
                                    </Row>

                                    <Row label="Accuracy tolerance">
                                        <span className="relative">
                                            <input
                                                type="number"
                                                min={0}
                                                max={50}
                                                step={5}
                                                value={toleranceText}
                                                onChange={(e) => {
                                                    const t = e.target.value;
                                                    setToleranceText(t);
                                                    const n = Number(t);
                                                    if (t !== "" && n >= 0 && n <= 50) setTolerance(n);
                                                }}
                                                onBlur={() => setToleranceText(String(tolerance))}
                                                className={cnm(FIELD, "w-20 pl-3 pr-6 text-center tabular-nums")}
                                            />
                                            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-[#9c9284]">
                                                %
                                            </span>
                                        </span>
                                    </Row>
                                </Section>

                                <Section title="Display">
                                    <Toggle label="Skeleton overlay" value={skeletonOn} onChange={setSkeletonOn} />
                                    <Toggle label="Label overlay" value={labelsOn} onChange={setLabelsOn} />
                                </Section>

                                <Section title="Camera">
                                    <Select
                                        value={cameraId}
                                        onChange={(e) => setCameraId(e.target.value)}
                                        aria-label="Camera"
                                    >
                                        <option value="">Default camera</option>
                                        {cameras.filter((c) => c.id).map((c) => (
                                            <option key={c.id} value={c.id}>
                                                {c.label}
                                            </option>
                                        ))}
                                    </Select>
                                </Section>
                            </Card.Content>
                            {/* Bottom padding above keeps the last row clear of this fade. */}
                            <div
                                aria-hidden
                                className={cnm(
                                    "pointer-events-none absolute inset-x-0 bottom-0 hidden h-12 bg-linear-to-t from-black/10 to-transparent transition-opacity duration-200 ease-out lg:block",
                                    moreBelow ? "opacity-100" : "opacity-0"
                                )}
                            />
                        </Card>
                    </div>
                </div>
            </div>
        </div>
    );
}
