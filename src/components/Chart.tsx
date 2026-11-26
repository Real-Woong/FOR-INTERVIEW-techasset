// 문제 ③: 같은 데이터를 SVG 와 Canvas 두 방식으로 그려 비교한다.
// 실서비스라면 ECharts·Chart.js 같은 Canvas 기반 라이브러리를 쓰겠지만,
// 차이를 직접 보여 주려고 두 방식을 모두 손으로 그렸다.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { metrics } from '../stream/useSensorStream';

export interface ChartPoint {
  x: number;
  v: number;
}
export interface ChartSeries {
  name: string;
  color: string;
  points: ChartPoint[];
}
interface Props {
  series: ChartSeries[];
  renderer: 'canvas' | 'svg';
  from: number;
  to: number;
  yMin: number;
  yMax: number;
  warn: number;
  danger: number;
  unit: string;
  xLabel: (t: number) => string;
}

const W = 900;
const H = 300;
const PAD = { l: 48, r: 12, t: 12, b: 26 };
const PW = W - PAD.l - PAD.r;
const PH = H - PAD.t - PAD.b;

/** 점 줄이기: 구간마다 최솟값·최댓값만 남긴다. 평균만 남기면 스파이크가 사라지기 때문. */
export function minMaxDecimate(points: ChartPoint[], buckets: number): ChartPoint[] {
  if (points.length <= buckets * 2) return points;
  const out: ChartPoint[] = [];
  const size = points.length / buckets;
  for (let b = 0; b < buckets; b++) {
    const slice = points.slice(Math.floor(b * size), Math.floor((b + 1) * size));
    if (slice.length === 0) continue;
    let lo = slice[0];
    let hi = slice[0];
    for (const p of slice) {
      if (p.v < lo.v) lo = p;
      if (p.v > hi.v) hi = p;
    }
    if (lo.x <= hi.x) out.push(lo, hi);
    else out.push(hi, lo);
  }
  return out;
}

export function Chart(props: Props) {
  return props.renderer === 'canvas' ? <CanvasChart {...props} /> : <SvgChart {...props} />;
}

function scales(p: Props) {
  const sx = (x: number) => PAD.l + ((x - p.from) / (p.to - p.from)) * PW;
  const sy = (v: number) => PAD.t + (1 - (v - p.yMin) / (p.yMax - p.yMin)) * PH;
  return { sx, sy };
}

function ticks(p: Props) {
  const ys = Array.from({ length: 5 }, (_, i) => p.yMin + ((p.yMax - p.yMin) * i) / 4);
  const xs = Array.from({ length: 5 }, (_, i) => p.from + ((p.to - p.from) * i) / 4);
  return { xs, ys };
}

// ── Canvas: 도화지 한 장에 픽셀로 칠한다. 점이 많아도 DOM 요소는 <canvas> 하나. ──
function CanvasChart(p: Props) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const t0 = performance.now();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext('2d')!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);
    const { sx, sy } = scales(p);
    const { xs, ys } = ticks(p);

    ctx.font = '11px system-ui, sans-serif';
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.fillStyle = '#8b95a7';
    ctx.lineWidth = 1;
    for (const y of ys) {
      ctx.beginPath();
      ctx.moveTo(PAD.l, sy(y));
      ctx.lineTo(W - PAD.r, sy(y));
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(y.toFixed(1), PAD.l - 6, sy(y) + 4);
    }
    ctx.textAlign = 'center';
    for (const x of xs) ctx.fillText(p.xLabel(x), sx(x), H - 8);

    for (const [val, color] of [
      [p.warn, '#f5c542'],
      [p.danger, '#ff5c5c'],
    ] as const) {
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(PAD.l, sy(val));
      ctx.lineTo(W - PAD.r, sy(val));
      ctx.stroke();
    }
    ctx.setLineDash([]);

    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.l, PAD.t, PW, PH);
    ctx.clip();
    for (const s of p.series) {
      ctx.strokeStyle = s.color;
      ctx.fillStyle = s.color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      s.points.forEach((pt, i) => (i === 0 ? ctx.moveTo(sx(pt.x), sy(pt.v)) : ctx.lineTo(sx(pt.x), sy(pt.v))));
      ctx.stroke();
      for (const pt of s.points) ctx.fillRect(sx(pt.x) - 1, sy(pt.v) - 1, 2, 2);
    }
    ctx.restore();

    metrics.drawMs = performance.now() - t0;
    metrics.svgNodes = 0;
  });

  return <canvas ref={ref} className="chart" style={{ aspectRatio: `${W} / ${H}` }} />;
}

// ── SVG: 선은 <polyline>, 점은 <circle> 하나하나가 DOM 요소가 된다. ──
function SvgChart(p: Props) {
  const t0 = performance.now(); // 렌더 시작 → DOM 반영까지 시간을 잰다
  const { sx, sy } = scales(p);
  const { xs, ys } = ticks(p);
  let nodes = 0;
  for (const s of p.series) nodes += s.points.length;

  useLayoutEffect(() => {
    metrics.drawMs = performance.now() - t0;
    metrics.svgNodes = nodes;
  });

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`}>
      {ys.map((y) => (
        <g key={y}>
          <line x1={PAD.l} x2={W - PAD.r} y1={sy(y)} y2={sy(y)} stroke="rgba(255,255,255,0.08)" />
          <text x={PAD.l - 6} y={sy(y) + 4} textAnchor="end" fontSize="11" fill="#8b95a7">
            {y.toFixed(1)}
          </text>
        </g>
      ))}
      {xs.map((x) => (
        <text key={x} x={sx(x)} y={H - 8} textAnchor="middle" fontSize="11" fill="#8b95a7">
          {p.xLabel(x)}
        </text>
      ))}
      <line x1={PAD.l} x2={W - PAD.r} y1={sy(p.warn)} y2={sy(p.warn)} stroke="#f5c542" strokeDasharray="5 4" />
      <line x1={PAD.l} x2={W - PAD.r} y1={sy(p.danger)} y2={sy(p.danger)} stroke="#ff5c5c" strokeDasharray="5 4" />
      <clipPath id="plot">
        <rect x={PAD.l} y={PAD.t} width={PW} height={PH} />
      </clipPath>
      <g clipPath="url(#plot)">
        {p.series.map((s) => (
          <g key={s.name}>
            <polyline
              fill="none"
              stroke={s.color}
              strokeWidth={1.4}
              points={s.points.map((pt) => `${sx(pt.x)},${sy(pt.v)}`).join(' ')}
            />
            {s.points.map((pt, i) => (
              <circle key={i} cx={sx(pt.x)} cy={sy(pt.v)} r={1.2} fill={s.color} />
            ))}
          </g>
        ))}
      </g>
    </svg>
  );
}
