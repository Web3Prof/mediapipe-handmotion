import { motion } from "framer-motion";
import type { Move, RpsRound } from "@/lib/rps";

// One 2s scene in the middle of the preview. Every keyframe array below has 7
// values, one per entry in T, so the whole round shares a single timeline.
export const RPS_DURATION_MS = 2000;

const T = [0, 0.15, 0.3, 0.45, 0.6, 0.8, 1];
const tr = { duration: 2, times: T, ease: "easeInOut" as const };

const INK = "#2e2a20";
const STROKE = { stroke: INK, strokeWidth: 3, strokeLinejoin: "round" as const };

// All icons are drawn around (0,0), roughly 80px across.

function Rock() {
    return (
        <g>
            <path
                d="M-34 -6 L-18 -32 L12 -36 L34 -14 L38 14 L16 34 L-16 32 L-36 14 Z"
                fill="#a79c88"
                {...STROKE}
            />
            <path d="M-18 -32 L-4 -8 L-36 14 M-4 -8 L16 34 M-4 -8 L34 -14" fill="none" stroke={INK} strokeWidth={2} strokeLinejoin="round" opacity={0.55} />
        </g>
    );
}

function PaperLines({ y = [-18, -4, 10, 24] }: { y?: number[] }) {
    return (
        <g stroke={INK} strokeWidth={2} strokeLinecap="round" opacity={0.4}>
            {y.map((v) => (
                <path key={v} d={`M-20 ${v} H20`} />
            ))}
        </g>
    );
}

function Paper() {
    return (
        <g>
            <rect x={-30} y={-38} width={60} height={76} rx={4} fill="#fffdf6" {...STROKE} />
            <PaperLines />
        </g>
    );
}

// An arm is one blade + one finger ring. The invisible rect centers the bbox
// on the pivot so framer's fill-box rotation turns around the screw.
export function Arm({
    animate,
    transition,
    fill,
}: {
    animate: Record<string, number[] | number>;
    transition?: object;
    fill: string;
}) {
    return (
        <motion.g animate={animate} transition={transition ?? tr} initial={false}>
            <rect x={-60} y={-60} width={120} height={120} fill="none" />
            <path d="M-3 2 L-5 -44 L4 -42 L4 2 Z" fill={fill} {...STROKE} />
            <ellipse cx={0} cy={26} rx={8} ry={11} fill="none" stroke={INK} strokeWidth={4} />
        </motion.g>
    );
}

function Scissors({ open = [10, 10, 10, 10, 10, 10, 10] }: { open?: number[] }) {
    return (
        <g>
            <Arm animate={{ rotate: open }} fill="#cfd5dc" />
            <Arm animate={{ rotate: open.map((v) => -v) }} fill="#b7bec7" />
            <circle r={3.5} fill={INK} />
        </g>
    );
}

function Spark({ times, at = 0 }: { times: number[]; at?: number }) {
    // Burst peaks at each entry of `times` (indexes into T).
    const scale = T.map((_, i) => (times.includes(i) ? 1.4 : 0));
    const opacity = T.map((_, i) => (times.includes(i) ? 1 : 0));
    return (
        <motion.polygon
            points="0,-46 9,-14 40,-22 18,2 44,24 12,18 6,48 -6,20 -38,34 -18,6 -46,-12 -12,-14"
            fill="#ffd23f"
            stroke={INK}
            strokeWidth={3}
            strokeLinejoin="round"
            initial={false}
            style={{ x: at }}
            animate={{ scale, opacity }}
            transition={tr}
        />
    );
}

const mirror = (a: number[]) => a.map((v) => -v);

// Draw: both hands slam together, bounce, slam again.
function Clash({ left, right }: { left: Move; right: Move }) {
    const x = [-170, -80, -26, -64, -26, -36, -36];
    const rot = [0, 0, 10, -5, 10, 0, 0];
    const icon = (m: Move) => (m === "rock" ? <Rock /> : m === "paper" ? <Paper /> : <Scissors />);
    return (
        <>
            <motion.g initial={false} animate={{ x, rotate: rot }} transition={tr}>
                {icon(left)}
            </motion.g>
            <motion.g initial={false} animate={{ x: mirror(x), rotate: mirror(rot) }} transition={tr}>
                {icon(right)}
            </motion.g>
            <Spark times={[2, 4]} />
        </>
    );
}

