import { useEffect, useRef } from "react";

// Tars hero background in pink: a sine sea seen through stepped squares.
// It shares the GPU with hand tracking, so it stays cheap: fixed low res, light mesh, 30fps.

const W = 900;
const H = 500;
const SEG = 128;

// Column heights of the stepped window, in % of the screen.
const STEPS = [30, 41, 52, 63, 74, 85, 96, 85, 74, 63, 52, 41, 30];
const COL = 100 / STEPS.length;
const CLIP = `polygon(0 0, 100% 0, ${STEPS.map((h, i) => [`${(i + 1) * COL}% ${h}%`, `${i * COL}% ${h}%`])
    .reverse()
    .flat()
    .join(", ")})`;
// Squares that blink on their own clocks: [column, top %, delay s].
const TILES = [[1, 19, 0], [2, 41, 1.3], [4, 52, 2.2], [6, 74, 0.7], [8, 63, 1.8], [10, 30, 0.4], [11, 19, 2.8]];

const VERT = `#version 300 es
in vec2 p;
uniform mat4 vp;
uniform float t;
out float e;
out float d;
void main() {
    e = sin(p.x * 2.448 + t * 1.598) * sin(p.y * 2.136 + t * 1.598) * 0.214 - 0.03;
    gl_Position = vp * vec4(p.x, e, p.y, 1.0);
    d = gl_Position.w;
}`;

const FRAG = `#version 300 es
precision mediump float;
in float e;
in float d;
out vec4 color;
void main() {
    vec3 sea = mix(vec3(1.0, 0.66, 0.83), vec3(0.93, 0.28, 0.6), clamp((e + 0.09) * 2.7, 0.0, 1.0));
    color = vec4(mix(sea, vec3(1.0), smoothstep(2.0, 6.0, d)), 1.0);
}`;

// Perspective (75deg) times a camera at (1, 1.4, 1) looking at the origin, column major.
function viewProjection() {
    const eye = [1, 1.4, 1];
    const len = Math.hypot(...eye);
    const z = eye.map((v) => v / len);
    const xl = Math.hypot(z[2], z[0]);
    const x = [z[2] / xl, 0, -z[0] / xl];
    const y = [z[1] * x[2], z[2] * x[0] - z[0] * x[2], -z[1] * x[0]];
    const f = 1 / Math.tan((75 * Math.PI) / 360);
    const sx = f / (W / H);
    const a = -100.1 / 99.9;
    const b = -20 / 99.9;
    return new Float32Array([
        x[0] * sx, y[0] * f, z[0] * a, -z[0],
        x[1] * sx, y[1] * f, z[1] * a, -z[1],
        x[2] * sx, y[2] * f, z[2] * a, -z[2],
        0, 0, -len * a + b, len,
    ]);
}

function startSea(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { antialias: false, powerPreference: "low-power" });
    if (!gl) return;

    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
        const shader = gl.createShader(type)!;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    gl.useProgram(program);

    const n = SEG + 1;
    const points = new Float32Array(n * n * 2);
    for (let i = 0; i < n * n; i++) {
        points[i * 2] = ((i % n) / SEG) * 12 - 6;
        points[i * 2 + 1] = (Math.floor(i / n) / SEG) * 12 - 6;
    }
    const index = new Uint16Array(SEG * SEG * 6);
    for (let i = 0; i < SEG * SEG; i++) {
        const a = i + Math.floor(i / SEG);
        index.set([a, a + n, a + 1, a + n, a + n + 1, a + 1], i * 6);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    gl.uniformMatrix4fv(gl.getUniformLocation(program, "vp"), false, viewProjection());
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(1, 1, 1, 1);

    const time = gl.getUniformLocation(program, "t");
    const draw = (seconds: number) => {
        gl.uniform1f(time, seconds);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.drawElements(gl.TRIANGLES, index.length, gl.UNSIGNED_SHORT, 0);
    };

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        draw(0);
        return;
    }
    let raf = 0;
    let last = 0;
    const tick = (ms: number) => {
        if (ms - last >= 32) {
            last = ms;
            draw(ms / 1000);
        }
        raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
}

export default function HeroBackdrop() {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => startSea(ref.current!), []);

    return (
        <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
            <canvas ref={ref} width={W} height={H} className="size-full" style={{ clipPath: CLIP }} />
            {TILES.map(([col, top, delay]) => (
                <span
                    key={col}
                    className="tars-blink absolute h-[11%] bg-white"
                    style={{ left: `${col * COL}%`, top: `${top}%`, width: `${COL}%`, animationDelay: `${delay}s` }}
                />
            ))}
            {/* Hairline drafting grid: straight columns, sagging rows. */}
            <svg viewBox="0 0 1300 100" preserveAspectRatio="none" className="absolute inset-0 size-full">
                <g fill="none" stroke="#000" strokeOpacity="0.1" strokeWidth="0.5">
                    {STEPS.map((h, i) => (
                        <path key={i} d={`M${i * 100} 0V${h}`} vectorEffect="non-scaling-stroke" />
                    ))}
                    {[8, 19, 30, 41].map((y) => (
                        <path key={y} d={`M0 ${y}Q650 ${y + 8} 1300 ${y}`} vectorEffect="non-scaling-stroke" />
                    ))}
                </g>
            </svg>
        </div>
    );
}
