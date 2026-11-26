// 실시간 데이터를 받아 화면용으로 정리하는 훅.
// 문제 ①(배치 갱신) ②(슬라이딩 윈도우) ④(재연결·끊김 표시·측정 시각 기준 정렬)이 여기 있다.
import { useEffect, useReducer, useRef, useState } from 'react';
import { MockSocket, type Reading } from '../mock/mockServer';
import { EQUIPMENT, SENSORS, isHigher, levelWithHysteresis, type Level, type SensorKind } from '../mock/equipment';

export interface Point {
  /** 설비 측정 시각 */
  t: number;
  /** 화면(브라우저)이 받은 시각 */
  r: number;
  v: number;
}

export interface Alarm {
  id: number;
  ts: number;
  equipId: string;
  text: string;
  level: Level | 'info';
}

export interface StreamOptions {
  batching: boolean;
  batchMs: number;
  slidingWindow: boolean;
  windowSize: number;
  /** 시연 가속: 윈도우가 꺼져 있을 때 받은 값을 10배로 복제해 실제로 메모리에 쌓는다 */
  accelerate: boolean;
}

export type ConnState =
  | { status: 'connecting'; attempt: number }
  | { status: 'open' }
  | { status: 'reconnecting'; attempt: number; nextAt: number };

/** 이 시간 동안 새 값이 없으면 '끊김(회색)'으로 본다 */
export const STALE_MS = 3000;
const MAX_BACKOFF_MS = 16000;

type Incoming = Reading & { receivedTs: number };

export const metrics = { messages: 0, renders: 0, drawMs: 0, svgNodes: 0 };