// Paper folds over the rock until it's a wrapped bundle.
function PaperWraps({ w }: { w: number }) {
    const l = -w;
    return (
        <>
            <motion.g
                initial={false}
                animate={{ x: [l * 170, l * 70, 0, 0, 0, 0, 0], scale: [1, 1, 1, 0.95, 0.85, 0.85, 0.85] }}
                transition={tr}
            >
                <Rock />
            </motion.g>
            <motion.g
                initial={false}
                animate={{
                    x: [w * 170, w * 100, w * 50, 0, 0, 0, 0],
                    scale: [1, 1, 1.3, 2.1, 1.5, 1.4, 1.4],
                    rotate: [0, 0, -8, 6, 0, 0, 0],
                }}
                transition={tr}
            >
                <motion.rect
                    x={-30}
                    y={-38}
                    width={60}
                    height={76}
                    fill="#fffdf6"
                    {...STROKE}
                    initial={false}
                    animate={{ rx: [4, 4, 4, 6, 30, 38, 38] }}
                    transition={tr}
                />
                <motion.g
                    initial={false}
                    animate={{ opacity: [1, 1, 1, 0.6, 0, 0, 0] }}
                    transition={tr}
                >
                    <PaperLines />
                </motion.g>
                <motion.path
                    d="M-30 0 Q0 -8 30 0 M0 -38 Q8 0 0 38"
                    fill="none"
                    stroke={INK}
                    strokeWidth={2}
                    strokeLinecap="round"
                    opacity={0}
                    initial={false}
                    animate={{ opacity: [0, 0, 0, 0, 0.7, 0.7, 0.7] }}
                    transition={tr}
                />
            </motion.g>
        </>
    );
}

// Scissors sweep across the paper, snipping a zigzag cut, and the halves fall apart.
function ScissorsCut({ w }: { w: number }) {
    const l = -w;
    const top = "M-30 0 V-38 H30 V0";
    const bot = "M-30 0 V38 H30 V0";
    const zig = "M-30 0 L-20 4 L-10 -2 L0 3 L10 -2 L20 4 L30 0";
    const half = (dir: 1 | -1) => ({
        y: [0, 0, 0, 0, dir * 8, dir * 18, dir * 26],
        rotate: [0, 0, 0, 0, dir * -4, dir * -8, dir * -10],
        opacity: [1, 1, 1, 1, 1, 0.8, 0],
    });
    return (
        <>
            <motion.g initial={false} animate={{ x: [l * 170, l * 70, 0, 0, 0, 0, 0] }} transition={tr}>
                {/* Top half */}
                <motion.g initial={false} animate={half(-1)} transition={tr}>
                    <path d="M-30 -38 H30 V0 L20 4 L10 -2 L0 3 L-10 -2 L-20 4 L-30 0 Z" fill="#fffdf6" />
                    <path d={top} fill="none" {...STROKE} />
                    <motion.path d={zig} fill="none" {...STROKE} initial={false} animate={{ opacity: [0, 0, 0, 0, 1, 1, 1] }} transition={tr} />
                    <PaperLines y={[-26, -12]} />
                </motion.g>
                {/* Bottom half */}
                <motion.g initial={false} animate={half(1)} transition={tr}>
                    <path d={`${zig} V38 H-30 Z`} fill="#fffdf6" />
                    <path d={bot} fill="none" {...STROKE} />
                    <motion.path d={zig} fill="none" {...STROKE} initial={false} animate={{ opacity: [0, 0, 0, 0, 1, 1, 1] }} transition={tr} />
                    <PaperLines y={[14, 28]} />
                </motion.g>
            </motion.g>

            {/* Cut line that follows the blades */}
            <motion.path
                d={`M${w * 40} 0 H${l * 40}`}
                stroke={INK}
                strokeWidth={2}
                strokeDasharray="4 5"
                fill="none"
                initial={false}
                animate={{ pathLength: [0, 0, 0, 0.5, 1, 1, 1], opacity: [0, 0, 1, 1, 1, 0, 0] }}
                transition={tr}
            />

            <motion.g
                initial={false}
                animate={{ x: [w * 190, w * 130, w * 60, 0, l * 50, l * 90, l * 190] }}
                transition={tr}
            >
                <g transform={`rotate(${-w * 90})`}>
                    <Scissors open={[20, 20, 4, 20, 4, 20, 20]} />
                </g>
            </motion.g>
        </>
    );
}

// Rock rams in and snaps the scissors in two.
function RockCrushes({ w }: { w: number }) {
    const l = -w;
    const arm = (spin: number, up: number) => ({
        x: [0, 0, 0, l * 30, l * 70, l * 105, l * 130],
        y: [0, 0, 0, up, up * 0.3, 40, 90],
        rotate: [spin * 8, spin * 8, spin * 8, spin * 40, spin * 90, spin * 140, spin * 190],
        opacity: [1, 1, 1, 1, 1, 0.6, 0],
    });
    return (
        <>
            <Arm animate={arm(1, -34)} fill="#cfd5dc" />
            <Arm animate={arm(-1, -14)} fill="#b7bec7" />
            <motion.g
                initial={false}
                animate={{
                    x: [w * 180, w * 110, w * 42, w * 14, w * 14, w * 14, w * 14],
                    scaleX: [1, 1, 1.15, 1, 1, 1, 1],
                    scaleY: [1, 1, 0.9, 1, 1, 1, 1],
                }}
                transition={tr}
            >
                <Rock />
            </motion.g>
            <Spark times={[2]} at={w * 24} />
        </>
    );
}

function Scene({ round }: { round: RpsRound }) {
    if (round.outcome === "draw") return <Clash left={round.left} right={round.right} />;
    const w = round.outcome === "left" ? -1 : 1;
    const winning = round.outcome === "left" ? round.left : round.right;
    if (winning === "paper") return <PaperWraps w={w} />;
    if (winning === "scissors") return <ScissorsCut w={w} />;
    return <RockCrushes w={w} />;
}

