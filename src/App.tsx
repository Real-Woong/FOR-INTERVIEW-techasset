import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Chart, minMaxDecimate, type ChartSeries } from './components/Chart';
import {
  EQUIPMENT,
  LEVEL_LABEL,
  SENSORS,
  SENSOR_KINDS,
  channelId,
  worse,
  type Equipment,
  type Level,
  type SensorKind,
} from './mock/equipment';
import { fetchHistory, mockControl } from './mock/mockServer';
import { STALE_MS, metrics, useSensorStream, type SensorStream } from './stream/useSensorStream';

const WINDOW_SIZE = 600; // 채널당 최근 600개 = 10Hz × 60초
const LIVE_SPAN = 60_000;
/** 시연용 가상 메모리 한도. 실제 브라우저는 점 3만 개로는 멈추지 않는다. */
const MOCK_MEMORY_LIMIT = 30_000;

const hms = (t: number) => new Date(t).toLocaleTimeString('ko-KR', { hour12: false });
const hmsMs = (t: number) => `${hms(t)}.${String(new Date(t).getMilliseconds()).padStart(3, '0')}`;
const hm = (t: number) => new Date(t).toLocaleTimeString('ko-KR', { hour12: false, hour: '2-digit', minute: '2-digit' });

/**
 * MOCK 예측. 실제 AI 모델이 아니다.
 * 최근 30초 진동 평균을 로지스틱 함수에 넣어 '고장 확률'처럼 보이는 숫자를 만든다.
 */
function mockPredict(stream: SensorStream, equipId: string) {
  const pts = stream.series(channelId(equipId, 'vib')).slice(-300);
  if (pts.length < 20) return null;
  const mean = pts.reduce((a, p) => a + p.v, 0) / pts.length;
  const prob = 1 / (1 + Math.exp(-(mean - 5) * 1.6));
  const rulDays = Math.max(1, Math.round(80 * (1 - prob)));
  return { prob, rulDays };
}

