import { useEffect, useState, useRef, useMemo } from 'react';
import {
  StyleSheet, Text, View, TouchableOpacity,
  FlatList, TextInput, Vibration,
  BackHandler, Image, Animated, Modal, ScrollView, PanResponder, Dimensions, Platform,
  Easing, AccessibilityInfo, useWindowDimensions,
} from 'react-native';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Audio } from 'expo-av';
import * as DocumentPicker from 'expo-document-picker';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { stations, Station } from './busStations/index';
import { STATION_ALIASES } from './busStations/stationAliases';
import { transfersOf } from './busStations/stationTransfers';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFonts } from 'expo-font';

const BACKGROUND_LOCATION_TASK = 'background-location-task';
const ALERT_RADIUS = 300;              // 지하철 기본 반경
const BUS_DEFAULT_RADIUS = 200;        // [3번] 버스 기본 반경(권장)
const BUS_RADIUS_OPTIONS = [100, 200, 300];
const ALARM_AUTO_STOP_MS = 60000;      // 1분간 반응 없으면 소리·진동 자동 종료

// ── 긴 이름 흐르기 ──
// 버스 정류장 이름은 28자짜리도 있다(수일여중.대우건설기술연구원.경기도교육청미래과학교육원).
// 그대로 두면 목적지 표시와 알람 거리가 통째로 밀려나므로, 넘치는 만큼만 흘려보낸다.
// 지하철은 최장 9자(동대문역사문화공원)라 사실상 흐를 일이 없다.
// 앱 이름·화면 제목은 안내가 아니라 장식에 가깝다. 글자 크기를 크게 쓰는 설정에서
// 제목이 두 줄로 불어나면 정작 읽어야 할 역 목록이 화면에서 밀려난다.
const TITLE_MAX_SCALE = 1.3;

const FLOW_SPEED_PX = 20;    // 초당 이동 거리 — 따라 읽을 수는 있되 한눈에는 안 들어오는 속도
const FLOW_HOLD_MS = 1500;   // 양 끝에서 멈추는 시간. 없으면 읽기 시작하기도 전에 지나간다
// 화면 배경색. 흐려짐 효과가 이 색으로 덮어야 자연스럽다 (styles.container와 같아야 한다)
const PAGE_BG = '#F2F4F7';
// RN에는 CSS의 mask-image가 없어서, 배경색 조각을 투명도만 달리해 겹쳐 흉내낸다
const FADE_STEPS = [0.12, 0.3, 0.5, 0.7, 0.87, 1];

// 손쉬운 사용의 '동작 줄이기'를 켠 기기에서는 흐르지 않고 말줄임으로 자른다
let globalReduceMotion = false;
AccessibilityInfo.isReduceMotionEnabled().then(v => { globalReduceMotion = !!v; }).catch(() => {});
try {
  AccessibilityInfo.addEventListener('reduceMotionChanged', (v: boolean) => { globalReduceMotion = !!v; });
} catch (e) {}
const ALARM_VIBRATION_PATTERN = [0, 500, 500, 500];

// ══════════════════════════════════════════════════════════════
// [위치] 구독 옵션 — 포그라운드/백그라운드 공통
// ══════════════════════════════════════════════════════════════
// distanceInterval을 30으로 두면 30m를 실제로 이동하기 전까지 콜백이
// 아예 호출되지 않는다. 보행 속도(1.3m/s)로는 23초에 한 번꼴이라
// "10초를 걸었는데 좌표가 안 변한다"가 그대로 재현된다. 0 = 제한 없음.
const LOCATION_BASE_OPTIONS = {
  accuracy: Location.Accuracy.BestForNavigation,
  distanceInterval: 0,
  timeInterval: 1000,        // 안드로이드 전용. iOS는 자체 주기로 밀어준다
} as const;

// iOS 전용 옵션들은 LocationTaskOptions(백그라운드)에만 존재한다.
// watchPositionAsync의 LocationOptions에는 넘길 수 없어서 여기서만 쓴다.
const LOCATION_TASK_IOS_OPTIONS = {
  activityType: Location.ActivityType.OtherNavigation,
  pausesUpdatesAutomatically: false,   // 앉아 있으면 iOS가 업데이트를 멈춘다
  showsBackgroundLocationIndicator: true,
  deferredUpdatesInterval: 0,
  deferredUpdatesDistance: 0,
} as const;

// ── 좌표 필터 임계값 ──
// iOS는 지하에서 오래된 fix를 최신인 것처럼 되돌려주는 경향이 있다.
const MAX_FIX_AGE_MS = 10000;          // 10초 넘은 좌표는 판정에 쓰지 않는다
const MAX_FIX_ACCURACY_M = 100;        // 오차 상한
const MIN_FIX_ACCURACY_M = 30;         // 하한 — 너무 빡빡하면 아예 안 울린다
const FIX_RELAX_AFTER_MS = 25000;      // 연속 거부가 길어지면 오차 조건만 완화

// ══════════════════════════════════════════════════════════════
// 알람음 — 번들 내장 5종
// ══════════════════════════════════════════════════════════════
// 주의: 안드로이드 알림 채널의 소리는 채널을 만든 뒤에 바꿀 수 없다.
// 그래서 알람음 1개당 채널 1개를 미리 만들어 두고, 알람을 쏠 때
// 해당 채널을 골라서 쏘는 구조로 간다.
// 채널 설정을 나중에 바꾸고 싶으면 -v1 → -v2 로 id를 올려야 한다.
type AlarmSound = { key: string; label: string; desc: string; file: string; channelId: string };

const ALARM_SOUNDS: AlarmSound[] = [
  { key: 'beep_soft',      label: '소프트',        desc: '2음 차임',            file: 'beep_soft.wav',      channelId: 'arrival-beep-soft-v1' },
  { key: 'beep_soft_mid',  label: '소프트 · 중간',  desc: '같은 차임, 4도 위 (기본)', file: 'beep_soft_mid.wav',  channelId: 'arrival-beep-soft-mid-v1' },
  { key: 'beep_soft_high', label: '소프트 · 높은음', desc: '같은 차임, 5도 위', file: 'beep_soft_high.wav', channelId: 'arrival-beep-soft-high-v1' },
  { key: 'beep_classic',   label: '클래식',        desc: '단음 4연타',      file: 'beep_classic.wav',   channelId: 'arrival-beep-classic-v1' },
  { key: 'beep_urgent',    label: '긴급',          desc: '3음 상승',        file: 'beep_urgent.wav',    channelId: 'arrival-beep-urgent-v1' },
];

// 지하철 소음이 저음 위주라 한 음 높은 쪽이 더 잘 들린다는 판단으로 '중간'을 기본값으로 둔다.
// 이미 쓰던 사람은 AsyncStorage에 저장된 값이 우선이라 설정에서 직접 바꿔야 한다.
const DEFAULT_SOUND_KEY = 'beep_soft_mid';

// 앱 내 직접 재생용 — require는 정적 경로만 받으므로 하드코딩해야 한다.
// 파일은 /assets 폴더에 wav로 넣어주세요.
const ALARM_ASSETS: Record<string, any> = {
  beep_soft: require('./assets/beep_soft.wav'),
  beep_soft_mid: require('./assets/beep_soft_mid.wav'),
  beep_soft_high: require('./assets/beep_soft_high.wav'),
  beep_classic: require('./assets/beep_classic.wav'),
  beep_urgent: require('./assets/beep_urgent.wav'),
};

const soundByKey = (key: string) =>
  ALARM_SOUNDS.find(s => s.key === key) ?? ALARM_SOUNDS[0];

// 사용자 지정 파일(DocumentPicker)은 res/raw에 넣을 수 없어 알림음으로 쓸 수 없다.
// 이 경우 소리 없는 MAX 채널로 팝업만 띄우고, 소리는 앱 내 재생이 담당한다.
const CHANNEL_SILENT = 'arrival-silent-v1';
// heads-up이 접힌 뒤에도 남아 있는 ongoing 알림 전용 채널 (소리·진동 없음)
const CHANNEL_ONGOING = 'arrival-ongoing-v1';

const NOTIF_ID_ALERT = 'whereami-arrival-alert';
const NOTIF_ID_ONGOING = 'whereami-arrival-ongoing';

// [1번] app.json의 version을 그대로 읽어옴
const APP_VERSION: string = (Constants.expoConfig as any)?.version ?? '0.9.0';

const LINES = [
  { type: 'subway', name: '1호선' },
  { type: 'subway', name: '2호선' },
  { type: 'subway', name: '3호선' },
  { type: 'subway', name: '4호선' },
  { type: 'subway', name: '5호선' },
  { type: 'subway', name: '6호선' },
  { type: 'subway', name: '7호선' },
  { type: 'subway', name: '8호선' },
  { type: 'subway', name: '9호선' },
  { type: 'subway', name: '신분당선' },
  { type: 'subway', name: '수인분당선' },
  { type: 'subway', name: '경의중앙선' },
  { type: 'subway', name: '경춘선' },
  { type: 'subway', name: 'GTX-A' },
  { type: 'bus', name: '1000(고양)' },
  { type: 'bus', name: '3102' },
  { type: 'bus', name: '7770' },
  { type: 'bus', name: '9401' },
];
const BUS_LINES = LINES.filter(l => l.type === 'bus').map(l => l.name);
const isBusLine = (line: string) => BUS_LINES.includes(line);

const LINE_COLORS: Record<string, string> = {
  '1호선': '#0052A4',
  '2호선': '#3C9B3F',
  '3호선': '#EF7C1C',
  '4호선': '#00A5DE',
  '5호선': '#8B50A4',
  '6호선': '#CD7c2f',
  '7호선': '#747F00',
  '8호선': '#E6186c',
  '9호선': '#BDB092',
  '신분당선': '#d20f46',
  '수인분당선': '#FABE00',
  '경의중앙선': '#77C4A3',
  '경춘선': '#178C72',
  'GTX-A': '#9A6292',
  '인천 1호선': '#759CCE',
  '인천 2호선': '#F5A251',
  '인천국제공항철도': '#0090D2',
  '우이신설선': '#B7C450',
  '서해선': '#8FC31F',
  '신림선': '#6789CA',
  '김포 골드라인': '#AD8605',
  '용인 에버라인': '#56AD2D',
  '경강선': '#0054A6',
  '의정부 경전철': '#F39C00',
  '1000(고양)': '#ee2737',
  '3102': '#ee2737',
  '7770': '#ee2737',
  '9401': '#F72F08',
};

/**
 * 배지용 줄임말.
 * 노선 이름은 식별자이자 화면에 그대로 찍히는 라벨이라, 정식 명칭을 그대로 쓰면
 * 역 목록에서 알약이 역 이름을 밀어낸다. '노선 선택' 화면만 정식 명칭을 쓰고
 * 배지에서는 여기 있는 줄임말로 바꿔 단다. 없으면 이름 그대로.
 */
const LINE_SHORT: Record<string, string> = {
  '인천 1호선': '인천1호선',
  '인천 2호선': '인천2호선',
  '인천국제공항철도': '공항철도',
  '김포 골드라인': '김포골드',
  '용인 에버라인': '에버라인',
  '의정부 경전철': '의정부',
};
const shortLine = (line: string) => LINE_SHORT[line] ?? line;

/**
 * 환승 딱지에 넣을 글자 — 숫자 노선은 숫자 한 자, 나머지는 두 자.
 * 한 자로 통일하면 경의중앙/경춘, 신분당/신림, 인천1/인천2가 전부 겹친다.
 * 색으로 구분된다고 믿을 수는 없다 — 색각이상이면 그 색이 그 색이다.
 */
const TRANSFER_MARK: Record<string, string> = {
  'GTX-A': 'A',
  '신분당선': '신분', '수인분당선': '수인', '경의중앙선': '경의', '경춘선': '경춘',
  '경강선': '경강', '인천국제공항철도': '공항', '서해선': '서해',
  '우이신설선': '우이', '신림선': '신림',
  '인천 1호선': '인1', '인천 2호선': '인2',
  '김포 골드라인': '김포', '용인 에버라인': '에버', '의정부 경전철': '의정',
};
const transferMark = (line: string) => {
  const m = line.match(/^(\d)호선$/);
  return m ? m[1] : (TRANSFER_MARK[line] ?? line.slice(0, 2));
};

/**
 * 글자 폭 어림 — 한글/한자는 1em, 라틴/숫자는 0.55em으로 친다.
 * 글자 수로만 재면 '1000(고양)'(9자)가 '수인분당선'(5자)보다 넓다고 나온다.
 */
const textEm = (t: string) =>
  [...t].reduce((n, ch) => n + (ch.charCodeAt(0) < 128 ? 0.55 : 1), 0);

/** [3번] 하차역 + 실제로 알람이 울릴 지점 */
type AlarmTarget = {
  station: Station;    // 하차역
  triggers: Station[]; // 지하철: 알람 울릴 역들 / 버스: 하차역 1개만
  radius?: number;     // 버스 전용 — 사용자가 고른 반경
};

type Routine = { destinations: AlarmTarget[]; name?: string };
type RoutineType = 'commute' | 'return';
type ActiveRoutineType = RoutineType | 'single' | null;
type Screen = 'home' | 'editRoutine' | 'selectLine' | 'selectStation' | 'newDestination' | 'settings';

let globalTargets: AlarmTarget[] = [];
let globalAlarmUri: string | null = null;          // 사용자 지정 파일 (있으면 우선)
let globalAlarmSoundKey: string = DEFAULT_SOUND_KEY; // 내장 알람음 key
// 목적지 단위 — 사용자가 '이번 역 알람 끄기'로 끝냈거나 알람역을 전부 소진한 목적지
let globalArrivedMap: Record<string, boolean> = {};
// 알람역 단위 — 이미 울린 알람역. 반경 안에 머무는 동안 재발동하지 않게 하고,
// '지금 알람 끄기'로 넘어간 뒤 다음 알람역이 살아 있게 하는 근거가 된다.
let globalFiredMap: Record<string, boolean> = {};
let globalSound: Audio.Sound | null = null;
let globalStopTimer: ReturnType<typeof setTimeout> | null = null;

// shouldShowAlert는 SDK 52부터 deprecated. iOS 14+ 기준으로
// 배너(상단 팝업)와 목록(알림센터/잠금화면)이 분리되어 둘 다 켜야 한다.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false, // 포그라운드에서는 앱 내 재생이 담당 (이중 재생 방지)
    shouldSetBadge: false,
  }),
});

// 알림 액션 — 안드로이드/iOS 공통.
// opensAppToForeground: true 로 둔 이유: 앱이 죽어 있을 때 버튼만 눌러
// 소리를 끄는 경로는 플랫폼별로 신뢰도가 낮다. 알람 중지는 '초기 상태 복귀'까지
// 확실히 처리돼야 하므로 앱을 띄우고 정리한다.
Notifications.setNotificationCategoryAsync('alarm', [
  { identifier: 'dismiss', buttonTitle: '알람 중지', options: { isDestructive: true, opensAppToForeground: true } },
]);