export function useSensorStream(opts: StreamOptions) {
  // 옵션을 바꿔도 연결을 다시 맺지 않도록 ref 로 들고 있는다
  const optsRef = useRef(opts);
  optsRef.current = opts;

  // 데이터는 React state 가 아니라 ref 에 쌓는다. 화면 갱신 시점은 force() 로 직접 정한다.
  const store = useRef(new Map<string, Point[]>());
  const lastSeen = useRef(new Map<string, number>()); // 설비별 마지막 수신 시각
  const levels = useRef(new Map<string, Level>()); // 채널별 현재 상태 (히스테리시스 반영)
  const stale = useRef(new Set<string>());
  const buffer = useRef<Incoming[]>([]);
  const ballast = useRef<Point[]>([]); // 시연 가속용 복제본 (윈도우를 켜면 비운다)
  const alarms = useRef<Alarm[]>([]);
  const logs = useRef<{ ts: number; text: string }[]>([]);
  const alarmSeq = useRef(0);
  const startedAt = useRef(Date.now());

  const [, force] = useReducer((x: number) => x + 1, 0);
  const [conn, setConn] = useState<ConnState>({ status: 'connecting', attempt: 0 });
  const [rates, setRates] = useState({ msgPerSec: 0, rendersPerSec: 0, points: 0 });

  const pushAlarm = (a: Omit<Alarm, 'id'>) => {
    alarms.current = [{ ...a, id: ++alarmSeq.current }, ...alarms.current].slice(0, 40);
  };
  const log = (text: string) => {
    logs.current = [{ ts: Date.now(), text }, ...logs.current].slice(0, 8);
  };

  const apply = (batch: Incoming[]) => {
    const o = optsRef.current;
    if (o.slidingWindow && ballast.current.length > 0) ballast.current = [];
    for (const m of batch) {
      let arr = store.current.get(m.ch);
      if (!arr) store.current.set(m.ch, (arr = []));
      const p: Point = { t: m.deviceTs, r: m.receivedTs, v: m.value };

      // ④-3 도착 순서가 뒤바뀌어도 '측정 시각' 순서로 끼워 넣는다
      let i = arr.length;
      while (i > 0 && arr[i - 1].t > p.t) i--;
      arr.splice(i, 0, p);

      // ② 슬라이딩 윈도우: 채널마다 최근 N개만 남긴다
      if (o.slidingWindow && arr.length > o.windowSize) arr.splice(0, arr.length - o.windowSize);
      if (!o.slidingWindow && o.accelerate) for (let k = 0; k < 9; k++) ballast.current.push({ ...p });

      lastSeen.current.set(m.equipId, m.receivedTs);

      // 최신 값일 때만 상태 판정 → 상태가 올라가면 알람
      if (i === arr.length - 1) {
        const prev = levels.current.get(m.ch) ?? 'normal';
        const next = levelWithHysteresis(prev, m.kind, m.value);
        levels.current.set(m.ch, next);
        if (isHigher(next, prev) && next !== 'stale') {
          const s = SENSORS[m.kind];
          pushAlarm({
            ts: m.deviceTs,
            equipId: m.equipId,
            level: next,
            text: `${s.label} ${m.value.toFixed(s.digits)}${s.unit} (${next === 'danger' ? '경고' : '주의'} 임계값 ${
              next === 'danger' ? s.danger : s.warn
            }${s.unit} 초과)`,
          });
        }
      }
    }
  };

  // ── 연결 + ④-2 지수 백오프 재연결 ──
  useEffect(() => {
    let disposed = false;
    let sock: MockSocket | null = null;
    let retryTimer = 0;
    let attempt = 0;

    const connect = () => {
      sock = new MockSocket();
      setConn({ status: 'connecting', attempt });
      sock.onopen = () => {
        attempt = 0;
        setConn({ status: 'open' });
        log('연결 성공');
      };
      sock.onmessage = (m) => {
        metrics.messages++;
        const msg: Incoming = { ...m, receivedTs: Date.now() };
        if (optsRef.current.batching) {
          // ① 바로 그리지 않고 버퍼에만 담는다
          buffer.current.push(msg);
        } else {
          // ① (비교용) 메시지마다 바로 화면 갱신 → 초당 수십~수백 번 렌더링
          const pending = buffer.current;
          buffer.current = [];
          apply([...pending, msg]);
          force();
        }
      };
      sock.onclose = ({ reason }) => {
        if (disposed) return;
        attempt++;
        const delay = Math.min(1000 * 2 ** (attempt - 1), MAX_BACKOFF_MS); // 1s → 2s → 4s → 8s → 16s
        setConn({ status: 'reconnecting', attempt, nextAt: Date.now() + delay });
        log(`${reason} → ${delay / 1000}초 뒤 재연결 시도 (${attempt}회차)`);
        retryTimer = window.setTimeout(connect, delay);
      };
    };

    connect();
    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      sock?.close();
    };
  }, []);

  // ── ① 배치 갱신: batchMs 마다 한 번만 버퍼를 반영하고 렌더링 ──
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!optsRef.current.batching || buffer.current.length === 0) return;
      const b = buffer.current;
      buffer.current = [];
      apply(b);
      force();
    }, opts.batchMs);
    return () => clearInterval(id);
  }, [opts.batchMs]);

  // ── 1초 점검: 처리량 측정 + ④-1 끊김(회색) 판정 ──
  useEffect(() => {
    let prev = { messages: metrics.messages, renders: metrics.renders };
    const id = window.setInterval(() => {
      const now = Date.now();
      for (const eq of EQUIPMENT) {
        const seen = lastSeen.current.get(eq.id) ?? startedAt.current;
        const isStale = now - seen > STALE_MS;
        if (isStale && !stale.current.has(eq.id)) {
          stale.current.add(eq.id);
          pushAlarm({ ts: now, equipId: eq.id, level: 'stale', text: `데이터 수신 없음 (${STALE_MS / 1000}초 이상)` });
        } else if (!isStale && stale.current.has(eq.id)) {
          stale.current.delete(eq.id);
          pushAlarm({ ts: now, equipId: eq.id, level: 'info', text: '데이터 수신 재개' });
        }
      }
      let points = ballast.current.length;
      for (const arr of store.current.values()) points += arr.length;
      setRates({
        msgPerSec: metrics.messages - prev.messages,
        rendersPerSec: metrics.renders - prev.renders,
        points,
      });
      prev = { messages: metrics.messages, renders: metrics.renders };
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const series = (ch: string) => store.current.get(ch) ?? [];
  const latest = (ch: string): Point | undefined => {
    const arr = store.current.get(ch);
    return arr?.[arr.length - 1];
  };
  const levelOfChannel = (ch: string): Level => levels.current.get(ch) ?? 'normal';

  return {
    conn,
    rates,
    series,
    latest,
    levelOfChannel,
    lastSeen: (equipId: string) => lastSeen.current.get(equipId),
    isStale: (equipId: string) => stale.current.has(equipId),
    alarms: alarms.current,
    logs: logs.current,
  };
}

export type SensorStream = ReturnType<typeof useSensorStream>;
export type { SensorKind };