export default function App() {
  metrics.renders++; // 문제 ① 측정용: App 이 몇 번 렌더링되는지 센다

  const [batching, setBatching] = useState(true);
  const [batchMs, setBatchMs] = useState(1000);
  const [slidingWindow, setSlidingWindow] = useState(true);
  const [accelerate, setAccelerate] = useState(true);
  const [crashed, setCrashed] = useState(false);
  const [renderer, setRenderer] = useState<'canvas' | 'svg'>('canvas');
  const [decimate, setDecimate] = useState(false);
  const [overlay, setOverlay] = useState<'all' | 'one'>('all');
  const [range, setRange] = useState<'live' | 'hour'>('live');
  const [xMode, setXMode] = useState<'device' | 'received'>('device');
  const [kind, setKind] = useState<SensorKind>('temp');
  const [selected, setSelected] = useState('E1');
  const [history, setHistory] = useState<Map<string, { t: number; v: number }[]> | null>(null);
  const [, setUiTick] = useState(0);

  const stream = useSensorStream({ batching, batchMs, slidingWindow, windowSize: WINDOW_SIZE, accelerate });

  // ② 윈도우를 끈 채 점이 가상 한도를 넘으면 '메모리 부족' 시뮬레이션, 윈도우를 켜면 복구
  const overLimit = !slidingWindow && stream.rates.points >= MOCK_MEMORY_LIMIT;
  useEffect(() => {
    if (slidingWindow) setCrashed(false);
    else if (overLimit) setCrashed(true);
  }, [overLimit, slidingWindow]);

  // 긴 기간은 원본 대신 서버가 줄여 준 값(1분 평균)을 받는다
  useEffect(() => {
    if (range !== 'hour') return;
    let alive = true;
    const load = () => fetchHistory(kind).then((h) => alive && setHistory(h));
    load();
    const id = setInterval(load, 15000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [range, kind]);

  const now = Date.now();
  const sensor = SENSORS[kind];
  const shown = overlay === 'all' ? EQUIPMENT : EQUIPMENT.filter((e) => e.id === selected);

  let chartSeries: ChartSeries[];
  let from: number;
  if (range === 'hour') {
    from = now - 3600_000;
    chartSeries = shown.map((eq) => ({
      name: eq.name,
      color: eq.color,
      points: (history?.get(eq.id) ?? []).map((p) => ({ x: p.t, v: p.v })),
    }));
  } else {
    from = now - LIVE_SPAN;
    chartSeries = shown.map((eq) => {
      const raw = stream
        .series(channelId(eq.id, kind))
        .filter((p) => p.t >= from - 1000)
        .map((p) => ({ x: xMode === 'device' ? p.t : p.r, v: p.v }));
      return { name: eq.name, color: eq.color, points: decimate ? minMaxDecimate(raw, 75) : raw };
    });
  }
  const drawnPoints = chartSeries.reduce((a, s) => a + s.points.length, 0);

  const toggle = (fn: () => void) => () => {
    fn();
    setUiTick((x) => x + 1);
  };

  return (
    <div className={`page ${crashed ? 'oom' : ''}`}>
      {crashed && (
        <div className="oom-toast">
          💥 메모리 부족 <small>(시뮬레이션)</small> — ② 슬라이딩 윈도우를 켜면 복구됩니다
        </div>
      )}
      <div className="mock-banner">
        ⚠️ <b>MOCK 데이터</b> — 이 페이지의 설비·센서 값, 알람, AI 예측은 모두 브라우저 안에서 만든 가짜 데이터입니다. 실제
        설비·서버·AI 모델과 연결되어 있지 않습니다.
      </div>

      <header className="header">
        <div>
          <h1>제조 설비 실시간 모니터링 데모</h1>
          <p className="sub">6개 설비 × 3개 센서 = 18채널 · 채널당 10Hz (총 180건/초) · 면접 시연용</p>
        </div>
        <ConnBadge stream={stream} now={now} />
      </header>

      {/* ───────────── 1. 화면 구성요소 ───────────── */}
      <h2 className="section-title">1. 화면 구성요소</h2>
      <div className={`cards ${crashed ? 'frozen' : ''}`}>
        {EQUIPMENT.map((eq) => (
          <EquipmentCard
            key={eq.id}
            eq={eq}
            stream={stream}
            now={now}
            selected={eq.id === selected}
            onSelect={() => setSelected(eq.id)}
          />
        ))}
      </div>

      <div className="grid-2">
        <section className="panel">
          <div className="panel-head">
            <h3>추이 차트 (시계열)</h3>
            <div className="seg">
              {SENSOR_KINDS.map((k) => (
                <button key={k} className={k === kind ? 'on' : ''} onClick={() => setKind(k)}>
                  {SENSORS[k].label}
                </button>
              ))}
            </div>
          </div>
          <div className="legend">
            {chartSeries.map((s) => (
              <span key={s.name}>
                <i style={{ background: s.color }} />
                {s.name}
              </span>
            ))}
            <span className="muted">
              ┄ 노랑 주의 {sensor.warn}
              {sensor.unit} · 빨강 경고 {sensor.danger}
              {sensor.unit}
            </span>
          </div>
          <Chart
            series={chartSeries}
            renderer={renderer}
            from={from}
            to={now}
            yMin={sensor.min}
            yMax={sensor.max}
            warn={sensor.warn}
            danger={sensor.danger}
            unit={sensor.unit}
            xLabel={range === 'hour' ? hm : hms}
          />
          <p className="caption">
            {range === 'hour' ? '최근 1시간 · 서버가 1분 평균으로 줄여 준 값 (mock)' : '최근 60초 · 원본'} · x축{' '}
            {xMode === 'device' ? '설비 측정 시각' : '수신 시각'} · {renderer.toUpperCase()} · 그린 점 {drawnPoints.toLocaleString()}개
          </p>
        </section>

        <AlarmList stream={stream} />
      </div>

      {/* ───────────── 2. 문제 4가지 ───────────── */}
      <h2 className="section-title">2. 실시간이라서 생기는 문제 4가지와 해결법</h2>
      <div className="problems">
        <Problem
          no="①"
          title="데이터가 너무 자주 와서 화면이 버벅임"
          problem="메시지마다 React 리렌더링이 일어나면 초당 수십~수백 번 그린다."
          fix="버퍼에 모아 두고 0.5~1초마다 한 번만 화면을 갱신 (배치 처리)"
        >
          <div className="controls">
            <Switch on={batching} onChange={setBatching} label="배치 갱신" />
            <div className="seg small">
              {[500, 1000].map((ms) => (
                <button key={ms} className={batchMs === ms ? 'on' : ''} onClick={() => setBatchMs(ms)} disabled={!batching}>
                  {ms / 1000}초
                </button>
              ))}
            </div>
          </div>
          <Metric
            items={[
              ['수신', `${stream.rates.msgPerSec}건/초`],
              ['화면 갱신', `${stream.rates.rendersPerSec}회/초`, !batching],
            ]}
          />
          <p className="hint">배치 갱신을 끄면 화면 갱신 횟수가 수신 건수에 가깝게 치솟습니다.</p>
        </Problem>

        <Problem
          no="②"
          title="데이터가 계속 쌓여서 메모리가 터짐"
          problem="받은 값을 전부 들고 있으면 180건/초 × 시간만큼 계속 늘어난다."
          fix="최근 N개만 유지(슬라이딩 윈도우). 긴 기간은 서버가 다운샘플링한 값(1분 평균)을 받는다."
        >
          <div className="controls">
            <Switch on={slidingWindow} onChange={setSlidingWindow} label={`슬라이딩 윈도우 (채널당 ${WINDOW_SIZE}개)`} />
          </div>
          <div className="controls">
            <Switch on={accelerate} onChange={setAccelerate} label="시연 가속 ×10 (윈도우 OFF일 때 받은 값을 10배로 복제해 쌓기)" />
          </div>
          <MemoryGauge points={stream.rates.points} slidingWindow={slidingWindow} />
          <ErrorFlood active={crashed} points={stream.rates.points} />
          <div className="controls">
            <div className="seg small">
              <button className={range === 'live' ? 'on' : ''} onClick={() => setRange('live')}>
                최근 60초 (원본)
              </button>
              <button className={range === 'hour' ? 'on' : ''} onClick={() => setRange('hour')}>
                최근 1시간 (1분 평균)
              </button>
            </div>
          </div>
          <p className="hint">
            윈도우를 끄면 점이 멈추지 않고 늘어나다가 3만 개(시연용 가상 한도)를 넘으면 오류가 쏟아집니다. 다시 켜면 채널당 최근 600개만
            남기고 정리됩니다. 1시간 보기는 채널당 원본 36,000개 대신 60개만 받습니다.
          </p>
        </Problem>

        <Problem
          no="③"
          title="점이 많아서 차트가 느림"
          problem="SVG는 점 하나하나가 DOM 요소라서 수천 개가 넘으면 느려진다."
          fix="Canvas 기반으로 그리거나(ECharts·Chart.js), 점 개수를 줄인다."
        >
          <div className="controls">
            <div className="seg small">
              <button className={renderer === 'canvas' ? 'on' : ''} onClick={() => setRenderer('canvas')}>
                Canvas
              </button>
              <button className={renderer === 'svg' ? 'on' : ''} onClick={() => setRenderer('svg')}>
                SVG
              </button>
            </div>
            <div className="seg small">
              <button className={overlay === 'all' ? 'on' : ''} onClick={() => setOverlay('all')}>
                설비 6개 겹치기
              </button>
              <button className={overlay === 'one' ? 'on' : ''} onClick={() => setOverlay('one')}>
                선택 설비만
              </button>
            </div>
          </div>
          <div className="controls">
            <Switch on={decimate} onChange={setDecimate} label="점 줄이기 (구간별 최솟값·최댓값만)" />
          </div>
          <Metric
            items={[
              ['그린 점', `${drawnPoints.toLocaleString()}개`],
              ['그리기 시간', `${metrics.drawMs.toFixed(1)}ms`, metrics.drawMs > 16],
              ['SVG 요소', renderer === 'svg' ? `${metrics.svgNodes.toLocaleString()}개` : '0개 (<canvas> 1개)'],
            ]}
          />
          <p className="hint">평균으로 줄이면 스파이크가 사라지므로 구간별 최솟값·최댓값을 남깁니다. 시간은 이 브라우저에서 잰 값입니다.</p>
        </Problem>

        <Problem
          no="④"
          title="연결이 끊기거나 데이터가 멈춤"
          problem="마지막 값이 그대로 떠 있으면 사람은 '정상'이라고 착각한다."
          fix="마지막 수신 시각 표시 + 일정 시간 지나면 회색 · 지수 백오프 재연결 · 측정 시각 기준으로 그리기"
        >
          <div className="controls">
            <button className="btn danger" onClick={() => mockControl.outage(12000)}>
              서버 12초 다운
            </button>
            <button className="btn" onClick={toggle(() => mockControl.toggleFreeze(selected))}>
              {mockControl.isFrozen(selected) ? '▶ ' : '⏸ '}
              {EQUIPMENT.find((e) => e.id === selected)?.name} 데이터만 {mockControl.isFrozen(selected) ? '재개' : '멈추기'}
            </button>
          </div>
          <div className="controls">
            <span className="label">x축 기준</span>
            <div className="seg small">
              <button className={xMode === 'device' ? 'on' : ''} onClick={() => setXMode('device')}>
                설비 측정 시각
              </button>
              <button className={xMode === 'received' ? 'on' : ''} onClick={() => setXMode('received')}>
                수신 시각
              </button>
            </div>
          </div>
          <ul className="log">
            {stream.logs.length === 0 && <li className="muted">연결 기록 없음</li>}
            {stream.logs.map((l, i) => (
              <li key={i}>
                <span className="muted">{hms(l.ts)}</span> {l.text}
              </li>
            ))}
          </ul>
          <p className="hint">
            {STALE_MS / 1000}초 동안 값이 없으면 카드가 회색 '끊김'으로 바뀝니다. 재연결 간격 1→2→4→8초(최대 16초). 수신 시각으로
            그리면 네트워크 지연 때문에 선이 앞뒤로 엉킵니다. 이 데모는 재연결 후 빈 구간을 다시 받아오지 않습니다(실서비스는 백필 필요).
          </p>
        </Problem>
      </div>

      <footer className="footer">
        <span>
          MOCK 데이터 · React + TypeScript + Vite · 실시간 처리 코드는 <code>src/stream/useSensorStream.ts</code>, 가짜 서버는{' '}
          <code>src/mock/mockServer.ts</code>
        </span>
        <button className="btn" onClick={() => mockControl.resetDegradation()}>
          펌프-05 열화 시나리오 처음부터
        </button>
      </footer>
    </div>
  );
}

function ConnBadge({ stream, now }: { stream: SensorStream; now: number }) {
  const c = stream.conn;
  let text: string;
  let cls: string;
  if (c.status === 'open') {
    text = '연결됨';
    cls = 'ok';
  } else if (c.status === 'connecting') {
    text = c.attempt > 0 ? `재연결 시도 중 (${c.attempt}회차)` : '연결 중';
    cls = 'warn';
  } else {
    text = `끊김 · ${Math.max(0, Math.ceil((c.nextAt - now) / 1000))}초 뒤 재연결 (${c.attempt}회차)`;
    cls = 'bad';
  }
  return (
    <div className={`conn ${cls}`}>
      <i />
      {text}
    </div>
  );
}

function EquipmentCard({
  eq,
  stream,
  now,
  selected,
  onSelect,
}: {
  eq: Equipment;
  stream: SensorStream;
  now: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const stale = stream.isStale(eq.id);
  let level: Level = 'normal';
  for (const k of SENSOR_KINDS) level = worse(level, stream.levelOfChannel(channelId(eq.id, k)));
  if (stale) level = 'stale';

  const seen = stream.lastSeen(eq.id);
  const age = seen ? (now - seen) / 1000 : null;
  const tempPt = stream.latest(channelId(eq.id, 'temp'));
  const pred = mockPredict(stream, eq.id);

  return (
    <button className={`card lvl-${level} ${selected ? 'selected' : ''}`} onClick={onSelect}>
      <div className="card-head">
        <span className="dot" style={{ background: eq.color }} />
        <b>{eq.name}</b>
        <span className={`lamp lamp-${level}`}>{LEVEL_LABEL[level]}</span>
      </div>
      <div className="values">
        {SENSOR_KINDS.map((k) => {
          const pt = stream.latest(channelId(eq.id, k));
          const s = SENSORS[k];
          return (
            <div key={k} className={`val lvl-${stale ? 'stale' : stream.levelOfChannel(channelId(eq.id, k))}`}>
              <small>{s.label}</small>
              <span>
                {pt ? pt.v.toFixed(s.digits) : '—'}
                <em>{s.unit}</em>
              </span>
            </div>
          );
        })}
      </div>
      <div className="times">
        {stale && <b className="stale-msg">데이터 지연 · 마지막 값입니다</b>}
        <span>
          마지막 수신 {age === null ? '—' : `${age.toFixed(1)}초 전`}
          {tempPt && (
            <>
              {' '}
              · 측정 {hmsMs(tempPt.t)} · 지연 +{tempPt.r - tempPt.t}ms
            </>
          )}
        </span>
      </div>
      <div className="pred">
        <span className="tag">mock 예측</span>
        {pred ? (
          <>
            베어링 고장 확률 <b className={pred.prob > 0.5 ? 'hot' : ''}>{Math.round(pred.prob * 100)}%</b> · 예상 잔존수명{' '}
            <b>{pred.rulDays}일</b>
          </>
        ) : (
          <span className="muted">데이터 수집 중</span>
        )}
      </div>
    </button>
  );
}

function AlarmList({ stream }: { stream: SensorStream }) {
  return (
    <section className="panel">
      <div className="panel-head">
        <h3>알람 목록</h3>
        <span className="muted small">시각은 설비 측정 기준 · 최근 40건</span>
      </div>
      <div className="alarms">
        {stream.alarms.length === 0 && <p className="muted">아직 알람이 없습니다. 펌프-05 진동이 약 1분 뒤 주의 구간에 들어갑니다.</p>}
        {stream.alarms.map((a) => (
          <div key={a.id} className="alarm">
            <span className="muted mono">{hms(a.ts)}</span>
            <span className={`sev sev-${a.level}`}>{a.level === 'info' ? '복구' : LEVEL_LABEL[a.level]}</span>
            <b>{EQUIPMENT.find((e) => e.id === a.equipId)?.name}</b>
            <span>{a.text}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function Problem(props: { no: string; title: string; problem: string; fix: string; children: ReactNode }) {
  return (
    <section className="panel problem">
      <h3>
        <span className="no">{props.no}</span> {props.title}
      </h3>
      <p className="p-problem">
        <b>문제</b> {props.problem}
      </p>
      <p className="p-fix">
        <b>해결</b> {props.fix}
      </p>
      <div className="demo">{props.children}</div>
    </section>
  );
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="switch">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span className="track" />
      {label} <b className={on ? 'on-text' : 'off-text'}>{on ? 'ON' : 'OFF'}</b>
    </label>
  );
}

function Metric({ items }: { items: [string, string, boolean?][] }) {
  return (
    <div className="metrics">
      {items.map(([k, v, bad]) => (
        <div key={k} className={bad ? 'bad' : ''}>
          <small>{k}</small>
          <b>{v}</b>
        </div>
      ))}
    </div>
  );
}

function MemoryGauge({ points, slidingWindow }: { points: number; slidingWindow: boolean }) {
  const pct = Math.min(100, (points / MOCK_MEMORY_LIMIT) * 100);
  const color = pct >= 100 ? 'var(--bad)' : pct >= 70 ? 'var(--warn)' : 'var(--ok)';
  const cap = ((WINDOW_SIZE * 18) / MOCK_MEMORY_LIMIT) * 100;
  return (
    <div className="gauge-wrap">
      <div className="gauge-label">
        <span>메모리에 든 점</span>
        <b style={{ color }}>
          {points.toLocaleString()} / {MOCK_MEMORY_LIMIT.toLocaleString()}
        </b>
      </div>
      <div className={`gauge ${pct >= 100 ? 'full' : ''}`}>
        <div className="fill" style={{ width: `${pct}%`, background: color }} />
        <div className="cap" style={{ left: `${cap}%` }} title="윈도우 ON 상한" />
      </div>
      <div className="gauge-foot">
        <span>
          ┃ 윈도우 ON 상한 {(WINDOW_SIZE * 18).toLocaleString()}개 {slidingWindow ? '— 여기서 멈춤' : ''}
        </span>
        <span>시연용 가상 한도 (실제 브라우저 한도 아님)</span>
      </div>
    </div>
  );
}

const ERROR_TEMPLATES: ((n: number) => string)[] = [
  (n) => `Uncaught RangeError: 메모리 한도 초과 — 점 ${n.toLocaleString()}개`,
  () => 'FATAL ERROR: Reached heap limit — Allocation failed: JavaScript heap out of memory',
  () => `[ws] 수신 버퍼 넘침 — 메시지 ${Math.floor(200 + Math.random() * 1800)}건 버림`,
  () => `[render] 프레임 ${Math.floor(300 + Math.random() * 900)}ms 지연 — 화면 응답 없음`,
  () => `[gc] 가비지 컬렉션 ${Math.floor(80 + Math.random() * 400)}ms — 메인 스레드 정지`,
  () => '[chart] 펌프-05 진동 차트 갱신 실패 — 마지막 값으로 고정됨',
  () => '[alarm] 알람 판정 지연 — 임계값 초과 감지 늦어짐',
];

/** 시뮬레이션 오류 로그. 한도를 넘으면 빠르게 쏟아지고, 윈도우를 켜면 복구 메시지를 남긴다. */
function ErrorFlood({ active, points }: { active: boolean; points: number }) {
  const [lines, setLines] = useState<{ id: number; ts: number; text: string; ok?: boolean }[]>([]);
  const seq = useRef(0);
  const wasActive = useRef(false);
  const pointsRef = useRef(points);
  pointsRef.current = points;
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) {
      if (wasActive.current) {
        setLines((l) =>
          [...l, { id: ++seq.current, ts: Date.now(), ok: true, text: '✔ 슬라이딩 윈도우 ON → 채널당 최근 600개만 남기고 정리. 복구됨.' }].slice(-200),
        );
      }
      wasActive.current = false;
      return;
    }
    wasActive.current = true;
    const id = setInterval(() => {
      const add = Array.from({ length: 2 + Math.floor(Math.random() * 3) }, () => ({
        id: ++seq.current,
        ts: Date.now(),
        text: ERROR_TEMPLATES[Math.floor(Math.random() * ERROR_TEMPLATES.length)](pointsRef.current),
      }));
      setLines((l) => [...l, ...add].slice(-200));
    }, 90);
    return () => clearInterval(id);
  }, [active]);

  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines]);

  if (lines.length === 0) return null;
  return (
    <div className={`terminal ${active ? 'hot' : ''}`}>
      <div className="terminal-head">
        <span>console</span>
        <span>⚠ 시연용 가짜 오류 로그 · 3만 개는 시연을 위해 정한 한도입니다</span>
      </div>
      <div className="terminal-body" ref={box}>
        {lines.map((l) => (
          <div key={l.id} className={l.ok ? 'ok' : 'err'}>
            <span className="muted">{hms(l.ts)}</span> {l.ok ? '' : '✖ '}
            {l.text}
          </div>
        ))}
      </div>
    </div>
  );
}
