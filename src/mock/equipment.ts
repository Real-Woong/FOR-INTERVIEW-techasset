// 설비·센서 정의. 이름과 수치는 전부 시연용으로 지어낸 값이다(mock).

export type SensorKind = 'temp' | 'vib' | 'current';
export type Level = 'normal' | 'warning' | 'danger' | 'stale';

export const SENSOR_KINDS: SensorKind[] = ['temp', 'vib', 'current'];

export const SENSORS: Record<
  SensorKind,
  { label: string; unit: string; warn: number; danger: number; min: number; max: number; digits: number }
> = {
  temp: { label: '온도', unit: '℃', warn: 75, danger: 85, min: 40, max: 100, digits: 1 },
  vib: { label: '진동', unit: 'mm/s', warn: 4.5, danger: 7.1, min: 0, max: 10, digits: 2 },
  current: { label: '전류', unit: 'A', warn: 18, danger: 22, min: 5, max: 26, digits: 1 },
};

export interface Equipment {
  id: string;
  name: string;
  color: string;
  base: Record<SensorKind, number>;
  /** true 면 시간이 지날수록 베어링 진동이 커지도록 만든 설비 */
  degrading?: boolean;
}

export const EQUIPMENT: Equipment[] = [
  { id: 'E1', name: '1번 모터 (CNC-01)', color: '#4ea1ff', base: { temp: 70, vib: 2.2, current: 13 } },
  { id: 'E2', name: '프레스-02', color: '#f5a623', base: { temp: 61, vib: 3.0, current: 15 } },
  { id: 'E3', name: '컨베이어-03', color: '#7ed6a5', base: { temp: 52, vib: 1.4, current: 9 } },
  { id: 'E4', name: '로봇암-04', color: '#c792ea', base: { temp: 58, vib: 1.9, current: 11 } },
  { id: 'E5', name: '펌프-05', color: '#ff6b81', base: { temp: 64, vib: 2.6, current: 14 }, degrading: true },
  { id: 'E6', name: '컴프레서-06', color: '#5fd3e0', base: { temp: 66, vib: 2.8, current: 16 } },
];

export const channelId = (equipId: string, kind: SensorKind) => `${equipId}:${kind}`;

const RANK: Record<Level, number> = { normal: 0, warning: 1, danger: 2, stale: 3 };
export const worse = (a: Level, b: Level): Level => (RANK[a] >= RANK[b] ? a : b);
export const isHigher = (a: Level, b: Level) => RANK[a] > RANK[b];

export function levelOf(kind: SensorKind, v: number): Level {
  const s = SENSORS[kind];
  if (v >= s.danger) return 'danger';
  if (v >= s.warn) return 'warning';
  return 'normal';
}

/**
 * 임계값 근처에서 값이 오르내릴 때 알람이 쏟아지지 않도록(채터링) 히스테리시스를 둔다.
 * 올라갈 때는 임계값 그대로, 내려올 때는 임계값의 95% 아래로 내려가야 한 단계 낮춘다.
 */
export function levelWithHysteresis(prev: Level, kind: SensorKind, v: number): Level {
  const raw = levelOf(kind, v);
  if (prev === 'stale' || isHigher(raw, prev) || raw === prev) return raw;
  const s = SENSORS[kind];
  if (prev === 'danger') return v < s.danger * 0.95 ? raw : 'danger';
  if (prev === 'warning') return v < s.warn * 0.95 ? raw : 'warning';
  return raw;
}

export const LEVEL_LABEL: Record<Level, string> = {
  normal: '정상',
  warning: '주의',
  danger: '경고',
  stale: '끊김',
};