const LABEL: Record<RpsRound["outcome"], string> = {
    left: "Left wins",
    right: "Right wins",
    draw: "Draw",
};

export default function RpsClash({ round }: { round: RpsRound }) {
    return (
        <motion.div
            className="pointer-events-none absolute inset-0 grid place-items-center"
            initial={{ opacity: 0 }}
            animate={{ opacity: [0, 1, 1, 0] }}
            transition={{ duration: 2, times: [0, 0.08, 0.9, 1] }}
        >
            <div className="flex flex-col items-center gap-2 rounded-3xl bg-[#f4ecdd]/70 px-8 py-5 backdrop-blur-sm">
                <svg viewBox="-200 -90 400 180" className="w-[min(70vw,26rem)] overflow-visible">
                    <Scene round={round} />
                </svg>
                <p className="text-lg font-semibold tracking-tight text-[#2e2a20]">
                    {LABEL[round.outcome]}
                </p>
            </div>
        </motion.div>
    );
}

function Sparkle({ x, y, delay }: { x: number; y: number; delay: number }) {
    return (
        <motion.path
            d="M0 -9 Q1.5 -1.5 9 0 Q1.5 1.5 0 9 Q-1.5 1.5 -9 0 Q-1.5 -1.5 0 -9 Z"
            fill="#fff3b0"
            stroke={INK}
            strokeWidth={1.5}
            style={{ x, y }}
            initial={{ scale: 0, opacity: 0 }}
            animate={{ scale: [0, 1.2, 0], opacity: [0, 1, 0] }}
            transition={{ duration: 1.6, delay: 1.2 + delay, repeat: Infinity, repeatDelay: 0.4 }}
        />
    );
}

// Sticks around until the parent dismisses it.
export function Proposal() {
    return (
        <motion.div
            className="pointer-events-none absolute inset-0 grid place-items-center bg-black/35 backdrop-blur-[2px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
        >
            <motion.div
                className="flex flex-col items-center gap-3 rounded-3xl bg-[#f4ecdd]/90 px-10 py-6"
                initial={{ scale: 0.7, y: 20 }}
                animate={{ scale: 1, y: 0 }}
                transition={{ type: "spring", stiffness: 220, damping: 18 }}
            >
                <svg viewBox="-100 -75 200 150" className="w-[min(60vw,18rem)] overflow-visible">
                    {/* Lid, hinged at the back edge of the box. Invisible rect centers the bbox on the hinge. */}
                    <motion.g
                        initial={{ scaleY: 0.05 }}
                        animate={{ scaleY: 1 }}
                        transition={{ delay: 0.5, duration: 0.7, ease: [0.34, 1.4, 0.64, 1] }}
                    >
                        <rect x={-60} y={-100} width={120} height={244} fill="none" />
                        <path d="M-38 22 L38 22 L34 -32 L-34 -32 Z" fill="#5c1730" {...STROKE} />
                        <path d="M-30 18 L30 18 L27 -26 L-27 -26 Z" fill="#8a2a4c" />
                    </motion.g>

                    {/* Ring rises out of the box */}
                    <motion.g
                        initial={{ y: 30, opacity: 0, scale: 0.6 }}
                        animate={{ y: -14, opacity: 1, scale: 1 }}
                        transition={{ delay: 1, duration: 0.8, ease: [0.34, 1.3, 0.64, 1] }}
                    >
                        <motion.g
                            animate={{ y: [0, -5, 0] }}
                            transition={{ delay: 1.9, duration: 2, repeat: Infinity, ease: "easeInOut" }}
                        >
                            <ellipse cx={0} cy={4} rx={14} ry={16} fill="none" stroke="#e8b923" strokeWidth={6} />
                            <ellipse cx={0} cy={4} rx={14} ry={16} fill="none" stroke={INK} strokeWidth={1.5} opacity={0.5} />
                            <polygon points="0,-24 9,-14 0,-4 -9,-14" fill="#c9f1ff" {...STROKE} strokeWidth={2.5} />
                            <path d="M-9 -14 H9 M0 -24 L-3 -14 L0 -4 L3 -14 Z" fill="none" stroke={INK} strokeWidth={1.5} opacity={0.6} />
                        </motion.g>
                    </motion.g>

                    <Sparkle x={-26} y={-30} delay={0} />
                    <Sparkle x={24} y={-38} delay={0.5} />
                    <Sparkle x={34} y={-6} delay={1} />
                    <Sparkle x={-36} y={-4} delay={1.3} />

                    {/* Box front */}
                    <path d="M-40 22 L40 22 L36 62 L-36 62 Z" fill="#7a1f3d" {...STROKE} />
                    <ellipse cx={0} cy={22} rx={40} ry={7} fill="#b23a63" {...STROKE} />
                    <path d="M-40 34 H40" stroke="#e8b923" strokeWidth={3} opacity={0.8} />
                </svg>

                <motion.p
                    className="text-2xl font-semibold tracking-tight text-[#2e2a20]"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 1, duration: 0.5 }}
                >
                    Will you marry me?
                </motion.p>
            </motion.div>
        </motion.div>
    );
}
