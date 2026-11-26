// ─────────────────────────────────────────────────────────────
// MOCK 서버. 실제 설비·게이트웨이·서버는 없다.
// 브라우저 안에서 WebSocket 처럼 동작하는 가짜 소켓을 만들어
// 6개 설비 × 3개 센서 = 18채널을 채널마다 초당 10번(총 180건/초) 보낸다.
// ─────────────────────────────────────────────────────────────
import { EQUIPMENT, SENSOR_KINDS, channelId, type Equipment, type SensorKind } from './equipment';

export interface Reading {
  ch: string;
  equipId: string;
  kind: SensorKind;
  value: number;
  /** 설비가 값을 측정한 시각 */
  deviceTs: number;
}

const HZ = 10;

const server = {
  startedAt: Date.now(),
  downUntil: 0,
  frozen: new Set<string>(),
};
const sockets = new Set<MockSocket>();

/** 시연용 조작 버튼이 부르는 함수들 */
export const mockControl = {
  /** 서버를 ms 동안 다운시킨다. 열린 연결은 바로 끊긴다. */
  outage(ms: number) {
    server.downUntil = Date.now() + ms;
    for (const s of [...sockets]) s.serverClose('서버 응답 없음');
  },
  isDown: () => Date.now() < server.downUntil,
  /** 연결은 살아 있는데 특정 설비 데이터만 멈추게 한다 (조용히 비는 상황). */
  toggleFreeze(equipId: string) {
    if (server.frozen.has(equipId)) server.frozen.delete(equipId);
    else server.frozen.add(equipId);
  },
  isFrozen: (equipId: string) => server.frozen.has(equipId),
  /** 펌프-05 의 열화(진동 증가) 시나리오를 처음부터 다시 시작 */
  resetDegradation() {
    server.startedAt = Date.now();
  },
};

// ── 값 생성: 기준값 + 느린 사인파 + 잡음 (+ 열화 설비는 시간에 따라 증가) ──
function noise(scale: number) {
  return (Math.random() - 0.5) * scale;
}

function generate(eq: Equipment, kind: SensorKind, t: number): number {
  const base = eq.base[kind];
  const phase = eq.id.charCodeAt(1) * 1.7;
  const slow = Math.sin(t / 9000 + phase);
  let v: number;
  switch (kind) {
    case 'temp':
      v = base + 3 * slow + noise(0.6);
      break;
    case 'vib':
      v = base + 0.4 * slow + noise(0.35);
      break;
    default:
      v = base + 1.5 * slow + noise(0.8);
  }
  if (eq.degrading) {
    // 시작 후 약 1분이면 '주의', 약 2분 30초면 '경고' 구간에 들어가도록 만든 가짜 열화 곡선
    const minutes = Math.max(0, (t - server.startedAt) / 60000);
    const wear = Math.min(minutes * 2.0, 6.5);
    if (kind === 'vib') {
      v += wear;
      if (Math.random() < 0.02) v += 1.5 + Math.random() * 2; // 가끔 튀는 스파이크
    }
    if (kind === 'temp') v += wear * 2.2;
  }
  return Math.max(0, v);
}

type Handler<T> = ((e: T) => void) | null;

/** WebSocket 과 비슷한 모양의 가짜 소켓 (onopen / onmessage / onclose) */
export class MockSocket {
  onopen: Handler<void> = null;
  onmessage: Handler<Reading> = null;
  onclose: Handler<{ reason: string }> = null;
  readyState: 'connecting' | 'open' | 'closed' = 'connecting';
  private timers: number[] = [];

  constructor() {
    sockets.add(this);
    // 연결 수립에 200ms 걸린다고 가정. 서버가 다운이면 실패한다.
    const t = window.setTimeout(() => {
      if (this.readyState !== 'connecting') return;
      if (mockControl.isDown()) this.serverClose('연결 실패 (서버 다운)');
      else this.open();
    }, 200);
    this.timers.push(t);
  }

  private open() {
    this.readyState = 'open';
    this.onopen?.();
    for (const eq of EQUIPMENT) {
      for (const kind of SENSOR_KINDS) {
        // 채널마다 시작 시점을 흩어서 실제처럼 메시지가 제각각 도착하게 한다
        const start = window.setTimeout(() => {
          const iv = window.setInterval(() => this.emit(eq, kind), 1000 / HZ);
          this.timers.push(iv);
        }, Math.random() * (1000 / HZ));
        this.timers.push(start);
      }
    }
  }

  private emit(eq: Equipment, kind: SensorKind) {
    if (this.readyState !== 'open' || server.frozen.has(eq.id)) return;
    const deviceTs = Date.now();
    const value = generate(eq, kind, deviceTs);
    // 네트워크 지연 30~280ms, 가끔 600ms+ → 도착 순서가 측정 순서와 달라질 수 있다
    const delay = 30 + Math.random() * 250 + (Math.random() < 0.03 ? 600 : 0);
    const t = window.setTimeout(() => {
      if (this.readyState !== 'open') return;
      this.onmessage?.({ ch: channelId(eq.id, kind), equipId: eq.id, kind, value, deviceTs });
    }, delay);
    this.timers.push(t);
    if (this.timers.length > 4000) this.timers = this.timers.slice(-2000);
  }

  /** 서버 쪽에서 연결이 끊긴 경우 */
  serverClose(reason: string) {
    if (this.readyState === 'closed') return;
    this.cleanup();
    this.onclose?.({ reason });
  }

  /** 클라이언트가 스스로 닫는 경우 (화면을 떠날 때) */
  close() {
    this.cleanup();
  }

  private cleanup() {
    this.readyState = 'closed';
    for (const t of this.timers) {
      clearTimeout(t);
      clearInterval(t);
    }
    this.timers = [];
    sockets.delete(this);
  }
}

/**
 * 긴 기간 조회용 mock API: 서버가 최근 60분을 "1분 평균" 60개 점으로 줄여서 준다고 가정.
 * 브라우저가 원본(채널당 36,000점)을 받지 않는다는 점을 보여 주기 위한 것.
 */
export async function fetchHistory(kind: SensorKind): Promise<Map<string, { t: number; v: number }[]>> {
  await new Promise((r) => setTimeout(r, 250));
  const now = Date.now();
  const end = now - (now % 60000);
  const out = new Map<string, { t: number; v: number }[]>();
  for (const eq of EQUIPMENT) {
    const pts: { t: number; v: number }[] = [];
    for (let m = 59; m >= 0; m--) {
      const from = end - m * 60000;
      let sum = 0;
      const samples = 20;
      for (let i = 0; i < samples; i++) sum += generate(eq, kind, from + (i * 60000) / samples);
      pts.push({ t: from + 30000, v: sum / samples });
    }
    out.set(eq.id, pts);
  }
  return out;
}