function getDistance(lat1: number, lon1: number, lat2: number, lon2: number) {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return Math.round(6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

/** 노선별로 order 정렬해둔 맵 — 인접역 계산용 */
const LINE_MAP: Record<string, Station[]> = (() => {
  const m: Record<string, Station[]> = {};
  for (const s of stations) {
    if (!m[s.line]) m[s.line] = [];
    m[s.line].push(s);
  }
  for (const k of Object.keys(m)) m[k].sort((a, b) => a.order - b.order);
  return m;
})();

/** [3번] 하차역의 앞/뒤 역. 없으면 null = 종점 */
function getAdjacent(station: Station): { prev: Station | null; next: Station | null } {
  const list = LINE_MAP[station.line] || [];
  const idx = list.findIndex(s => s.name === station.name && s.order === station.order);
  if (idx < 0) return { prev: null, next: null };
  return {
    prev: idx > 0 ? list[idx - 1] : null,
    next: idx < list.length - 1 ? list[idx + 1] : null,
  };
}

const sameStation = (a: Station, b: Station) =>
  a.name === b.name && a.line === b.line && a.order === b.order;

/**
 * 설정 > '도착 알람 미리 보기'가 항상 보여줄 역 — 2호선 잠실 고정.
 * 데이터에서 찾아 쓰기 때문에 이전역(잠실나루)·다음역(잠실새내)까지 실제와 똑같이 나온다.
 * 못 찾으면(역명 표기가 바뀌면) 아래 예비값으로 떨어져서 미리 보기가 깨지지는 않는다.
 *
 * TODO(정식 출시 후): 퇴근 루틴의 첫 목적지로 교체.
 *   const t = returnRoutine.destinations[0];
 *   setCurrentArrivedStation(t ? t.triggers[0] : TEST_STATION);
 *   setCurrentAlarmTarget(t ?? TEST_TARGET);
 */
const TEST_STATION: Station =
  stations.find(s => s.line === '2호선' && s.name === '잠실') ??
  { name: '잠실', line: '2호선', order: 16, latitude: 37.5132984, longitude: 127.1000840 };

/** 역간판 왼쪽 원에 넣을 글자 — 숫자 노선은 숫자, 이름 노선은 첫 글자 */
function lineBadgeText(line: string): string {
  const m = line.match(/^(\d+)호선$/);
  if (m) return m[1];
  if (line.startsWith('GTX')) return line.replace('GTX-', '');
  return line.replace(/선$/, '').charAt(0);
}

// ── 좌표 필터 상태 ──
let globalLastFixTs = 0;        // 직전에 채택한 fix의 timestamp (중복 감지)
let globalFirstRejectAt = 0;    // 연속 거부가 시작된 시각

function resetFixFilter() {
  globalLastFixTs = 0;
  globalFirstRejectAt = 0;
}

/** 이 알람 세트에서 요구할 좌표 오차 상한 — 반경이 좁을수록 빡빡하게 */
function accuracyBudget(targets: AlarmTarget[]): number {
  let need = MAX_FIX_ACCURACY_M;
  for (const t of targets) {
    for (const trigger of t.triggers) {
      need = Math.min(need, Math.round(radiusFor(t, trigger) / 2));
    }
  }
  return Math.max(need, MIN_FIX_ACCURACY_M);
}

/**
 * 도착 '판정'에 쓸 수 있는 좌표인지. 거리 표시(UI)에는 적용하지 않는다.
 * - 오래된 fix: 지하철 30km/h면 10초에 83m. 이 조건은 절대 완화하지 않는다.
 * - 오차 큰 fix: 연속 거부가 25초 넘게 이어지면(=지하 등) 이 조건만 푼다.
 *   안 그러면 "필터 때문에 알람이 아예 안 울리는" 더 나쁜 실패가 된다.
 */
function isFixUsable(loc: any, needAccuracy: number): boolean {
  const ts: number = loc?.timestamp ?? 0;
  const acc: number = loc?.coords?.accuracy ?? 9999;
  const now = Date.now();

  if (ts && ts === globalLastFixTs) return false;                 // 같은 좌표 재전달
  if (ts && now - ts > MAX_FIX_AGE_MS) {                          // 오래됨
    if (!globalFirstRejectAt) globalFirstRejectAt = now;
    return false;
  }
  const relaxed = globalFirstRejectAt > 0 && now - globalFirstRejectAt > FIX_RELAX_AFTER_MS;
  if (!relaxed && acc > needAccuracy) {                           // 오차 큼
    if (!globalFirstRejectAt) globalFirstRejectAt = now;
    return false;
  }
  globalLastFixTs = ts;
  globalFirstRejectAt = 0;
  return true;
}

/** 백그라운드 태스크 → UI 다리. 앱이 살아 있으면 알람 화면을 띄운다 */
let globalOnArrivalUI: ((trigger: Station, target: AlarmTarget) => void) | null = null;

const TEST_TARGET: AlarmTarget = { station: TEST_STATION, triggers: [TEST_STATION] };

const trigKey = (t: AlarmTarget, st: Station) =>
  `${t.station.line}|${t.station.name}|${t.station.order}#${st.name}|${st.order}`;

/** 이 목적지에 아직 울리지 않은 알람역이 남아 있나 */
const hasPendingTrigger = (t: AlarmTarget) =>
  t.triggers.some(st => !globalFiredMap[trigKey(t, st)]);

/**
 * 방금 울린 역 다음으로 울릴 알람역. 없으면 null.
 * 진행 방향은 '울린 역과 하차역의 order 관계'로 추정한다 —
 * 앞역에서 울렸으면 order가 커지는 쪽, 뒷역에서 울렸으면 작아지는 쪽이 진행 방향이다.
 */
function nextTriggerAfter(t: AlarmTarget, fired: Station): Station | null {
  const pending = t.triggers.filter(st => !globalFiredMap[trigKey(t, st)]);
  if (pending.length === 0) return null;
  const forward = fired.order <= t.station.order;
  const ahead = pending.filter(st => (forward ? st.order > fired.order : st.order < fired.order));
  const pool = ahead.length ? ahead : pending;
  return pool.reduce((a, b) => (forward ? (a.order <= b.order ? a : b) : (a.order >= b.order ? a : b)));
}

const targetKey = (t: AlarmTarget) => `${t.station.line}|${t.station.name}|${t.station.order}`;

/** 이 타겟이 발동할 반경 */
function radiusFor(t: AlarmTarget, trigger: Station) {
  if (isBusLine(t.station.line)) {
    return t.radius ?? Math.max(BUS_DEFAULT_RADIUS, t.station.minRadius ?? 0);
  }
  return trigger.minRadius ?? ALERT_RADIUS;
}

/** [3번] 버스에서 고를 수 있는 반경 — minRadius가 하한 */
function busRadiusOptions(st: Station) {
  const min = st.minRadius ?? 0;
  return BUS_RADIUS_OPTIONS.filter(r => r >= min);
}

function countTransfers(targets: AlarmTarget[]) {
  let count = 0;
  for (let i = 1; i < targets.length; i++) {
    if (targets[i].station.line !== targets[i - 1].station.line) count++;
  }
  return count;
}

/** 예전 저장 형식(Station[])을 새 형식으로 변환 */
function normalizeRoutine(parsed: any): Routine {
  const raw = parsed?.destinations ?? [];
  const destinations: AlarmTarget[] = raw.map((d: any) =>
    d && d.station
      ? { station: d.station, triggers: d.triggers?.length ? d.triggers : [d.station], radius: d.radius }
      : { station: d, triggers: [d] }
  );
  return { destinations, name: parsed?.name };
}

// ══════════════════════════════════════════════════════════════
// [알람 출력] 알림 채널 — 앱 시작 시 한 번 전부 생성
// ══════════════════════════════════════════════════════════════
async function ensureAlarmChannels() {
  if (Platform.OS !== 'android') return;

  // 알람 스트림으로 지정 → 무음/진동 모드에서도 알림음이 울리고,
  // 미디어 볼륨이 아니라 알람 볼륨을 따른다.
  const audioAttributes = {
    usage: Notifications.AndroidAudioUsage.ALARM,
    contentType: Notifications.AndroidAudioContentType.SONIFICATION,
    flags: { enforceAudibility: true, requestHardwareAudioVideoSynchronization: false },
  };

  const base = {
    importance: Notifications.AndroidImportance.MAX, // heads-up 팝업 조건
    vibrationPattern: ALARM_VIBRATION_PATTERN,
    enableVibrate: true,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    bypassDnd: true, // 방해금지 권한이 없으면 시스템이 조용히 무시함
    showBadge: false,
    audioAttributes,
  };

  try {
    for (const s of ALARM_SOUNDS) {
      await Notifications.setNotificationChannelAsync(s.channelId, {
        name: `도착 알람 — ${s.label}`,
        description: '목적지 도착을 알리는 알람입니다.',
        sound: s.file,
        ...base,
      });
    }
    // [소리 일원화] 실제로 쓰는 채널은 이것 하나다 — 팝업·진동만 담당하고
    // 소리는 앱이 직접 재생한다. 위의 알람음별 채널들은 되돌릴 때를 위해 남겨둔다.
    await Notifications.setNotificationChannelAsync(CHANNEL_SILENT, {
      name: '도착 알람',
      description: '목적지 도착을 알리는 알람입니다. 알람음은 앱이 직접 재생합니다.',
      sound: null,
      ...base,
    });
    // ongoing 알림 — 다시 팝업/소리가 나면 안 되므로 DEFAULT + 무음
    await Notifications.setNotificationChannelAsync(CHANNEL_ONGOING, {
      name: '알람 진행 중',
      description: '알람이 울리는 동안 남아 있는 알림입니다.',
      importance: Notifications.AndroidImportance.DEFAULT,
      sound: null,
      enableVibrate: false,
      showBadge: false,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    });
  } catch (e) {}
}

/**
 * [소리 일원화] 도착 알람 소리는 '앱 내 재생' 한 곳에서만 낸다. 알림은 항상 무음.
 *
 * 왜: 백그라운드에서 알람이 뜨면 알림음과 앱 재생이 동시에 나와 소리가 두 겹으로
 * 들렸다. 포그라운드는 원래부터 앱 재생만 했으므로(setNotificationHandler의
 * shouldPlaySound: false), 알림 쪽을 끄면 포그라운드/백그라운드가 같은 소리를 낸다.
 *
 * 앱 재생을 남긴 이유:
 *   · 루프가 된다. 알림음은 한 번 울리고 끝이라 놓치면 그대로 실패다.
 *   · 1분 자동 종료(ALARM_AUTO_STOP_MS)가 그대로 걸린다.
 *   · 커스텀 mp3 경로가 이미 이 방식으로 돌고 있어 검증된 경로다.
 *
 * 대가: 안드로이드에서 알림 채널의 USAGE_ALARM(무음/진동 모드에서도 알람 볼륨으로
 * 울리는 특성)을 못 쓰게 된다. 앱 재생은 미디어 볼륨을 따른다. 다만 포그라운드는
 * 원래부터 그랬고, 진동은 계속 반복되며 알람 화면도 뜬다.
 * 안드로이드 실기기가 생기면 이 지점을 다시 확인할 것.
 * 되돌리려면 이 함수가 soundByKey(...).channelId 를 반환하게 하고
 * presentArrivalNotification의 sound를 되살린 뒤, 앱 재생을 안드로이드에서 빼면 된다.
 */
function currentAlarmChannelId() {
  return CHANNEL_SILENT;
}

// ══════════════════════════════════════════════════════════════
// [알람 출력] 앱 내 직접 재생 — 볼륨 확보 경로
// ══════════════════════════════════════════════════════════════
async function stopAlarmSound() {
  if (globalSound) {
    const s = globalSound;
    globalSound = null;
    try { await s.stopAsync(); } catch (e) {}
    try { await s.unloadAsync(); } catch (e) {}
  }
}

async function startAlarmSound(loop = true) {
  try {
    await stopAlarmSound();
    const source = globalAlarmUri
      ? { uri: globalAlarmUri }
      : (ALARM_ASSETS[globalAlarmSoundKey] ?? ALARM_ASSETS[DEFAULT_SOUND_KEY]);
    // 볼륨 1.0 고정 — 볼륨 조절 UI를 두지 않는다는 결정에 맞춤.
    // 오디오 파일 자체가 -7 LUFS로 정규화되어 있으므로 추가 가공 없음.
    const { sound } = await Audio.Sound.createAsync(source, {
      shouldPlay: true,
      volume: 1.0,
      isLooping: loop,
    });
    globalSound = sound;
  } catch (e) {}
}

// ══════════════════════════════════════════════════════════════
// [알람 출력] 확장 알림 — heads-up + ongoing 2단 구성
// ══════════════════════════════════════════════════════════════
async function presentArrivalNotification(stationName: string, line: string, sub: string) {
  const color = LINE_COLORS[line] || '#2196F3';

  // 1) 표시용 heads-up — 역 이름을 제목에 두어 가장 큰 글자로 나오게 한다.
  //    알림 텍스트는 시스템 폰트 배율을 그대로 따르므로 확대 설정에서 자동으로 커진다.
  try {
    await Notifications.scheduleNotificationAsync({
      identifier: NOTIF_ID_ALERT,
      content: {
        title: `${stationName} 도착`,
        subtitle: line,            // iOS 전용 2번째 줄
        body: sub,
        color,                     // 안드로이드 강조색 = 노선색
        categoryIdentifier: 'alarm',
        interruptionLevel: 'timeSensitive', // iOS 집중 모드 관통
        priority: Notifications.AndroidNotificationPriority.MAX,
        sound: false,              // [소리 일원화] 소리는 앱 내 재생이 담당한다
        vibrate: ALARM_VIBRATION_PATTERN,
        autoDismiss: false,
        data: { kind: 'arrival', station: stationName },
      } as any,
      trigger: Platform.OS === 'android' ? { channelId: currentAlarmChannelId() } : null,
    });
  } catch (e) {}

  // 2) ongoing 알림 — heads-up이 접힌 뒤에도 남아 있어야 한다.
  //    안드로이드 전용: iOS 알림은 사용자가 지우기 전까지 알림센터에 남으므로 1)이 그 역할을 한다.
  if (Platform.OS === 'android') {
    try {
      await Notifications.scheduleNotificationAsync({
        identifier: NOTIF_ID_ONGOING,
        content: {
          title: `${stationName} — 알람이 울리고 있어요`,
          body: '알람 중지를 누르면 꺼져요',
          color,
          categoryIdentifier: 'alarm',
          sticky: true,       // ongoing
          autoDismiss: false,
          data: { kind: 'arrival-ongoing', station: stationName },
        } as any,
        trigger: { channelId: CHANNEL_ONGOING },
      });
    } catch (e) {}
  }
}

async function dismissArrivalNotifications() {
  try { await Notifications.dismissNotificationAsync(NOTIF_ID_ALERT); } catch (e) {}
  try { await Notifications.dismissNotificationAsync(NOTIF_ID_ONGOING); } catch (e) {}
}

TaskManager.defineTask(BACKGROUND_LOCATION_TASK, async ({ data, error }: any) => {
  if (error || !data) return;
  const { locations } = data;
  if (!locations || locations.length === 0) return;
  const loc = locations[locations.length - 1];   // 배치로 올 수 있어 가장 최근 것
  if (!isFixUsable(loc, accuracyBudget(globalTargets))) return;
  const { latitude, longitude } = loc.coords;
  for (const t of globalTargets) {
    const key = targetKey(t);
    if (globalArrivedMap[key]) continue;
    for (const trigger of t.triggers) {
      if (globalFiredMap[trigKey(t, trigger)]) continue;
      const dist = getDistance(latitude, longitude, trigger.latitude, trigger.longitude);
      if (dist <= radiusFor(t, trigger)) {
        globalFiredMap[trigKey(t, trigger)] = true;
        // 알람역을 전부 소진했을 때만 이 목적지를 끝난 것으로 본다
        if (!hasPendingTrigger(t)) globalArrivedMap[key] = true;
        Vibration.vibrate([0, 500, 500, 500, 500], true);
        // 앱이 살아 있으면 알람 화면까지 띄운다 (iOS 포그라운드 watch가
        // 자동 일시정지에 걸려도 여기서 UI가 뜨도록 하는 안전망)
        try { globalOnArrivalUI?.(trigger, t); } catch (e) {}

        await presentArrivalNotification(
          t.station.name,
          t.station.line,
          trigger.name === t.station.name
            ? '목적지에 도착했어요'
            : `${trigger.name} — 다음이 ${t.station.name}이에요`
        );

        // [소리 일원화] 소리는 여기서만 난다. 알림은 무음으로 띄운다.
        // 백그라운드 위치 추적 중이므로 앱은 대개 살아 있다 —
        // 앱이 죽어 있으면 애초에 도착 감지도 못 하므로 이 경로가 유일한 소리원이다.
        await startAlarmSound();

        // 1분간 반응이 없으면 소리·진동만 자동 종료. ongoing 알림은 남긴다.
        if (globalStopTimer) clearTimeout(globalStopTimer);
        globalStopTimer = setTimeout(() => {
          stopAlarmSound();
          Vibration.cancel();
          globalStopTimer = null;
        }, ALARM_AUTO_STOP_MS);
        break;
      }
    }
  }
});

/**
 * 넘칠 때만 한 방향으로 천천히 흐르는 한 줄 텍스트.
 * 마지막 글자가 오른쪽 끝에 닿는 데까지만 가고, 복귀는 애니메이션 없이 한 프레임에 끝낸다 —
 * 거꾸로 흐르면 읽던 사람이 그걸 또 따라가게 된다.
 */
function FlowingText({ text, style, boxStyle, fadeColor = PAGE_BG }: { text: string; style?: any; boxStyle?: any; fadeColor?: string }) {
  const [boxW, setBoxW] = useState(0);
  const [textW, setTextW] = useState(0);
  const [reduce, setReduce] = useState(globalReduceMotion);
  const tx = useRef(new Animated.Value(0)).current;
  const over = Math.max(0, Math.round(textW - boxW));

  useEffect(() => { setReduce(globalReduceMotion); }, []);

  useEffect(() => {
    tx.stopAnimation();
    tx.setValue(0);
    if (over <= 1 || reduce) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay(FLOW_HOLD_MS),
        Animated.timing(tx, {
          toValue: -over,
          duration: (over / FLOW_SPEED_PX) * 1000,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
        Animated.delay(FLOW_HOLD_MS),
        Animated.timing(tx, { toValue: 0, duration: 0, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => { loop.stop(); tx.setValue(0); };
  }, [over, reduce]);

  if (reduce) {
    return (
      <View style={[styles.flowBox, boxStyle]} onLayout={e => setBoxW(e.nativeEvent.layout.width)}>
        <Text numberOfLines={1} style={style}>{text}</Text>
      </View>
    );
  }
  return (
    <View style={[styles.flowBox, boxStyle]} onLayout={e => setBoxW(e.nativeEvent.layout.width)}>
      {/* 폭을 넉넉히 줘야 줄바꿈 없이 글자 그대로의 너비를 잴 수 있다 */}
      <Animated.View style={{ flexDirection: 'row', width: 9999, transform: [{ translateX: tx }] }}>
        <Text style={style} onLayout={e => setTextW(e.nativeEvent.layout.width)}>{text}</Text>
      </Animated.View>
      {/* 글자가 딱 잘리면 지저분하다. 흐려지면 "더 있다"는 신호도 된다 */}
      {over > 1 && (
        <View pointerEvents="none" style={styles.flowFade}>
          {FADE_STEPS.map((o, i) => (
            <View key={i} style={{ flex: 1, backgroundColor: fadeColor, opacity: o }} />
          ))}
        </View>
      )}
    </View>
  );
}

// ══════════════════════════════════════════════════════════════
// [검색] 역 찾기 — 최대한 관대하게
// ══════════════════════════════════════════════════════════════
// "길은 이미 알고 있으니까" — 역을 찾는 데서 막히면 안 된다.
//  · 띄어쓰기·가운뎃점·괄호·하이픈은 무시한다   ('법원검찰청'으로 교대가 나온다)
//  · 부역명과 옛 이름으로도 찾는다              ('DDP' → 동대문역사문화공원, '신길온천' → 능길)
//  · 초성만 쳐도 찾는다                        ('ㅅㄹㅅ' → 상록수)
const CHOSEONG = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';

/** 검색에 방해되는 기호를 걷어낸다 */
function normalizeQuery(s: string) {
  return s.replace(/[\s·.\-()]/g, '').toLowerCase();
}

/** 한글 음절을 초성으로 바꾼다. 한글이 아닌 글자는 그대로 둔다 */
function toChoseong(s: string) {
  let out = '';
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) out += CHOSEONG[Math.floor((code - 0xac00) / 588)];
    else out += ch;
  }
  return out;
}

/** 검색어가 자음만으로 이루어졌는지 — 그럴 때만 초성 검색을 돈다 */
const isChoseongOnly = (s: string) =>
  s.length > 0 && [...s].every(c => CHOSEONG.includes(c));

/** 이 역이 검색어에 걸리는지. 별칭 때문에 걸렸다면 그 별칭도 함께 돌려준다 */
function matchStation(st: Station, raw: string): { hit: boolean; via?: string } {
  const q = normalizeQuery(raw);
  if (!q) return { hit: true };

  const name = normalizeQuery(st.name);
  if (name.includes(q)) return { hit: true };

  const aliases = STATION_ALIASES[st.name] ?? [];
  for (const a of aliases) {
    if (normalizeQuery(a).includes(q)) return { hit: true, via: a };
  }

  if (isChoseongOnly(q)) {
    if (toChoseong(name).includes(q)) return { hit: true };
    for (const a of aliases) {
      if (toChoseong(normalizeQuery(a)).includes(q)) return { hit: true, via: a };
    }
  }
  return { hit: false };
}

const SCREEN_HEIGHT = Dimensions.get('window').height;

function AppContent() {
  const insets = useSafeAreaInsets();
  const { width: winW, fontScale } = useWindowDimensions();

  /**
   * 노선 버튼은 2열이 기본이지만, 이름이 한 줄에 안 들어가면 그 버튼만 한 줄을 통째로 쓴다.
   * 글자 크기를 키운 설정에서는 자연히 전부 1열이 된다 — 2열 유지가 목적이 아니라
   * 이름이 안 잘리는 게 목적이다.
   */
  const lineButtonWidth = useMemo(() => {
    const half = (winW - 40) * 0.48 - 21; // 좌우 여백 20 + 버튼 padding 8 + 테두리 2.5
    return (name: string) =>
      (textEm(name) * 18 * fontScale <= half ? '48%' : '100%') as '48%' | '100%';
  }, [winW, fontScale]);
  const [fontsLoaded] = useFonts({
    'Inter-Light': require('./assets/fonts/Inter-Light.ttf'),
    'Pretendard-Bold': require('./assets/fonts/Pretendard-Bold.ttf'),
    'Pretendard-Regular': require('./assets/fonts/Pretendard-Regular.ttf'),
  });
  const [isLoading, setIsLoading] = useState(true);
  const [screen, setScreen] = useState<Screen>('home');
  const [selectedLine, setSelectedLine] = useState('');
  const [search, setSearch] = useState('');
  // 급행 딱지는 켜둔 채로 시작한다. 급행을 안 타는 사람만 끄면 된다
  const [showExpress, setShowExpress] = useState(true);

  const [commuteRoutine, setCommuteRoutine] = useState<Routine>({ destinations: [] });
  const [returnRoutine, setReturnRoutine] = useState<Routine>({ destinations: [] });
  const [editingType, setEditingType] = useState<RoutineType | null>(null);
  const [newDest, setNewDest] = useState<AlarmTarget | null>(null);
  const [draftRoutine, setDraftRoutine] = useState<Routine>({ destinations: [] });

  const [isActive, setIsActive] = useState(false);
  const [activeRoutineType, setActiveRoutineType] = useState<ActiveRoutineType>(null);
  const [activeTargets, setActiveTargets] = useState<AlarmTarget[]>([]);
  const [arrivedMap, setArrivedMap] = useState<Record<string, boolean>>({});
  const [distances, setDistances] = useState<Record<string, number>>({});

  const [showAlarmModal, setShowAlarmModal] = useState(false);
  // ── 루틴 목적지 순서 변경 ────────────────────────────────
  // 라이브러리 없이 PanResponder + Animated로 직접 만든다.
  // 목적지는 최대 5개라 드래그 중 리렌더가 나도 부담이 없다.
  const [reorderMode, setReorderMode] = useState(false);
  const [dragFrom, setDragFrom] = useState(-1);   // 집어 든 행
  const [dragTo, setDragTo] = useState(-1);       // 지금 놓으면 갈 자리
  const dragToRef = useRef(-1);                   // 제스처 중에는 state 대신 이 값을 읽는다
  const dragY = useRef(new Animated.Value(0)).current;
  const dragMeta = useRef({ rowH: 0 }).current;   // 행 높이 — onLayout에서 채운다

  const moveDestination = (from: number, to: number) => {
    setDraftRoutine(prev => {
      const arr = [...prev.destinations];
      const [item] = arr.splice(from, 1);
      arr.splice(to, 0, item);
      return { ...prev, destinations: arr };
    });
  };

  /**
   * 행마다 하나씩. 목적지 개수나 모드가 바뀔 때만 다시 만든다 —
   * 드래그 도중에 새로 만들어지면 제스처 누적값(dy)이 끊긴다.
   */
  const destPanners = useMemo(() => {
    const count = draftRoutine.destinations.length;
    return Array.from({ length: count }, (_, idx) =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) > 3,
        onPanResponderGrant: () => {
          dragToRef.current = idx;
          setDragFrom(idx);
          setDragTo(idx);
          dragY.setValue(0);
        },
        onPanResponderMove: (_e, g) => {
          dragY.setValue(g.dy);
          const h = dragMeta.rowH || 1;
          const to = Math.max(0, Math.min(count - 1, idx + Math.round(g.dy / h)));
          if (to !== dragToRef.current) {
            dragToRef.current = to;
            setDragTo(to);
          }
        },
        onPanResponderRelease: () => {
          const to = dragToRef.current;
          if (to >= 0 && to !== idx) moveDestination(idx, to);
          dragToRef.current = -1;
          setDragFrom(-1);
          setDragTo(-1);
          dragY.setValue(0);
        },
        onPanResponderTerminate: () => {
          dragToRef.current = -1;
          setDragFrom(-1);
          setDragTo(-1);
          dragY.setValue(0);
        },
      })
    );
  }, [draftRoutine.destinations.length, reorderMode]);

  /** 알람창을 내린 뒤 뜨는 확인창 — 무엇을 할지는 여기서 고른다 */
  const [alarmDecision, setAlarmDecision] =
    useState<{ trigger: Station; target: AlarmTarget | null } | null>(null);
  const [currentArrivedStation, setCurrentArrivedStation] = useState<Station | null>(null);
  // 역간판에 이전/다음역을 그리려면 '울린 역'만으로는 부족하고 하차역이 필요하다
  const [currentAlarmTarget, setCurrentAlarmTarget] = useState<AlarmTarget | null>(null);
  // 미리 보기인지 진짜 알람인지 — 설정 화면에 있는 동안 진짜 알람이 울릴 수도 있어서
  // 화면(screen)이 아니라 이 플래그로 구분한다
  const [isTestAlarm, setIsTestAlarm] = useState(false);

  // ── 바텀시트 (현재 알람 보기) ──
  const [showBottomSheet, setShowBottomSheet] = useState(false);
  const sheetAnim = useRef(new Animated.Value(SCREEN_HEIGHT)).current;
  const overlayAnim = useRef(new Animated.Value(0)).current;
  const sheetDragY = useRef(new Animated.Value(0)).current;
  const closeSheetRef = useRef<() => void>(() => {});

  // ── [3번] 알람역/반경 선택 바텀시트 ──
  // ctx: 'routine' = draftRoutine의 index번째, 'single' = 오늘은 어디
  const [alarmPicker, setAlarmPicker] = useState<{ ctx: 'routine' | 'single'; index: number } | null>(null);
  const pickerAnim = useRef(new Animated.Value(SCREEN_HEIGHT)).current;
  const pickerOverlay = useRef(new Animated.Value(0)).current;
  const pickerDragY = useRef(new Animated.Value(0)).current;
  const closePickerRef = useRef<() => void>(() => {});
  const [deleteConfirm, setDeleteConfirm] = useState<Station | null>(null);

  const [showStopConfirm, setShowStopConfirm] = useState(false);
  // 확인창을 어디서 띄웠는지 — 취소했을 때 알람 화면으로 되돌아가기 위해
  const [stopConfirmFrom, setStopConfirmFrom] = useState<'sheet' | null>(null);

  /**
   * 전체 알람 종료 확인창 — 바텀시트 경로 전용.
   *
   * 알람이 울리는 중에는 이 경로를 쓰지 않는다. 알람 모달(전체화면 slide)이
   * 내려가기 전에 확인 모달을 present하면 iOS가 그 present를 조용히 무시해서
   * "버튼이 안 먹는다"로 보인다. 알람 중에는 확인 없이 바로 stopAlarm().
   */
  const askStopAll = (from: 'sheet') => {
    setStopConfirmFrom(from);
    closeSheetRef.current();
    setTimeout(() => setShowStopConfirm(true), 350);
  };

  const cancelStopAll = () => {
    setShowStopConfirm(false);
    setStopConfirmFrom(null);
  };

  const [alarmUri, setAlarmUri] = useState<string | null>(null);
  const [alarmName, setAlarmName] = useState<string>('기본 진동');
  const [soundKey, setSoundKey] = useState<string>(DEFAULT_SOUND_KEY);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [sortOrder, setSortOrder] = useState<'name' | 'order'>('order');

  const [moreMenuType, setMoreMenuType] = useState<RoutineType | null>(null);
  const [renameModalType, setRenameModalType] = useState<RoutineType | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [resetConfirmType, setResetConfirmType] = useState<RoutineType | null>(null);

  const watchRef = useRef<any>(null);
  const fadeAnim = useRef(new Animated.Value(1)).current;
  const alarmAutoStopRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ══ 바텀시트 공통 ══
  const openBottomSheet = () => {
    setShowBottomSheet(true);
    sheetDragY.setValue(0);
    Animated.parallel([
      Animated.spring(sheetAnim, { toValue: 0, useNativeDriver: true, bounciness: 0 }),
      Animated.timing(overlayAnim, { toValue: 1, duration: 300, useNativeDriver: true }),
    ]).start();
  };
  const closeBottomSheet = () => {
    Animated.parallel([
      Animated.timing(sheetAnim, { toValue: SCREEN_HEIGHT, duration: 280, useNativeDriver: true }),
      Animated.timing(overlayAnim, { toValue: 0, duration: 280, useNativeDriver: true }),
      Animated.timing(sheetDragY, { toValue: 0, duration: 280, useNativeDriver: true }),
    ]).start(() => setShowBottomSheet(false));
  };
  closeSheetRef.current = closeBottomSheet;

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gs) => Math.abs(gs.dy) > 4,
      onPanResponderMove: (_, gs) => sheetDragY.setValue(gs.dy > 0 ? gs.dy : Math.max(gs.dy, -16)),
      onPanResponderRelease: (_, gs) => {
        if (gs.dy > 90 || gs.vy > 1.2) closeSheetRef.current();
        else Animated.spring(sheetDragY, { toValue: 0, useNativeDriver: true, bounciness: 4 }).start();
      },
    })
  ).current;

  // ══ [3번] 알람역 선택 시트 ══
  const openAlarmPicker = (ctx: 'routine' | 'single', index: number) => {
    setAlarmPicker({ ctx, index });
    pickerDragY.setValue(0);
    Animated.parallel([
      Animated.spring(pickerAnim, { toValue: 0, useNativeDriver: true, bounciness: 0 }),
      Animated.timing(pickerOverlay, { toValue: 1, duration: 300, useNativeDriver: true }),
    ]).start();
  };
  const closeAlarmPicker = () => {
    Animated.parallel([
      Animated.timing(pickerAnim, { toValue: SCREEN_HEIGHT, duration: 280, useNativeDriver: true }),
      Animated.timing(pickerOverlay, { toValue: 0, duration: 280, useNativeDriver: true }),
      Animated.timing(pickerDragY, { toValue: 0, duration: 280, useNativeDriver: true }),
    ]).start(() => setAlarmPicker(null));
  };
  closePickerRef.current = closeAlarmPicker;

  const pickerPan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gs) => Math.abs(gs.dy) > 4,
      onPanResponderMove: (_, gs) => pickerDragY.setValue(gs.dy > 0 ? gs.dy : Math.max(gs.dy, -16)),
      onPanResponderRelease: (_, gs) => {
        if (gs.dy > 90 || gs.vy > 1.2) closePickerRef.current();
        else Animated.spring(pickerDragY, { toValue: 0, useNativeDriver: true, bounciness: 4 }).start();
      },
    })
  ).current;

  /** 현재 시트가 편집 중인 타겟 */
  const pickerTarget: AlarmTarget | null = useMemo(() => {
    if (!alarmPicker) return null;
    if (alarmPicker.ctx === 'single') return newDest;
    return draftRoutine.destinations[alarmPicker.index] ?? null;
  }, [alarmPicker, newDest, draftRoutine]);

  const updatePickerTarget = (updater: (t: AlarmTarget) => AlarmTarget) => {
    if (!alarmPicker) return;
    if (alarmPicker.ctx === 'single') {
      setNewDest(prev => (prev ? updater(prev) : prev));
    } else {
      setDraftRoutine(prev => ({
        ...prev,
        destinations: prev.destinations.map((d, i) => (i === alarmPicker.index ? updater(d) : d)),
      }));
    }
  };

  /** 지하철 — 알람역 체크 토글 */
  const toggleTrigger = (st: Station) => {
    updatePickerTarget(t => {
      const exists = t.triggers.some(x => sameStation(x, st));
      const triggers = exists ? t.triggers.filter(x => !sameStation(x, st)) : [...t.triggers, st];
      return { ...t, triggers };
    });
  };

  /** 버스 — 반경 선택 */
  const setBusRadius = (r: number) => updatePickerTarget(t => ({ ...t, radius: r }));

  // ══ 알림 채널 — 알람음별로 미리 전부 생성 ══
  useEffect(() => { ensureAlarmChannels(); }, []);

  useEffect(() => {
    const subscription = Notifications.addNotificationResponseReceivedListener(response => {
      // '알람 중지' 버튼 또는 알림 본문 탭 → 알람 정리 후 초기 상태로
      if (response.actionIdentifier === 'dismiss') {
        stopAlarm();
        return;
      }
      const kind = (response.notification.request.content.data as any)?.kind;
      if (kind === 'arrival' || kind === 'arrival-ongoing') {
        // 본문을 탭했을 때는 앱만 띄우고 알람은 유지 — 사용자가 직접 중지해야 한다
        setShowAlarmModal(true);
      }
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      Animated.timing(fadeAnim, { toValue: 0, duration: 500, useNativeDriver: true })
        .start(() => setIsLoading(false));
    }, 2000);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const savedAlarmUri = await AsyncStorage.getItem('alarmUri');
        const savedAlarmName = await AsyncStorage.getItem('alarmName');
        const savedSoundKey = await AsyncStorage.getItem('alarmSoundKey');
        const savedCommute = await AsyncStorage.getItem('commuteRoutine');
        const savedReturn = await AsyncStorage.getItem('returnRoutine');
        if (savedSoundKey && ALARM_SOUNDS.some(s => s.key === savedSoundKey)) {
          setSoundKey(savedSoundKey);
          globalAlarmSoundKey = savedSoundKey;
        }
        if (savedAlarmUri && savedAlarmName) {
          setAlarmUri(savedAlarmUri);
          setAlarmName(savedAlarmName);
          globalAlarmUri = savedAlarmUri;
        }
        if (savedCommute) setCommuteRoutine(normalizeRoutine(JSON.parse(savedCommute)));
        if (savedReturn) setReturnRoutine(normalizeRoutine(JSON.parse(savedReturn)));
      } catch (e) {}
    })();
  }, []);

  useEffect(() => {
    (async () => {
      await Location.requestForegroundPermissionsAsync();
      await Location.requestBackgroundPermissionsAsync();
      // 안드로이드 13+는 POST_NOTIFICATIONS 런타임 권한이 없으면 알림이 아예 안 뜬다
      await Notifications.requestPermissionsAsync({
        ios: { allowAlert: true, allowBadge: false, allowSound: true },
      });
      // 개별 try — 하나 실패해도 나머지가 멈추지 않도록
      try {
        await Audio.setAudioModeAsync({
          playsInSilentModeIOS: true,
          staysActiveInBackground: true, // iOS는 UIBackgroundModes에 "audio"가 있어야 동작
          shouldDuckAndroid: false,      // 다른 앱 소리에 묻히지 않게
        });
      } catch (e) {}
    })();
    return () => { stopAlarm(); };
  }, []);

  useEffect(() => {
    const backAction = () => {
      if (deleteConfirm) { setDeleteConfirm(null); return true; }
      if (alarmDecision) { cancelAlarmDecision(); return true; }
      if (alarmPicker) { closeAlarmPicker(); return true; }
      if (showBottomSheet) { closeBottomSheet(); return true; }
      if (screen === 'selectStation') { setScreen('selectLine'); return true; }
      if (screen === 'selectLine') {
        if (editingType) setScreen('editRoutine');
        else setScreen('home');
        return true;
      }
      if (screen === 'editRoutine') { cancelEdit(); return true; }
      if (screen === 'newDestination') { setScreen('home'); return true; }
      if (screen === 'settings') { setScreen('home'); return true; }
      return false;
    };
    const backHandler = BackHandler.addEventListener('hardwareBackPress', backAction);
    return () => backHandler.remove();
  }, [screen, editingType, showBottomSheet, alarmPicker, deleteConfirm, alarmDecision]);

  /** 내장 알람음 선택 — 고르면 사용자 지정 파일은 해제된다 */
  const selectBuiltInSound = async (key: string) => {
    setSoundKey(key);
    globalAlarmSoundKey = key;
    setAlarmUri(null);
    globalAlarmUri = null;
    setAlarmName(soundByKey(key).label);
    try {
      await AsyncStorage.setItem('alarmSoundKey', key);
      await AsyncStorage.removeItem('alarmUri');
      await AsyncStorage.removeItem('alarmName');
    } catch (e) {}
    previewBuiltInSound(key);
  };

  /** 미리듣기 — 한 번만 재생하고 4초 뒤 정지 */
  const previewBuiltInSound = async (key: string) => {
    setPreviewKey(key);
    const prevGlobal = globalAlarmUri;
    globalAlarmUri = null;
    const prevKey = globalAlarmSoundKey;
    globalAlarmSoundKey = key;
    await startAlarmSound(false);
    globalAlarmUri = prevGlobal;
    globalAlarmSoundKey = prevKey;
    setTimeout(() => { stopAlarmSound(); setPreviewKey(null); }, 4000);
  };

  const pickAlarmSound = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true });
      if (!result.canceled && result.assets.length > 0) {
        const file = result.assets[0];
        setAlarmUri(file.uri);
        setAlarmName(file.name);
        globalAlarmUri = file.uri;
        await AsyncStorage.setItem('alarmUri', file.uri);
        await AsyncStorage.setItem('alarmName', file.name);
      }
    } catch (e) {}
  };

  const resetAlarmSound = async () => {
    setAlarmUri(null);
    globalAlarmUri = null;
    setAlarmName(soundByKey(soundKey).label);
    await AsyncStorage.removeItem('alarmUri');
    await AsyncStorage.removeItem('alarmName');
  };

  // 급행이 없는 노선에서는 끄기 버튼도 보일 이유가 없다
  const lineHasExpress = stations.some(s => s.line === selectedLine && s.isExpress);

  // 별칭으로 걸린 경우 목록에 그 이유를 같이 보여줘야 "왜 이게 떴지?"가 안 생긴다
  const filteredStations = stations
    .filter(s => s.line === selectedLine)
    .map(s => ({ st: s, via: matchStation(s, search) }))
    .filter(x => x.via.hit)
    .map(x => ({ ...x.st, matchedVia: x.via.via }))
    .sort((a, b) => sortOrder === 'name' ? a.name.localeCompare(b.name, 'ko') : a.order - b.order);

  const selectLine = (line: string) => { setSelectedLine(line); setSearch(''); setScreen('selectStation'); };
  const getRoutine = (type: RoutineType) => (type === 'commute' ? commuteRoutine : returnRoutine);
  const routineDefaultLabel = (type: RoutineType) => (type === 'commute' ? '출근 루틴' : '퇴근 루틴');
  const routineDisplayName = (type: RoutineType) => getRoutine(type).name || routineDefaultLabel(type);
  const routineAccentColor = (type: RoutineType) => (type === 'commute' ? '#2196F3' : '#64B5F6');

  const saveRoutine = async (type: RoutineType, updated: Routine) => {
    if (type === 'commute') { setCommuteRoutine(updated); await AsyncStorage.setItem('commuteRoutine', JSON.stringify(updated)); }
    else { setReturnRoutine(updated); await AsyncStorage.setItem('returnRoutine', JSON.stringify(updated)); }
  };

  const beginEdit = (type: RoutineType) => {
    setReorderMode(false);
    const current = getRoutine(type);
    setDraftRoutine({ ...current, destinations: current.destinations.map(d => ({ ...d, triggers: [...d.triggers] })) });
    setEditingType(type);
    setScreen('editRoutine');
  };

  const commitEdit = async () => {
    setReorderMode(false);
    if (editingType) await saveRoutine(editingType, draftRoutine);
    setEditingType(null);
    setDraftRoutine({ destinations: [] });
    setScreen('home');
  };

  const cancelEdit = () => {
    setReorderMode(false);
    setEditingType(null);
    setDraftRoutine({ destinations: [] });
    setScreen('home');
  };

  const resetRoutine = async (type: RoutineType) => {
    await saveRoutine(type, { destinations: [] });
    setResetConfirmType(null);
    setMoreMenuType(null);
  };

  const openRenameModal = (type: RoutineType) => {
    setRenameInput(getRoutine(type).name || '');
    setRenameModalType(type);
    setMoreMenuType(null);
  };

  const confirmRename = async () => {
    if (!renameModalType) return;
    const trimmed = renameInput.trim();
    await saveRoutine(renameModalType, { ...getRoutine(renameModalType), name: trimmed.length > 0 ? trimmed : undefined });
    setRenameModalType(null);
  };

  /** [3번] 역 선택 → 목록에 올린 뒤 곧바로 알람역 시트 열기 */
  const selectStation = (station: Station) => {
    const target: AlarmTarget = {
      station,
      triggers: [station],
      radius: isBusLine(station.line) ? Math.max(BUS_DEFAULT_RADIUS, station.minRadius ?? 0) : undefined,
    };
    if (editingType) {
      if (draftRoutine.destinations.length >= 5) return;
      const newIndex = draftRoutine.destinations.length;
      setDraftRoutine(prev => ({ ...prev, destinations: [...prev.destinations, target] }));
      setScreen('editRoutine');
      setTimeout(() => openAlarmPicker('routine', newIndex), 300);
    } else {
      setNewDest(target);
      setScreen('newDestination');
      setTimeout(() => openAlarmPicker('single', 0), 300);
    }
  };

  const removeTarget = () => {
    if (!alarmPicker) return;
    if (alarmPicker.ctx === 'single') {
      setNewDest(null);
      closeAlarmPicker();
      setScreen('selectLine');
    } else {
      const idx = alarmPicker.index;
      setDraftRoutine(prev => ({ ...prev, destinations: prev.destinations.filter((_, i) => i !== idx) }));
      closeAlarmPicker();
    }
    setDeleteConfirm(null);
  };

  const startSound = async () => { await startAlarmSound(); };

  const silenceAlarm = async () => {
    Vibration.cancel();
    await stopAlarmSound();
    if (alarmAutoStopRef.current) { clearTimeout(alarmAutoStopRef.current); alarmAutoStopRef.current = null; }
    if (globalStopTimer) { clearTimeout(globalStopTimer); globalStopTimer = null; }
  };

  const startAlarm = async (targets: AlarmTarget[], type: ActiveRoutineType = 'single') => {
    if (targets.length === 0) return;
    setIsActive(true);
    setActiveRoutineType(type);
    setActiveTargets(targets);
    setArrivedMap({});
    setDistances({});
    globalTargets = targets;
    globalArrivedMap = {};
    globalFiredMap = {};
    resetFixFilter();
    const accBudget = accuracyBudget(targets);

    setNewDest(null);
    setScreen('home');

    watchRef.current = await Location.watchPositionAsync(
      LOCATION_BASE_OPTIONS,
      async (loc) => {
        // 거리 표시(UI)는 어떤 좌표든 그리고, 도착 '판정'만 필터를 통과한 좌표로 한다
        const usable = isFixUsable(loc, accBudget);
        const newDistances: Record<string, number> = {};
        const newArrivedMap = { ...globalArrivedMap };
        for (const t of targets) {
          const key = targetKey(t);
          if (newArrivedMap[key]) continue;
          // 여러 알람역 중 가장 가까운 거리 표시
          let best = Infinity;
          let hit: Station | null = null;
          for (const trigger of t.triggers) {
            const dist = getDistance(loc.coords.latitude, loc.coords.longitude, trigger.latitude, trigger.longitude);
            if (dist < best) best = dist;
            if (usable && !globalFiredMap[trigKey(t, trigger)] && dist <= radiusFor(t, trigger)) hit = trigger;
          }
          newDistances[key] = best;
          if (hit) {
            globalFiredMap[trigKey(t, hit)] = true;
            // 알람역이 아직 남아 있으면 목적지는 '도착'으로 넘기지 않는다 —
            // 그래야 다음 알람역에서 한 번 더 울린다
            if (!hasPendingTrigger(t)) {
              newArrivedMap[key] = true;
              globalArrivedMap[key] = true;
            }
            setIsTestAlarm(false);
            setCurrentArrivedStation(hit);
            setCurrentAlarmTarget(t);
                    setAlarmDecision(null);
            setShowAlarmModal(true);
            Vibration.vibrate(ALARM_VIBRATION_PATTERN, true);
            await startSound();
            // 확장 알림(heads-up) + ongoing 알림 — 화면을 덮지 않고 알림창에서 알린다
            await presentArrivalNotification(
              t.station.name,
              t.station.line,
              hit.name === t.station.name
                ? '목적지에 도착했어요'
                : `${hit.name} — 다음이 ${t.station.name}이에요`
            );
            if (alarmAutoStopRef.current) clearTimeout(alarmAutoStopRef.current);
            alarmAutoStopRef.current = setTimeout(() => { silenceAlarm(); }, ALARM_AUTO_STOP_MS);
          }
        }
        setDistances(prev => ({ ...prev, ...newDistances }));
        setArrivedMap(newArrivedMap);
      }
    );

    try {
      await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, {
        ...LOCATION_BASE_OPTIONS,
        ...LOCATION_TASK_IOS_OPTIONS,
        foregroundService: { notificationTitle: '여긴어디 알람 대기중!', notificationBody: '도착하면 깨워드릴게요 😊', killServiceOnDestroy: false },
      });
    } catch (e) {}
  };

  /** 소리·진동·알림·화면만 정리. 알람역 상태는 건드리지 않는다 */
  const closeAlarmScreen = async () => {
    await silenceAlarm();
    setShowAlarmModal(false);
    setIsTestAlarm(false);
    setCurrentArrivedStation(null);
    setCurrentAlarmTarget(null);
    await dismissArrivalNotifications();
  };

  /** '지금 알람 끄기' — 지금 울리는 것만 끄고 남은 알람역은 그대로 살려둔다 */
  const snoozeCurrentAlarm = async () => {
    await closeAlarmScreen();
  };

  /** '이번 역 알람 끄기' — 이 목적지의 남은 알람역까지 전부 끝낸다 */
  const dismissCurrentAlarm = async () => {
    const t = currentAlarmTarget;
    if (t) {
      const key = targetKey(t);
      for (const st of t.triggers) globalFiredMap[trigKey(t, st)] = true;
      globalArrivedMap[key] = true;
      setArrivedMap(prev => ({ ...prev, [key]: true }));
    }
    await closeAlarmScreen();
    // 마지막 항목이 최종 목적지다. 거기서 내렸으면 앞선 경유지가 어떻게 됐든 루틴을 끝낸다.
    // 지하 구간에서 GPS를 놓쳐 경유지 알람이 안 울리고 지나가면 그 경유지는 영영 '미도착'으로
    // 남는데, 그것 때문에 목적지에 도착하고도 추적이 계속되던 문제가 있었다.
    const last = globalTargets[globalTargets.length - 1];
    const arrivedAtFinal = !!t && !!last && targetKey(last) === targetKey(t);
    const remaining = globalTargets.filter(x => !globalArrivedMap[targetKey(x)]);
    if (arrivedAtFinal || remaining.length === 0) await stopAlarm();
  };

  const stopAlarm = async () => {
    await silenceAlarm();
    if (watchRef.current) { watchRef.current.remove(); watchRef.current = null; }
    setShowAlarmModal(false);
    setIsTestAlarm(false);
    setCurrentArrivedStation(null);
    setCurrentAlarmTarget(null);
    await dismissArrivalNotifications();
    try {
      const isRegistered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_LOCATION_TASK);
      if (isRegistered) await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
    } catch (e) {}
    globalTargets = [];
    globalArrivedMap = {};
    globalFiredMap = {};
    resetFixFilter();
    setIsActive(false);
    setActiveRoutineType(null);
    setActiveTargets([]);
    setArrivedMap({});
    setDistances({});
    setShowStopConfirm(false);
    closeBottomSheet();
  };

  const lineColor = (line: string) => LINE_COLORS[line] || '#888';
  const formatDistance = (m: number) => m >= 1000 ? (m / 1000).toFixed(1) + ' km' : m + ' m';

  // 백그라운드 태스크가 먼저 도착을 감지했을 때도 알람 화면이 뜨도록 연결해 둔다
  globalOnArrivalUI = (trigger: Station, target: AlarmTarget) => {
    setIsTestAlarm(false);
    setCurrentArrivedStation(trigger);
    setCurrentAlarmTarget(target);
    setAlarmDecision(null);
    setShowAlarmModal(true);
  };

  // ══ 알람 화면 — 지하철 역간판 컨셉 ══
  /** 간판 본체. trigger = 실제로 알람이 울린 역, target = 하차역 정보 */
  const renderAlarmBoard = (trigger: Station, target: AlarmTarget | null) => {
    const color = lineColor(trigger.line);
    const dest = target?.station ?? trigger;

    // 버스는 '역간판'이 없으므로 정류장 이름만 알약에 담고 반경을 아래에 적는다
    if (isBusLine(trigger.line)) {
      const r = target?.radius ?? Math.max(BUS_DEFAULT_RADIUS, dest.minRadius ?? 0);
      return (
        <View style={styles.boardWrap}>
          <View style={[styles.board, { borderColor: color }]}>
            <View style={styles.boardNameBox}>
              <Text style={styles.boardName} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.45}>
                {dest.name}
              </Text>
            </View>
          </View>
          <Text style={[styles.boardSub, { color }]}>{trigger.line} · 약 {r}m 전</Text>
        </View>
      );
    }

    const { prev, next } = getAdjacent(trigger);
    const isDest = (st: Station | null) => !!st && !sameStation(trigger, dest) && sameStation(st, dest);

    return (
      <View style={styles.boardWrap}>
        <View style={[styles.board, { borderColor: color }]}>
          <View style={[styles.boardBadge, { backgroundColor: color }]}>
            <Text style={styles.boardBadgeText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>
              {lineBadgeText(trigger.line)}
            </Text>
          </View>
          {/* 이름은 배지 오른쪽 끝 ~ 알약 안쪽 오른쪽 끝의 정중앙에 온다 */}
          <View style={styles.boardNameBox}>
            <Text style={styles.boardName} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.45}>
              {trigger.name}
            </Text>
          </View>
        </View>

        <View style={styles.boardNeighborRow}>
          <View style={styles.boardNeighborSide}>
            {prev
              ? <Text style={[styles.boardNeighbor, isDest(prev) && { color, fontWeight: '800' }]} numberOfLines={1}>← {prev.name}</Text>
              : <Text style={styles.boardTerminal}>종점이에요!</Text>}
          </View>
          <View style={styles.boardNeighborSide}>
            {next
              ? <Text style={[styles.boardNeighbor, styles.boardTextRight, isDest(next) && { color, fontWeight: '800' }]} numberOfLines={1}>{next.name} →</Text>
              : <Text style={[styles.boardTerminal, styles.boardTextRight]}>종점이에요!</Text>}
          </View>
        </View>
      </View>
    );
  };

  /**
   * [1단계] 소리부터 멈추고 알람창을 내린다. 그 다음에 확인창으로 무엇을 할지 묻는다.
   * 버튼 글자만 바뀌면 "눌렸나?" 싶어서, 화면이 실제로 바뀌는 쪽으로 잡았다.
   */
  const openAlarmDecision = async () => {
    const trigger = currentArrivedStation;
    const target = currentAlarmTarget;
    await silenceAlarm();
    setShowAlarmModal(false);
    if (trigger) setAlarmDecision({ trigger, target });
  };

  /** 확인창 취소 — 알람은 그대로 두고 알람창으로 돌아간다 (소리는 이미 멎어 있다) */
  const cancelAlarmDecision = () => {
    setAlarmDecision(null);
    setShowAlarmModal(true);
  };

  /** 남은 알람역에서 다시 울리게 두고 이번 알람만 넘긴다 */
  const keepAlarmForNextTrigger = async () => {
    setAlarmDecision(null);
    await snoozeCurrentAlarm();
  };

  /** 이 목적지의 알람을 끝낸다 */
  const endAlarmFromDecision = async () => {
    setAlarmDecision(null);
    await dismissCurrentAlarm();
  };

  /** [2단계] 알람창이 내려간 뒤 뜨는 확인창 */
  const renderAlarmDecision = () => {
    const d = alarmDecision;
    const dest = d?.target?.station ?? d?.trigger ?? null;
    // 이 목적지에 아직 안 울린 알람역이 남아 있으면 물어볼 게 둘이 된다
    const pending = d && d.target ? nextTriggerAfter(d.target, d.trigger) : null;
    return (
      <Modal visible={d !== null} transparent animationType="fade" onRequestClose={cancelAlarmDecision}>
        <View style={styles.menuOverlay}>
          <View style={styles.menuSheet}>
            <Text style={styles.menuTitle}>{dest?.name ?? '이 역'} 알람을 끌까요?</Text>
            {pending && (
              <Text style={styles.decisionSub}>끄지 않으면 {pending.name}에서 다시 울려요</Text>
            )}
            {pending ? (
              <>
                <TouchableOpacity style={[styles.decisionBtn, { backgroundColor: '#2196F3' }]} onPress={keepAlarmForNextTrigger}>
                  <Text style={styles.decisionBtnText}>{pending.name}에서 다시 알림</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.decisionBtn, { backgroundColor: '#eee' }]} onPress={endAlarmFromDecision}>
                  <Text style={[styles.decisionBtnText, { color: '#666' }]}>알람 끄기</Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <TouchableOpacity style={[styles.decisionBtn, { backgroundColor: '#2196F3' }]} onPress={endAlarmFromDecision}>
                  <Text style={styles.decisionBtnText}>알람 끄기</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.decisionBtn, { backgroundColor: '#eee' }]} onPress={cancelAlarmDecision}>
                  <Text style={[styles.decisionBtnText, { color: '#888' }]}>취소</Text>
                </TouchableOpacity>
              </>
            )}
          </View>
        </View>
      </Modal>
    );
  };

  /**
   * 알람 전체화면. test=true면 설정의 '알람 테스트' 미리보기.
   * '전체 알람 종료'는 확인창 없이 곧바로 stopAlarm() — 모달 위에 모달을
   * 올리지 않는 것이 이 버튼이 안 먹던 원인의 해결책이다.
   */
  const renderAlarmModal = () => {
    const test = isTestAlarm;
    const trigger = test ? TEST_STATION : currentArrivedStation;
    const target = test ? TEST_TARGET : currentAlarmTarget;
    const dest = target?.station ?? trigger;
    const isFinal = !trigger || !dest || sameStation(trigger, dest);
    return (
      <>
      <Modal visible={showAlarmModal} transparent={false} animationType="slide">
        <View style={[styles.alarmScreen, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 12 }]}>
          <View style={styles.alarmBody}>
            <Text style={styles.alarmHeadline} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.7}>
              {isFinal ? '지금 내리세요!' : '다음 역에서 내리세요!'}
            </Text>
            {trigger && renderAlarmBoard(trigger, target)}
            {test && <Text style={styles.alarmTestSub}>미리 보기예요 · 5초 후 자동으로 꺼져요</Text>}
          </View>

          <View>
            {/*
              울리는 동안 고를 것은 하나뿐이다. 누르면 소리가 멎고 알람창이 내려간 뒤,
              무엇을 할지는 확인창에서 묻는다(renderAlarmDecision).
              버튼에 설명을 붙였더니 오히려 과한 설명으로 읽혀서 뺐다.
              미리 보기(5초)는 단계를 나누지 않는다.
            */}
            {!test ? (
              <TouchableOpacity
                style={styles.alarmPrimaryBtn}
                onPress={() => { openAlarmDecision(); }}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Text style={styles.alarmPrimaryText}>알람 끄기</Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                style={styles.alarmPrimaryBtn}
                onPress={() => { dismissCurrentAlarm(); }}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Text style={styles.alarmPrimaryText}>확인 — 미리 보기 끄기</Text>
              </TouchableOpacity>
            )}
            {/*
              '전체 알람 종료'는 알람 화면에서 뺐다. 위치 추적을 끊고 남은 목적지를
              전부 비우는 동작이라, 흔들리는 차 안에서 급하게 누르는 화면에 두면
              경유지에서 오조작으로 남은 알람이 통째로 사라진다.
              홈 화면에 '알람 전체 취소'가 그대로 있으니 기능이 없어진 건 아니다.
            */}
          </View>
        </View>
      </Modal>
      {renderAlarmDecision()}
      </>
    );
  };

  /** [3번] 루틴 목록의 축소판 노선줄 */
  const MiniTrack = ({ target }: { target: AlarmTarget }) => {
    const color = lineColor(target.station.line);
    if (isBusLine(target.station.line)) {
      const r = target.radius ?? Math.max(BUS_DEFAULT_RADIUS, target.station.minRadius ?? 0);
      return <Text style={[styles.miniLabel, { color }]}>{r}m 전</Text>;
    }
    const { prev, next } = getAdjacent(target.station);
    const slots: (Station | null)[] = [prev, target.station, next];
    return (
      <View style={styles.miniTrack}>
        <View style={[styles.miniLine, { backgroundColor: color }]} />
        {slots.map((st, i) => {
          const on = st ? target.triggers.some(x => sameStation(x, st)) : false;
          return (
            <View
              key={i}
              style={[
                styles.miniDot,
                { borderColor: st ? color : '#DDD', backgroundColor: on ? color : '#fff' },
              ]}
            />
          );
        })}
      </View>
    );
  };

  const renderRoutineCard = (type: RoutineType) => {
    const routine = getRoutine(type);
    const accent = routineAccentColor(type);
    const isThisActive = activeRoutineType === type;
    const isOtherActive = isActive && !isThisActive;
    const transfers = countTransfers(routine.destinations);
    const lastDest = routine.destinations.length > 0 ? routine.destinations[routine.destinations.length - 1] : null;

    return (
      <View key={type} style={[styles.routineCard, isThisActive && { borderWidth: 2, borderColor: accent }, isOtherActive && { opacity: 0.45 }]}>
        <View style={styles.routineCardHeader}>
          <View style={styles.routineLabelRow}>
            <Text style={styles.routineLabel}>{routineDisplayName(type)}</Text>
            {isThisActive && (
              <View style={[styles.activeTag, { backgroundColor: accent + '25' }]}>
                <Text style={[styles.activeTagText, { color: accent }]}>실행중</Text>
              </View>
            )}
          </View>
          <TouchableOpacity disabled={isOtherActive} onPress={() => setMoreMenuType(type)} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
            <Text style={[styles.moreBtnText, isOtherActive && { opacity: 0.3 }]}>⋮</Text>
          </TouchableOpacity>
        </View>

        {routine.destinations.length > 0 ? (
          <>
            {lastDest && (
              <FlowingText
                text={lastDest.station.name}
                style={styles.routineDestText}
                boxStyle={styles.flowBoxCard}
                fadeColor="#fff"
              />
            )}
            {routine.destinations.length > 1 && transfers > 0 && (
              <Text style={styles.transferText}>⇄ 환승 {transfers}회</Text>
            )}
            {isThisActive ? (
              <TouchableOpacity style={[styles.routineRunBtn, { backgroundColor: accent }]} onPress={openBottomSheet}>
                <Text style={styles.routineRunBtnText}>● 실행중 · 알람 보기</Text>
              </TouchableOpacity>
            ) : isOtherActive ? (
              <View style={[styles.routineRunBtn, { backgroundColor: '#E0E0E0' }]}>
                <Text style={[styles.routineRunBtnText, { color: '#aaa' }]}>다른 알람 실행중</Text>
              </View>
            ) : (
              <TouchableOpacity style={[styles.routineRunBtn, { backgroundColor: accent }]} onPress={() => startAlarm(routine.destinations, type)}>
                <Text style={styles.routineRunBtnText}>▶ {routineDisplayName(type)} 시작</Text>
              </TouchableOpacity>
            )}
          </>
        ) : (
          <TouchableOpacity onPress={() => beginEdit(type)}>
            <Text style={styles.routineEmpty}>목적지를 설정해 주세요 →</Text>
          </TouchableOpacity>
        )}
      </View>
    );
  };

  // ══ [3번] 알람역/반경 선택 시트 ══
  const renderAlarmPicker = () => {
    if (!alarmPicker || !pickerTarget) return null;
    const st = pickerTarget.station;
    const color = lineColor(st.line);
    const bus = isBusLine(st.line);
    const { prev, next } = getAdjacent(st);
    const options = bus ? busRadiusOptions(st) : [];
    const currentRadius = pickerTarget.radius ?? Math.max(BUS_DEFAULT_RADIUS, st.minRadius ?? 0);

    const Node = ({ station }: { station: Station | null }) => {
      if (!station) {
        return (
          <View style={styles.nodeSlot}>
            <View style={[styles.nodeCircle, { borderColor: '#DDD', backgroundColor: '#F7F7F7' }]} />
            <Text style={styles.nodeTerminal}>{st.isTerminal ? '종점이에요!' : ''}</Text>
          </View>
        );
      }
      const on = pickerTarget.triggers.some(x => sameStation(x, station));
      const isDest = sameStation(station, st);
      return (
        <TouchableOpacity style={styles.nodeSlot} activeOpacity={0.7} onPress={() => toggleTrigger(station)}>
          <View style={[styles.nodeCircle, { borderColor: color, backgroundColor: on ? color : '#fff' }]}>
            {on && <Text style={styles.nodeCheck}>✓</Text>}
          </View>
          <Text style={[styles.nodeName, on && { color: '#222' }]} numberOfLines={2}>{station.name}</Text>
          {isDest && <Text style={styles.nodeSub}>하차역</Text>}
        </TouchableOpacity>
      );
    };

    return (
      <>
        <Animated.View style={[styles.sheetOverlay, { opacity: pickerOverlay }]}>
          <TouchableOpacity style={{ flex: 1 }} onPress={closeAlarmPicker} />
        </Animated.View>
        <Animated.View style={[
          styles.bottomSheet,
          { paddingBottom: 24 + insets.bottom },
          { transform: [{ translateY: Animated.add(pickerAnim, pickerDragY) }] },
        ]}>
          <View {...pickerPan.panHandlers} style={styles.sheetHandleArea}>
            <View style={styles.sheetHandle} />
          </View>

          <View style={styles.pickerHeader}>
            <View style={[styles.lineBadge, { backgroundColor: color }]}>
              <Text numberOfLines={1} style={[styles.lineBadgeText, { color: '#fff' }]}>{shortLine(st.line)}</Text>
            </View>
            <Text style={styles.pickerStation}>{st.name} 하차</Text>
          </View>

          {bus ? (
            <>
              <Text style={styles.pickerGuide}>몇 미터 전에 알려드릴까요?</Text>
              <View style={styles.radiusRow}>
                {options.map(r => {
                  const on = currentRadius === r;
                  return (
                    <TouchableOpacity
                      key={r}
                      style={[styles.radiusBtn, on && { backgroundColor: color, borderColor: color }]}
                      onPress={() => setBusRadius(r)}
                    >
                      <Text style={[styles.radiusText, on && { color: '#fff' }]}>{r}m</Text>
                      {r === BUS_DEFAULT_RADIUS && <Text style={[styles.radiusHint, on && { color: '#fff' }]}>권장</Text>}
                    </TouchableOpacity>
                  );
                })}
              </View>
              {st.minRadius ? (
                <Text style={styles.pickerTip}>이 정류장은 {st.minRadius}m보다 가까운 설정을 지원하지 않아요.</Text>
              ) : (
                <Text style={styles.pickerTip}>하차벨을 누를 시간을 생각하면 200m를 권해요.</Text>
              )}
            </>
          ) : (
            <>
              <Text style={styles.pickerGuide}>알람이 울릴 역을 선택해주세요</Text>
              <View style={styles.trackWrap}>
                <View style={[styles.trackLine, styles.trackLeft, { backgroundColor: prev ? color : '#E0E0E0' }]} />
                <View style={[styles.trackLine, styles.trackRight, { backgroundColor: next ? color : '#E0E0E0' }]} />
                <View style={styles.trackRow}>
                  <Node station={prev} />
                  <Node station={st} />
                  <Node station={next} />
                </View>
              </View>
              <Text style={styles.pickerTip}>원하는 하차역이 없다면, 다른 노선을 고른 건 아닐까요?</Text>
            </>
          )}

          <View style={styles.sheetBtnGroup}>
            <TouchableOpacity onPress={closeAlarmPicker}>
              <Text style={styles.pickerConfirm}>확인</Text>
            </TouchableOpacity>
            <View style={styles.comboDivider} />
            <TouchableOpacity onPress={() => setDeleteConfirm(st)}>
              <Text style={styles.pickerDelete}>루틴에서 제외하기</Text>
            </TouchableOpacity>
          </View>
        </Animated.View>

        <Modal visible={deleteConfirm !== null} transparent animationType="fade" onRequestClose={() => setDeleteConfirm(null)}>
          <View style={styles.menuOverlay}>
            <View style={styles.menuSheet}>
              <Text style={styles.menuTitle}>{deleteConfirm?.name}역의 알람을 삭제할까요?</Text>
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                <TouchableOpacity style={[styles.renameBtn, { backgroundColor: '#eee' }]} onPress={() => setDeleteConfirm(null)}>
                  <Text style={{ color: '#888', fontWeight: '600' }}>취소</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.renameBtn, { backgroundColor: '#E24B4A' }]} onPress={removeTarget}>
                  <Text style={{ color: '#fff', fontWeight: '600' }}>삭제</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>
      </>
    );
  };

  // ══ 로딩 ══
  if (isLoading) {
    return (
      <Animated.View style={[styles.loadingContainer, { opacity: fadeAnim }]}>
        <Text style={styles.loadingBrand}>LAZY HUMANS</Text>
        <View style={styles.loadingCenter}>
          <Image source={require('./assets/whereami-transparent.png')} style={styles.loadingIcon} resizeMode="contain" />
          <Text style={styles.loadingTitle}>여긴어디</Text>
          <Text style={styles.loadingSubtitle}>
            {'길은 이미 알고 있으니까,\n내리는 것만 알려드릴게요.'}
          </Text>
        </View>
      </Animated.View>
    );
  }

  // ══ [1번] 설정 — 섹션으로 정리 ══
  if (screen === 'settings') {
    return (
      <SafeAreaView style={styles.container}>
        {renderAlarmModal()}

        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 24 + insets.bottom }}>
          <TouchableOpacity onPress={() => setScreen('home')} style={styles.backBtn}>
            <Text style={styles.backText}>← 돌아가기</Text>
          </TouchableOpacity>
          <Text maxFontSizeMultiplier={TITLE_MAX_SCALE} style={styles.title}>설정</Text>

          {/* 알람음 */}
          <Text style={styles.sectionHeader}>알람음</Text>
          <View style={styles.card}>
            {ALARM_SOUNDS.map((s, i) => {
              const selected = !alarmUri && soundKey === s.key;
              return (
                <View key={s.key}>
                  {i > 0 && <View style={styles.rowDivider} />}
                  <TouchableOpacity style={styles.soundRow} onPress={() => selectBuiltInSound(s.key)}>
                    <View style={[styles.soundCheck, selected && styles.soundCheckOn]}>
                      {selected && <Text style={styles.soundCheckMark}>✓</Text>}
                    </View>
                    <View style={styles.soundTextBox}>
                      <Text style={[styles.soundLabel, selected && { color: '#2196F3', fontWeight: '700' }]}>
                        {s.label}
                      </Text>
                      <Text style={styles.soundDesc}>{s.desc}</Text>
                    </View>
                    <TouchableOpacity
                      style={styles.soundPlayBtn}
                      onPress={() => previewBuiltInSound(s.key)}
                      hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    >
                      <Text style={styles.soundPlayText}>{previewKey === s.key ? '■' : '▶'}</Text>
                    </TouchableOpacity>
                  </TouchableOpacity>
                </View>
              );
            })}
            <View style={styles.rowDivider} />
            <TouchableOpacity style={styles.soundRow} onPress={pickAlarmSound}>
              <View style={[styles.soundCheck, !!alarmUri && styles.soundCheckOn]}>
                {!!alarmUri && <Text style={styles.soundCheckMark}>✓</Text>}
              </View>
              <View style={styles.soundTextBox}>
                <Text style={[styles.soundLabel, !!alarmUri && { color: '#2196F3', fontWeight: '700' }]}>
                  내 파일에서 선택
                </Text>
                <Text style={styles.soundDesc}>{alarmUri ? alarmName : '기기에 저장된 음악·오디오 파일'}</Text>
              </View>
              <Text style={styles.rowChevron}>›</Text>
            </TouchableOpacity>
            {alarmUri && (
              <>
                <View style={styles.rowDivider} />
                <TouchableOpacity style={styles.rowBtn} onPress={resetAlarmSound}>
                  <Text style={[styles.rowBtnText, { color: '#888' }]}>기본 알람음으로 되돌리기</Text>
                </TouchableOpacity>
              </>
            )}
          </View>
          <Text style={styles.sectionFooter}>
            이어폰을 꽂아도 알람은 이 기기 스피커로 함께 울려요.
            {'\n'}알람은 1분 뒤 자동으로 조용해지고, 알림은 '알람 중지'를 누를 때까지 남아 있어요.
            {alarmUri ? '\n내 파일을 고르면 앱이 꺼져 있을 때는 소리가 나지 않을 수 있어요.' : ''}
          </Text>

          {/* 테스트 */}
          <Text style={styles.sectionHeader}>테스트</Text>
          <View style={styles.card}>
            <TouchableOpacity style={styles.rowBtn} onPress={async () => {
              setIsTestAlarm(true);
              setShowAlarmModal(true);
              Vibration.vibrate([0, 500, 500], true);
              await startSound();
              setTimeout(() => { silenceAlarm(); setShowAlarmModal(false); setIsTestAlarm(false); }, 5000);
            }}>
              <Text style={styles.rowBtnText}>도착 알람 미리 보기 (2호선 잠실)</Text>
              <Text style={styles.rowChevron}>›</Text>
            </TouchableOpacity>
            <View style={styles.rowDivider} />
            <TouchableOpacity style={styles.rowBtn} onPress={async () => {
              // 실제 알람과 같은 채널·같은 구성으로 쏴야 의미가 있다.
              // 앱을 내려두고 2초 안에 홈으로 나가면 heads-up이 뜨는 걸 볼 수 있다.
              setTimeout(() => {
                presentArrivalNotification('잠실', '2호선', '알림창 테스트예요');
              }, 2000);
            }}>
              <Text style={styles.rowBtnText}>알림창 테스트 (2초 후)</Text>
              <Text style={styles.rowChevron}>›</Text>
            </TouchableOpacity>
            <View style={styles.rowDivider} />
            <TouchableOpacity style={styles.rowBtn} onPress={dismissArrivalNotifications}>
              <Text style={[styles.rowBtnText, { color: '#888' }]}>테스트 알림 지우기</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.sectionFooter}>알림이 뜨지 않으면 시스템 설정에서 알림 권한을 확인해 주세요.</Text>

          {/* 정보 */}
          <Text style={styles.sectionHeader}>정보</Text>
          <View style={styles.card}>
            <View style={styles.rowBetween}>
              <Text style={styles.rowLabel}>현재 버전</Text>
              <Text style={styles.rowValue}>v{APP_VERSION}</Text>
            </View>
            <View style={styles.rowDivider} />
            <View style={styles.rowBetween}>
              <Text style={styles.rowLabel}>만든 곳</Text>
              <Text style={styles.rowValue}>LazyHumans</Text>
            </View>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  // ══ 루틴 편집 ══
  if (screen === 'editRoutine') {
    return (
      <SafeAreaView style={styles.container}>
        {/* 드래그 중에는 스크롤을 잠근다 — 손가락이 두 곳에 걸리면 행이 튄다 */}
        <ScrollView
          showsVerticalScrollIndicator={false}
          scrollEnabled={dragFrom < 0}
          contentContainerStyle={{ paddingBottom: 24 + insets.bottom }}
        >
          <TouchableOpacity onPress={cancelEdit} style={styles.backBtn}>
            <Text style={styles.backText}>← 저장하지 않고 나가기</Text>
          </TouchableOpacity>
          <Text maxFontSizeMultiplier={TITLE_MAX_SCALE} style={styles.title}>{editingType ? `${routineDisplayName(editingType)} 수정` : '루틴 수정'}</Text>
          <Text style={styles.subtitle}>최대 5개까지 추가할 수 있어요</Text>
          {draftRoutine.destinations.length === 0 && <Text style={{ color: '#bbb', marginBottom: 16 }}>아직 목적지가 없어요</Text>}

          {reorderMode && (
            <Text style={styles.reorderHint}>꾹 눌러서 위아래로 옮겨보세요</Text>
          )}

          {draftRoutine.destinations.map((target, idx) => {
            const dragging = dragFrom === idx;
            // 집어 든 행이 지나간 자리의 행들은 한 칸씩 비켜 준다
            let shift = 0;
            if (dragFrom >= 0 && !dragging) {
              if (dragFrom < dragTo && idx > dragFrom && idx <= dragTo) shift = -1;
              else if (dragFrom > dragTo && idx >= dragTo && idx < dragFrom) shift = 1;
            }
            // 마지막 항목이 최종 목적지다
            const isDest = idx === draftRoutine.destinations.length - 1;

            // 바깥 = 테두리만, 안쪽 = 내용만.
            // 한 View에 테두리와 flex 배치를 같이 얹으면 기본 행의 borderBottomColor가
            // 섞여 들어와 변마다 색이 달라지고, 그러면 iOS가 모서리 둥글리기를 포기한다.
            const outer = isDest ? styles.destOuter : styles.plainOuter;
            const inner = isDest ? [styles.rowInner, styles.rowInnerDest] : styles.rowInner;

            const content = (
              <>
                {isDest ? (
                  <View style={styles.destMarkBox}><View style={styles.destMark} /></View>
                ) : (
                  <Text style={styles.routineDestIdx}>{idx + 1}</Text>
                )}
                <View style={[styles.lineBadge, { backgroundColor: lineColor(target.station.line) }]}>
                  <Text numberOfLines={1} style={[styles.lineBadgeText, { color: '#fff' }]}>{shortLine(target.station.line)}</Text>
                </View>
                <FlowingText text={target.station.name} style={styles.routineDestName} />
                {isDest && <Text style={styles.destLabel}>목적지</Text>}
                {reorderMode ? <Text style={styles.dragHandle}>≡</Text> : <MiniTrack target={target} />}
              </>
            );

            if (!reorderMode) {
              return (
                <View key={idx} style={outer}>
                  <TouchableOpacity
                    style={inner}
                    activeOpacity={0.6}
                    onPress={() => openAlarmPicker('routine', idx)}
                  >
                    {content}
                  </TouchableOpacity>
                </View>
              );
            }

            return (
              <Animated.View
                key={idx}
                onLayout={e => { if (dragFrom < 0) dragMeta.rowH = e.nativeEvent.layout.height; }}
                style={[
                  outer,
                  dragging
                    ? [styles.rowDragging, { transform: [{ translateY: dragY }] }]
                    : { transform: [{ translateY: shift * dragMeta.rowH }] },
                ]}
                {...destPanners[idx].panHandlers}
              >
                <View style={inner}>{content}</View>
              </Animated.View>
            );
          })}

          <View style={styles.destActionRow}>
            {draftRoutine.destinations.length >= 2 && (
              <TouchableOpacity
                style={[
                  styles.reorderBtn,
                  (reorderMode || draftRoutine.destinations.length >= 5) && styles.reorderBtnStrong,
                ]}
                onPress={() => setReorderMode(v => !v)}
              >
                <Text
                  style={[
                    styles.reorderBtnText,
                    (reorderMode || draftRoutine.destinations.length >= 5) && { color: '#fff' },
                  ]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                >
                  {reorderMode ? '완료' : '순서 변경'}
                </Text>
              </TouchableOpacity>
            )}
            {/* 5개가 다 차도 버튼을 없애지 않는다 — 자리가 사라지면 손이 헷갈린다 */}
            <TouchableOpacity
              style={[styles.addDestBtn, draftRoutine.destinations.length >= 5 && styles.addDestBtnOff]}
              disabled={draftRoutine.destinations.length >= 5}
              onPress={() => setScreen('selectLine')}
            >
              <Text style={[styles.addDestBtnText, draftRoutine.destinations.length >= 5 && { color: '#aaa' }]}>
                + 목적지 추가
              </Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity style={[styles.button, { marginTop: 20 }]} onPress={commitEdit}>
            <Text style={styles.buttonText}>저장 완료</Text>
          </TouchableOpacity>
        </ScrollView>

        {renderAlarmPicker()}
      </SafeAreaView>
    );
  }

  // ══ 홈 ══
  if (screen === 'home') {
    return (
      <SafeAreaView style={styles.container}>
        {renderAlarmModal()}

        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 + insets.bottom }}>
          <View style={styles.headerRow}>
            <Text maxFontSizeMultiplier={TITLE_MAX_SCALE} style={styles.title}>여긴어디</Text>
            <TouchableOpacity onPress={() => setScreen('settings')} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Text style={styles.settingsIcon}>⚙️</Text>
            </TouchableOpacity>
          </View>

          {renderRoutineCard('commute')}
          {renderRoutineCard('return')}

          <View style={styles.comboCard}>
            <TouchableOpacity
              style={[styles.comboBtn, { backgroundColor: activeRoutineType === 'single' ? '#2196F3' : isActive ? '#E0E0E0' : '#2196F3' }]}
              onPress={() => {
                if (activeRoutineType === 'single') { openBottomSheet(); return; }
                if (!isActive) { setEditingType(null); setNewDest(null); setScreen('selectLine'); }
              }}
              disabled={isActive && activeRoutineType !== 'single'}
            >
              <Text style={[styles.comboBtnText, { color: (isActive && activeRoutineType !== 'single') ? '#aaa' : '#fff' }]}>
                {activeRoutineType === 'single' ? '● 실행중 · 알람 보기' : '오늘은 어디?'}
              </Text>
            </TouchableOpacity>

            <View style={styles.comboDivider} />
            <TouchableOpacity onPress={() => { if (isActive) openBottomSheet(); }} disabled={!isActive}>
              <Text style={[styles.comboTextBtn, { color: isActive ? '#2196F3' : '#ccc' }]}>현재 알람 보기</Text>
            </TouchableOpacity>

            <View style={styles.comboDivider} />
            <TouchableOpacity onPress={() => { if (isActive) askStopAll('sheet'); }} disabled={!isActive}>
              <Text style={[styles.comboTextBtn, { color: isActive ? '#E24B4A' : '#ccc' }]}>알람 전체 취소</Text>
            </TouchableOpacity>
          </View>

          <Text style={styles.versionTextInline}>v{APP_VERSION}</Text>
        </ScrollView>

        {showBottomSheet && (
          <>
            <Animated.View style={[styles.sheetOverlay, { opacity: overlayAnim }]}>
              <TouchableOpacity style={{ flex: 1 }} onPress={closeBottomSheet} />
            </Animated.View>
            <Animated.View style={[
              styles.bottomSheet,
              { paddingBottom: 28 + insets.bottom },
              { transform: [{ translateY: Animated.add(sheetAnim, sheetDragY) }] },
            ]}>
              <View {...panResponder.panHandlers} style={styles.sheetHandleArea}>
                <View style={styles.sheetHandle} />
              </View>
              <Text style={styles.sheetTitle}>추적 중인 목적지</Text>
              {activeTargets.map((t, i) => {
                const key = targetKey(t);
                const arrived = arrivedMap[key];
                const dist = distances[key];
                return (
                  <View key={i} style={[styles.destRow, i === activeTargets.length - 1 && { borderBottomWidth: 0 }]}>
                    <View style={[styles.lineBadge, { backgroundColor: arrived ? '#ccc' : lineColor(t.station.line) }]}>
                      <Text numberOfLines={1} style={[styles.lineBadgeText, { color: '#fff' }]}>{shortLine(t.station.line)}</Text>
                    </View>
                    <Text style={[styles.destName, arrived && { color: '#bbb' }]}>{t.station.name}</Text>
                    {arrived
                      ? <Text style={styles.arrivedText}>✓ 도착</Text>
                      : dist !== undefined && <Text style={styles.distText}>{formatDistance(dist)}</Text>
                    }
                  </View>
                );
              })}
              <View style={styles.sheetBtnGroup}>
                <TouchableOpacity onPress={() => askStopAll('sheet')}>
                  <Text style={styles.sheetCancelBtn}>알람 전체 취소</Text>
                </TouchableOpacity>
                <View style={styles.comboDivider} />
                <TouchableOpacity onPress={closeBottomSheet}>
                  <Text style={styles.sheetCloseBtn}>닫기 (알람 유지)</Text>
                </TouchableOpacity>
              </View>
            </Animated.View>
          </>
        )}

        <Modal visible={showStopConfirm} transparent animationType="fade" onRequestClose={cancelStopAll}>
          <View style={styles.menuOverlay}>
            <View style={styles.menuSheet}>
              <Text style={styles.menuTitle}>모든 알람을 끌까요?</Text>
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                <TouchableOpacity style={[styles.renameBtn, { backgroundColor: '#eee' }]} onPress={cancelStopAll}>
                  <Text style={{ color: '#888', fontWeight: '600' }}>취소</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.renameBtn, { backgroundColor: '#E24B4A' }]} onPress={() => { setStopConfirmFrom(null); stopAlarm(); }}>
                  <Text style={{ color: '#fff', fontWeight: '600' }}>모두 끄기</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        <Modal visible={moreMenuType !== null} transparent animationType="fade" onRequestClose={() => setMoreMenuType(null)}>
          <TouchableOpacity style={styles.menuOverlay} activeOpacity={1} onPress={() => setMoreMenuType(null)}>
            <View style={styles.menuSheet}>
              <Text style={styles.menuTitle}>{moreMenuType ? routineDisplayName(moreMenuType) : ''}</Text>
              <TouchableOpacity style={styles.menuItem} onPress={() => { if (moreMenuType) beginEdit(moreMenuType); setMoreMenuType(null); }}>
                <Text style={styles.menuItemText}>수정</Text>
              </TouchableOpacity>
              <View style={styles.menuDivider} />
              <TouchableOpacity style={styles.menuItem} onPress={() => { if (moreMenuType) openRenameModal(moreMenuType); }}>
                <Text style={styles.menuItemText}>이름 변경</Text>
              </TouchableOpacity>
              <View style={styles.menuDivider} />
              <TouchableOpacity style={styles.menuItem} onPress={() => { setResetConfirmType(moreMenuType); setMoreMenuType(null); }}>
                <Text style={[styles.menuItemText, { color: '#E24B4A' }]}>초기화</Text>
              </TouchableOpacity>
              <View style={styles.menuDivider} />
              <TouchableOpacity style={styles.menuCancel} onPress={() => setMoreMenuType(null)}>
                <Text style={styles.menuCancelText}>취소</Text>
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        </Modal>

        <Modal visible={resetConfirmType !== null} transparent animationType="fade" onRequestClose={() => setResetConfirmType(null)}>
          <View style={styles.menuOverlay}>
            <View style={styles.menuSheet}>
              <Text style={styles.menuTitle}>루틴을 초기화할까요?</Text>
              <Text style={{ fontSize: 13, color: '#888', textAlign: 'center', marginBottom: 16 }}>저장된 목적지가 모두 삭제돼요.</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TouchableOpacity style={[styles.renameBtn, { backgroundColor: '#eee' }]} onPress={() => setResetConfirmType(null)}>
                  <Text style={{ color: '#888', fontWeight: '600' }}>취소</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.renameBtn, { backgroundColor: '#E24B4A' }]} onPress={() => { if (resetConfirmType) resetRoutine(resetConfirmType); }}>
                  <Text style={{ color: '#fff', fontWeight: '600' }}>초기화</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        <Modal visible={renameModalType !== null} transparent animationType="fade" onRequestClose={() => setRenameModalType(null)}>
          <View style={styles.menuOverlay}>
            <View style={styles.menuSheet}>
              <Text style={styles.menuTitle}>루틴 이름 변경</Text>
              <TextInput style={styles.renameInput} value={renameInput} onChangeText={setRenameInput} placeholder={renameModalType ? routineDefaultLabel(renameModalType) : ''} maxLength={12} />
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 16 }}>
                <TouchableOpacity style={[styles.renameBtn, { backgroundColor: '#eee' }]} onPress={() => setRenameModalType(null)}>
                  <Text style={{ color: '#888', fontWeight: '600' }}>취소</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.renameBtn, { backgroundColor: '#2196F3' }]} onPress={confirmRename}>
                  <Text style={{ color: '#fff', fontWeight: '600' }}>저장</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>
      </SafeAreaView>
    );
  }

  // ══ 노선 선택 ══
  if (screen === 'selectLine') {
    return (
      <SafeAreaView style={styles.container}>
        <TouchableOpacity onPress={() => { if (editingType) setScreen('editRoutine'); else setScreen('home'); }} style={styles.backBtn}>
          <Text style={styles.backText}>← 돌아가기</Text>
        </TouchableOpacity>
        <Text maxFontSizeMultiplier={TITLE_MAX_SCALE} style={styles.title}>여긴어디</Text>
        <Text style={styles.subtitle}>이용할 노선을 선택해 주세요</Text>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 32 + insets.bottom }}>
          <View style={styles.lineGrid}>
            <Text style={styles.sectionLabel}>지하철</Text>
            {LINES.filter(l => l.type === 'subway').map(line => (
              <TouchableOpacity key={line.name} style={[styles.lineButton, { width: lineButtonWidth(line.name), borderColor: lineColor(line.name), backgroundColor: lineColor(line.name) + '15' }]} onPress={() => selectLine(line.name)}>
                <Text style={[styles.lineButtonText, { color: lineColor(line.name) }]}>{line.name}</Text>
              </TouchableOpacity>
            ))}
            <Text style={styles.sectionLabel}>버스</Text>
            {LINES.filter(l => l.type === 'bus').map(line => (
              <TouchableOpacity key={line.name} style={[styles.lineButton, { width: lineButtonWidth(line.name), borderColor: lineColor(line.name), backgroundColor: lineColor(line.name) + '15' }]} onPress={() => selectLine(line.name)}>
                <Text style={[styles.lineButtonText, { color: lineColor(line.name) }]}>{line.name}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  // ══ 역 선택 ══
  if (screen === 'selectStation') {
    return (
      <SafeAreaView style={styles.container}>
        <TouchableOpacity onPress={() => setScreen('selectLine')} style={styles.backBtn}>
          <Text style={styles.backText}>← 노선 다시 선택</Text>
        </TouchableOpacity>
        <Text maxFontSizeMultiplier={TITLE_MAX_SCALE} style={styles.title}>여긴어디</Text>
        <Text style={styles.subtitle}>{selectedLine} — 목적지를 선택해 주세요</Text>
        {!isBusLine(selectedLine) && (
          <View style={styles.listToolbar}>
            {lineHasExpress && (
              <TouchableOpacity style={styles.sortToggle} onPress={() => setShowExpress(v => !v)}>
                <Text style={styles.sortBtnText}>급행 표시 {showExpress ? '끄기' : '켜기'}</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={styles.sortToggle} onPress={() => setSortOrder(sortOrder === 'order' ? 'name' : 'order')}>
              <Text style={styles.sortBtnText}>⇅ {sortOrder === 'order' ? '노선순' : '가나다순'}</Text>
            </TouchableOpacity>
          </View>
        )}
        <TextInput style={styles.searchBox} placeholder="이름·초성으로 검색 (예: ㅅㄹㅅ)" value={search} onChangeText={setSearch} />
        <FlatList
          data={filteredStations}
          keyExtractor={(_, index) => index.toString()}
          style={styles.list}
          contentContainerStyle={{ paddingBottom: 32 + insets.bottom }}
          renderItem={({ item }) => (
            <TouchableOpacity style={styles.stationRow} onPress={() => selectStation(item)}>
              <View style={[styles.lineBadge, { backgroundColor: lineColor(item.line) }]}>
                <Text numberOfLines={1} style={[styles.lineBadgeText, { color: '#ffffff' }]}>{shortLine(item.line)}</Text>
              </View>
              <Text numberOfLines={1} style={styles.stationName}>{item.name}</Text>
              {!!item.matchedVia && <Text style={styles.stationAlias}>{item.matchedVia}</Text>}
              {/* 환승 딱지 — 이 역에서 갈아탈 수 있는 노선 */}
              {(() => {
                const tr = transfersOf(item.line, item.name);
                if (!tr.length) return null;
                return (
                  <View style={styles.transferMarks}>
                    {tr.map(l => (
                      <View key={l} style={[styles.transferMark, { backgroundColor: lineColor(l) }]}>
                        <Text style={styles.transferMarkText}>{transferMark(l)}</Text>
                      </View>
                    ))}
                  </View>
                );
              })()}
              {/* 딱지는 이름 뒤 오른쪽 끝에. 앞에 두면 역 이름이 밀려서 정작 이름이 안 읽힌다 */}
              {showExpress && item.isExpress && (
                <View style={styles.expressBadge}>
                  <Text style={styles.expressBadgeText}>급행</Text>
                </View>
              )}
            </TouchableOpacity>
          )}
        />
      </SafeAreaView>
    );
  }

  // ══ 오늘은 어디? ══
  return (
    <SafeAreaView style={styles.container}>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 24 + insets.bottom }}>
        <TouchableOpacity onPress={() => setScreen('home')} style={styles.backBtn}>
          <Text style={styles.backText}>← 홈으로</Text>
        </TouchableOpacity>
        <Text maxFontSizeMultiplier={TITLE_MAX_SCALE} style={styles.title}>오늘은 어디?</Text>
        {newDest ? (
          <>
            <TouchableOpacity style={styles.destinationBox} activeOpacity={0.7} onPress={() => openAlarmPicker('single', 0)}>
              <Text style={styles.destinationLabel}>목적지</Text>
              <View style={styles.destinationRow}>
                <View style={[styles.lineBadge, { backgroundColor: lineColor(newDest.station.line) }]}>
                  <Text numberOfLines={1} style={[styles.lineBadgeText, { color: '#fff' }]}>{shortLine(newDest.station.line)}</Text>
                </View>
                <Text style={styles.destinationName}>{newDest.station.name}</Text>
              </View>
              <View style={styles.destinationTrackRow}>
                <MiniTrack target={newDest} />
                <Text style={styles.destinationEdit}>알람 위치 변경 ›</Text>
              </View>
            </TouchableOpacity>

            <View style={styles.alarmSoundRow}>
              <Text style={styles.alarmSoundLabel}>알람음</Text>
              <Text style={styles.alarmSoundName}>{alarmName}</Text>
            </View>
            <TouchableOpacity style={styles.button} onPress={() => startAlarm([newDest], 'single')}>
              <Text style={styles.buttonText}>알람 시작</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.buttonBack} onPress={() => { setNewDest(null); setScreen('selectLine'); }}>
              <Text style={styles.buttonBackText}>다른 목적지 선택</Text>
            </TouchableOpacity>
          </>
        ) : (
          <TouchableOpacity style={styles.button} onPress={() => setScreen('selectLine')}>
            <Text style={styles.buttonText}>목적지 선택하기</Text>
          </TouchableOpacity>
        )}
      </ScrollView>

      {renderAlarmPicker()}
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppContent />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  // ── 로딩화면 ──
  loadingContainer: { flex: 1, backgroundColor: '#ffffff', alignItems: 'center', justifyContent: 'center', paddingBottom: 120 },
  loadingBrand: { fontFamily: 'Inter-Light', fontSize: 12, color: '#9e9e9e', letterSpacing: 1.5, position: 'absolute', top: 160 },
  loadingCenter: { alignItems: 'center', gap: 16 },
  loadingIcon: { width: 120, height: 120 },
  loadingTitle: { fontFamily: 'Pretendard-Bold', fontSize: 56, color: '#222222', letterSpacing: -0.5 },
  loadingSubtitle: { fontFamily: 'Pretendard-Regular', fontSize: 16, color: '#9e9e9e', textAlign: 'center', lineHeight: 26, marginTop: 4 },

  // ── 알람 화면 (역간판 컨셉) ──
  alarmScreen: { flex: 1, backgroundColor: '#ffffff', paddingHorizontal: 24, justifyContent: 'space-between' },
  alarmBody: { flex: 1, alignItems: 'stretch', justifyContent: 'center' },
  alarmHeadline: { fontSize: 34, fontWeight: '800', color: '#111111', textAlign: 'center', marginBottom: 28, lineHeight: 42 },
  alarmTestSub: { fontSize: 15, color: '#9e9e9e', textAlign: 'center', marginTop: 22 },

  boardWrap: { width: '100%' },
  board: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: '#ffffff',
    borderWidth: 4, borderRadius: 999, paddingVertical: 16, paddingHorizontal: 16,
  },
  boardBadge: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 },
  boardBadgeText: { color: '#ffffff', fontSize: 26, fontWeight: '800' },
  boardNameBox: { flex: 1, alignItems: 'center', paddingHorizontal: 10 },
  boardName: { fontSize: 46, fontWeight: '800', color: '#111111', letterSpacing: -1, textAlign: 'center' },
  boardSub: { fontSize: 16, fontWeight: '700', textAlign: 'center', marginTop: 16 },
  boardNeighborRow: { flexDirection: 'row', marginTop: 16, paddingHorizontal: 10 },
  boardNeighborSide: { flex: 1 },
  boardNeighbor: { fontSize: 16, color: '#9e9e9e', fontWeight: '600' },
  boardTerminal: { fontSize: 16, color: '#c9c9c9', fontWeight: '600' },
  boardTextRight: { textAlign: 'right' },

  alarmPrimaryBtn: { width: '100%', backgroundColor: '#2196F3', borderRadius: 16, paddingVertical: 18, alignItems: 'center' },
  alarmPrimaryText: { fontSize: 19, fontWeight: '700', color: '#ffffff', textAlign: 'center' },
  alarmPrimarySub: { fontSize: 13, color: 'rgba(255,255,255,0.85)', textAlign: 'center', marginTop: 4 },
  alarmSecondaryBtn: { width: '100%', borderWidth: 2, borderColor: '#2196F3', borderRadius: 16, paddingVertical: 16, alignItems: 'center', marginTop: 10 },
  alarmSecondaryText: { fontSize: 18, fontWeight: '700', color: '#2196F3', textAlign: 'center' },
  alarmSecondarySub: { fontSize: 13, color: '#9e9e9e', textAlign: 'center', marginTop: 4 },
  alarmStopAllBtn: { width: '100%', paddingVertical: 16, alignItems: 'center', marginTop: 4 },
  alarmStopAllText: { fontSize: 19, fontWeight: '700', color: '#E24B4A', textAlign: 'center' },

  container: { flex: 1, backgroundColor: '#F2F4F7', paddingHorizontal: 20, paddingTop: 8 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, marginTop: 8 },
  title: { fontSize: 32, fontWeight: '600', color: '#222', flexShrink: 1, marginBottom: 6, paddingBottom: 4 },
  settingsIcon: { fontSize: 24 },
  subtitle: { fontSize: 14, color: '#888', marginBottom: 16 },

  // ── 설정 섹션 ──
  sectionHeader: { fontSize: 12, fontWeight: '600', color: '#999', marginTop: 20, marginBottom: 8, paddingHorizontal: 4 },
  sectionFooter: { fontSize: 11, color: '#aaa', marginTop: 8, paddingHorizontal: 4, lineHeight: 16 },
  card: { backgroundColor: '#fff', borderRadius: 16, overflow: 'hidden' },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 15, paddingHorizontal: 16, gap: 12 },
  rowLabel: { fontSize: 14, color: '#666' },
  rowValue: { fontSize: 14, color: '#222', fontWeight: '500', flexShrink: 1, textAlign: 'right' },
  rowBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 15, paddingHorizontal: 16 },
  rowBtnText: { fontSize: 14, color: '#2196F3', fontWeight: '500' },

  // ── 알람음 선택 ── (시스템 폰트 확대 대비: 고정 높이 없이 flex로)
  soundRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 16, gap: 12 },
  soundCheck: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: '#DDD', alignItems: 'center', justifyContent: 'center' },
  soundCheckOn: { borderColor: '#2196F3', backgroundColor: '#2196F3' },
  soundCheckMark: { color: '#fff', fontSize: 14, fontWeight: '700', lineHeight: 18 },
  soundTextBox: { flex: 1, flexShrink: 1 },
  soundLabel: { fontSize: 16, color: '#222', fontWeight: '500' },
  soundDesc: { fontSize: 12, color: '#999', marginTop: 2 },
  soundPlayBtn: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#F2F4F7' },
  soundPlayText: { fontSize: 14, color: '#2196F3' },
  rowChevron: { fontSize: 18, color: '#ccc' },
  rowDivider: { height: 0.5, backgroundColor: '#eee', marginLeft: 16 },

  routineCard: { width: '100%', backgroundColor: '#fff', borderRadius: 20, padding: 18, marginBottom: 12, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.06, shadowRadius: 4, elevation: 2 },
  routineCardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 },
  routineLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1, flexWrap: 'wrap' },
  routineLabel: { fontSize: 15, fontWeight: '600', color: '#222', flexShrink: 1 },
  activeTag: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8 },
  activeTagText: { fontSize: 10, fontWeight: '700' },
  moreBtnText: { fontSize: 28, lineHeight: 30, color: '#777', paddingHorizontal: 6 },
  routineDestText: { fontSize: 15, fontWeight: '500', color: '#333' },
  transferText: { fontSize: 12, color: '#aaa', marginBottom: 4 },
  routineEmpty: { fontSize: 13, color: '#bbb' },
  routineRunBtn: { borderRadius: 12, paddingVertical: 13, paddingHorizontal: 10, alignItems: 'center', marginTop: 12 },
  routineRunBtnText: { fontSize: 14, fontWeight: '600', color: '#ffffff', textAlign: 'center' },

  // ── 루틴 목적지 행 ──
  // 바깥(테두리)과 안쪽(내용)을 나눈다. 한 View에 몰면 테두리 색이 변마다 섞인다.
  // 두 행 모두 가로로 9px 들어간 자리에서 내용이 시작한다.
  //  · 일반 행: 여백 9
  //  · 목적지 행: 여백 7.5 + 테두리 1.5 = 9
  // 이렇게 맞추면 음수 여백 없이도 세로줄이 정확히 맞는다.
  // (음수 여백으로 상자를 바깥으로 빼는 방식은 좌우 테두리가 그려지지 않아 접었다)
  plainOuter: { paddingHorizontal: 9, borderBottomWidth: 0.5, borderBottomColor: '#eee' },
  destOuter: {
    paddingHorizontal: 7.5,
    // 변마다 두께를 따로 준다 — 축약형이 다른 스타일과 섞이면 변이 따로 그려진다
    borderTopWidth: 1.5, borderBottomWidth: 1.5, borderLeftWidth: 1.5, borderRightWidth: 1.5,
    borderColor: '#2196F3',
    borderRadius: 10,
  },
  rowInner: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, gap: 8 },
  // 위아래 테두리 1.5px씩 늘어난 만큼 여백을 줄여 행 높이를 24.5px로 맞춘다
  // (순서 변경 드래그가 행 높이로 위치를 계산하므로 높이가 어긋나면 한 칸씩 밀린다)
  rowInnerDest: { paddingVertical: 10.75 },
  routineDestIdx: { fontSize: 13, color: '#aaa', minWidth: 16, textAlign: 'center' },
  routineDestName: { fontSize: 15, color: '#333' },
  // 흐르는 이름이 들어갈 자리 — 목적지 표시와 알람 거리가 자리를 먼저 잡고 남은 폭을 쓴다
  flowBox: { flex: 1, minWidth: 0, overflow: 'hidden' },
  // 카드는 세로 배치라 flex:1을 그대로 쓰면 박스가 위아래로 늘어난다
  flowBoxCard: { flex: 0, alignSelf: 'stretch', marginBottom: 2 },
  flowFade: { position: 'absolute', right: 0, top: 0, bottom: 0, width: 13, flexDirection: 'row' },
  // 마지막 항목 = 목적지. 숫자 자리에 파란 점, 이름 오른쪽에 라벨.
  // 테두리 2px만큼 세로 여백을 줄여서 행 높이를 그대로 유지한다 (순서 변경 드래그가 행 높이로 계산한다)
  destMarkBox: { minWidth: 16, alignItems: 'center' },
  // 흰 속을 남기면 라디오 버튼처럼 읽힌다. 뜻은 옆의 '목적지' 라벨이 지고, 이건 조용한 점이면 된다
  destMark: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#2196F3' },
  destLabel: { fontSize: 11, fontWeight: '600', color: '#2196F3' },

  // ── 축소판 노선줄 ──
  miniTrack: { flexDirection: 'row', alignItems: 'center', position: 'relative', width: 54, height: 14, justifyContent: 'space-between' },
  miniLine: { position: 'absolute', left: 4, right: 4, height: 2, borderRadius: 1, opacity: 0.5 },
  miniDot: { width: 10, height: 10, borderRadius: 5, borderWidth: 2 },
  miniLabel: { fontSize: 11, fontWeight: '600' },

  // 목적지 추가 : 순서 변경 = 4 : 1
  destActionRow: { flexDirection: 'row', alignItems: 'stretch', gap: 8, marginTop: 8 },
  addDestBtn: { flex: 4, borderWidth: 1.5, borderColor: '#2196F3', borderRadius: 12, borderStyle: 'dashed', padding: 14, alignItems: 'center', justifyContent: 'center' },
  addDestBtnText: { fontSize: 14, color: '#2196F3', fontWeight: '600' },
  // 5개가 다 찼을 때 — 홈 화면의 '다른 알람 실행중' 버튼과 같은 톤
  addDestBtnOff: { borderColor: '#E0E0E0', backgroundColor: '#E0E0E0', borderStyle: 'solid' },
  // 순서 변경 : 목적지 추가와 구분되게 무채색. 켜져 있거나 5개가 다 차면 진하게
  reorderBtn: { flex: 1, borderRadius: 12, backgroundColor: '#F2F2F2', paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  reorderBtnStrong: { backgroundColor: '#555' },
  reorderBtnText: { fontSize: 12, color: '#888', fontWeight: '700' },
  reorderHint: { fontSize: 12.5, color: '#aaa', marginBottom: 8 },
  dragHandle: { fontSize: 20, color: '#bbb', paddingHorizontal: 4 },
  // 집어 든 행만 떠오른다 — 나머지는 평소 목록 그대로 둔다
  rowDragging: {
    backgroundColor: '#fff', borderRadius: 12, borderBottomWidth: 0, zIndex: 10, elevation: 6,
    shadowColor: '#000', shadowOpacity: 0.16, shadowRadius: 10, shadowOffset: { width: 0, height: 4 },
  },

  comboCard: { width: '100%', backgroundColor: '#fff', borderRadius: 20, marginBottom: 12, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.06, shadowRadius: 4, elevation: 2, padding: 12, gap: 4 },
  comboBtn: { borderRadius: 12, paddingVertical: 13, paddingHorizontal: 10, alignItems: 'center' },
  comboBtnText: { fontSize: 14, fontWeight: '600', textAlign: 'center' },
  comboTextBtn: { paddingVertical: 11, paddingHorizontal: 8, textAlign: 'center', fontSize: 12, fontWeight: '500' },
  comboDivider: { height: 0.5, backgroundColor: '#F2F4F7' },

  sheetOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.4)' },
  bottomSheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 20, paddingTop: 4 },
  sheetHandleArea: { alignItems: 'center', paddingVertical: 14, marginHorizontal: -20 },
  sheetHandle: { width: 40, height: 5, backgroundColor: '#DDD', borderRadius: 3 },
  sheetTitle: { fontSize: 16, fontWeight: '500', color: '#222', marginBottom: 16, marginTop: 4 },

  // ── 알람역 선택 시트 ──
  pickerHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' },
  pickerStation: { fontSize: 15, color: '#222', fontWeight: '500' },
  pickerGuide: { fontSize: 13, color: '#888', marginBottom: 20 },
  trackWrap: { position: 'relative', marginBottom: 16 },
  trackLine: { position: 'absolute', top: 15, height: 6, borderRadius: 3 },
  trackLeft: { left: '16.6%', right: '50%' },
  trackRight: { left: '50%', right: '16.6%' },
  trackRow: { flexDirection: 'row', justifyContent: 'space-between' },
  nodeSlot: { flex: 1, alignItems: 'center', gap: 8 },
  nodeCircle: { width: 32, height: 32, borderRadius: 16, borderWidth: 4, alignItems: 'center', justifyContent: 'center' },
  nodeCheck: { color: '#fff', fontSize: 15, fontWeight: '800' },
  nodeName: { fontSize: 12, color: '#888', textAlign: 'center' },
  nodeSub: { fontSize: 10, color: '#bbb', marginTop: -4 },
  nodeTerminal: { fontSize: 11, color: '#bbb', textAlign: 'center' },
  pickerTip: { fontSize: 12, color: '#aaa', lineHeight: 18, marginBottom: 4 },
  radiusRow: { flexDirection: 'row', gap: 8, marginBottom: 16 },
  radiusBtn: { flex: 1, paddingVertical: 14, borderRadius: 12, borderWidth: 1.5, borderColor: '#E0E0E0', alignItems: 'center', backgroundColor: '#fff' },
  radiusText: { fontSize: 15, fontWeight: '700', color: '#555' },
  radiusHint: { fontSize: 10, color: '#aaa', marginTop: 2 },
  pickerConfirm: { paddingVertical: 14, textAlign: 'center', fontSize: 14, fontWeight: '600', color: '#2196F3' },
  pickerDelete: { paddingVertical: 14, textAlign: 'center', fontSize: 13, fontWeight: '500', color: '#E24B4A' },

  destRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, borderBottomWidth: 0.5, borderBottomColor: '#f0f0f0' },
  destName: { fontSize: 14, flex: 1, color: '#333' },
  arrivedText: { fontSize: 13, color: '#bbb' },
  distText: { fontSize: 13, fontWeight: '500', color: '#2196F3' },
  sheetBtnGroup: { marginTop: 20, backgroundColor: '#F2F4F7', borderRadius: 16, overflow: 'hidden' },
  sheetCancelBtn: { paddingVertical: 14, textAlign: 'center', fontSize: 13, fontWeight: '500', color: '#E24B4A' },
  sheetCloseBtn: { paddingVertical: 14, textAlign: 'center', fontSize: 13, fontWeight: '500', color: '#aaa' },

  menuOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', alignItems: 'center' },
  menuSheet: { backgroundColor: '#fff', borderRadius: 20, padding: 20, width: '80%' },
  menuTitle: { fontSize: 15, fontWeight: '700', color: '#333', textAlign: 'center', marginBottom: 16 },
  // 알람 확인창 — 소리가 멎은 뒤 무엇을 할지 고르는 창
  decisionSub: { fontSize: 13, color: '#888', textAlign: 'center', marginTop: -8, marginBottom: 14, lineHeight: 19 },
  decisionBtn: { paddingVertical: 15, borderRadius: 12, alignItems: 'center', marginTop: 8 },
  decisionBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  menuItem: { paddingVertical: 14, alignItems: 'center' },
  menuItemText: { fontSize: 16, color: '#333' },
  menuDivider: { height: 0.5, backgroundColor: '#eee' },
  menuCancel: { paddingVertical: 14, alignItems: 'center', marginTop: 4 },
  menuCancelText: { fontSize: 15, color: '#888', fontWeight: '600' },
  renameInput: { borderWidth: 1, borderColor: '#ddd', borderRadius: 10, padding: 12, fontSize: 15, marginTop: 4 },
  renameBtn: { flex: 1, paddingVertical: 12, paddingHorizontal: 8, borderRadius: 10, alignItems: 'center' },

  lineGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginTop: 8, rowGap: 12 },
  lineButton: { paddingVertical: 20, paddingHorizontal: 8, borderRadius: 16, alignItems: 'center', borderWidth: 2.5 },
  lineButtonText: { fontSize: 18, fontWeight: '800', textAlign: 'center' },
  sectionLabel: { width: '100%', fontSize: 13, fontWeight: '600', color: '#888', marginTop: 8, marginBottom: 4 },
  backBtn: { marginBottom: 12, marginTop: 8, alignSelf: 'flex-start' },
  backText: { fontSize: 13, color: '#888' },
  searchBox: { backgroundColor: '#fff', borderRadius: 12, padding: 14, fontSize: 15, marginBottom: 12 },
  // 부역명·옛 이름으로 걸렸을 때 왜 떴는지 알려주는 꼬리표
  stationAlias: { fontSize: 12, color: '#aaa' },
  // 급행 정차역 딱지 — 노선 배지와 같은 모양으로 두어 한 줄로 읽히게 한다
  transferMarks: { flexDirection: 'row', gap: 3 },
  transferMark: { minWidth: 19, height: 19, borderRadius: 9.5, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  transferMarkText: { color: '#fff', fontSize: 10, fontWeight: '700' },
  expressBadge: { backgroundColor: '#E24B4A', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 8 },
  expressBadgeText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  list: { flex: 1 },
  stationRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, borderBottomWidth: 0.5, borderBottomColor: '#eee', gap: 10 },
  lineBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
  lineBadgeText: { fontSize: 11, fontWeight: '600' },
  stationName: { fontSize: 15, color: '#333', flex: 1 },
  listToolbar: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6, rowGap: 6, marginBottom: 8 },
  sortToggle: { padding: 6, borderRadius: 8, borderWidth: 0.5, borderColor: '#ccc' },
  sortBtnText: { fontSize: 12, color: '#888' },

  destinationBox: { width: '100%', backgroundColor: '#fff', borderRadius: 16, padding: 20, marginBottom: 12, marginTop: 12 },
  destinationLabel: { fontSize: 11, color: '#aaa', marginBottom: 6 },
  destinationRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' },
  destinationName: { fontSize: 18, fontWeight: '500', color: '#333', flexShrink: 1 },
  destinationTrackRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  destinationEdit: { fontSize: 12, color: '#2196F3' },

  alarmSoundRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12, paddingHorizontal: 4, flexWrap: 'wrap' },
  alarmSoundLabel: { fontSize: 12, color: '#aaa' },
  alarmSoundName: { fontSize: 12, color: '#2196F3', flexShrink: 1 },

  button: { width: '100%', backgroundColor: '#2196F3', borderRadius: 12, paddingVertical: 16, paddingHorizontal: 10, alignItems: 'center', marginBottom: 10 },
  buttonBack: { width: '100%', padding: 12, alignItems: 'center' },
  buttonBackText: { fontSize: 14, color: '#888' },
  buttonText: { fontSize: 16, fontWeight: '500', color: '#ffffff', textAlign: 'center' },
  versionTextInline: { fontSize: 11, color: '#ccc', textAlign: 'right', marginTop: 8 },
});