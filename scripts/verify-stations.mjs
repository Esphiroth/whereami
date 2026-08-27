#!/usr/bin/env node
/**
 * 역 데이터 검증 — busStations/*.ts 를 읽어 좌표·순서 이상을 찾아낸다.
 *
 *   node scripts/verify-stations.mjs
 *   node scripts/verify-stations.mjs --verbose      # 통과한 검사 항목도 전부 출력
 *
 * 의존성 없음. 노선 데이터를 손댈 때마다 돌려보면 된다.
 *
 * 검사 항목
 *   1. 무결성      order 연속성, 노선 내 역명 중복, 좌표 누락·범위
 *   2. 표준데이터   국토부 표준데이터와 좌표 대조 (scripts/std-reference.json)
 *   3. 인접역 간격  노선 중앙값 대비 지나치게 먼 구간
 *   4. 선형 이탈    앞뒤 역을 잇는 직선에서 크게 벗어난 역 — 좌표 오류의 가장 확실한 신호
 *   5. 환승역      같은 역인데 노선마다 좌표가 크게 다른 경우
 *
 * 3번(간격)에서 지선 이음매는 정상적으로 걸린다. KNOWN_SEAMS 에 적어두면 조용해진다.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = join(ROOT, 'busStations');
const VERBOSE = process.argv.includes('--verbose');

// ── 임계값 ────────────────────────────────────────────────
const STD_WARN_M = 150;      // 표준데이터와 이만큼 벌어지면 확인 대상
const GAP_FACTOR = 4;        // 노선 인접역 간격 중앙값의 몇 배까지 봐줄지
const GAP_FLOOR_M = 6000;    // 그래도 이 아래는 넘어감 (외곽 노선은 원래 멀다)
const DEVIATION_RATIO = 2.2; // 앞뒤 역 직선거리 대비 우회 배수
const DEVIATION_MIN_M = 800; // 우회 절대량 하한
const TRANSFER_WARN_M = 600; // 같은 역명인데 노선 간 좌표가 이만큼 벌어지면 확인

/**
 * 지선·불연속 구간이라 인접역 간격이 원래 먼 곳.
 * 앱이 배열 순서로만 앞뒤 역을 계산하기 때문에 생기는 이음매다.
 * 분기 처리를 제대로 넣으면 이 목록은 사라진다.
 */
const KNOWN_SEAMS = [
  ['2호선', '신설동', '도림천'],        // 성수지선 끝 ↔ 신정지선 시작
  ['2호선', '충정로', '용답'],          // 본선 끝 ↔ 성수지선 시작
  ['5호선', '하남검단산', '둔촌동'],     // 본선 끝 ↔ 마천지선 시작
  ['경춘선', '춘천', '광운대'],          // 광운대는 상봉에서 갈라지는 지선
  ['경의중앙선', '지평', '신촌'],        // 신촌·서울역은 가좌에서 갈라지는 지선
  ['GTX-A', '서울역', '수서'],          // 서울역~수서 미개통 (삼성역 공사)
  ['1호선', '신창', '구일'],            // 경부·장항선 끝 ↔ 경인선 시작
  ['1호선', '인천', '광명'],            // 경인선 끝 ↔ 광명셔틀
  ['1호선', '광명', '서동탄'],           // 광명 ↔ 서동탄지선
];

/** 실제로 역간 거리가 먼 구간 — 좌표 오류가 아니다. */
const LONG_GAPS = [
  ['4호선', '오남', '별내별가람'],       // 진접선은 원래 역간 거리가 길다
  ['신분당선', '청계산입구', '판교'],     // 청계산 터널 구간
  ['1호선', '연천', '전곡'],            // 연천 연장 구간
  ['1호선', '평택', '성환'],            // 경부선 남부
];

/** 표준데이터 쪽이 틀려서 대조에서 빼는 역. 이유를 반드시 남길 것. */
const STD_OVERRIDES = [
  // 표준데이터 좌표가 경북 봉화의 동명이역 값(36.96373, 129.09132)으로 들어가 있다.
  // 앱 값은 2026-08-24 지도 실측.
  ['경의중앙선', '양원'],
  // 표준데이터의 4호선 이촌역 좌표가 실제 역사와 900m 어긋나 있어 경원선 값을 쓴다.
  ['4호선', '이촌'],
];

/** 이름만 같고 실제로는 다른 역 — 환승역 교차검증에서 뺀다. */
const DISTINCT_STATIONS = [
  '양평',   // 5호선(영등포) vs 경의중앙선(양평군)
  '신촌',   // 2호선 신촌 vs 경의중앙선 신촌 — 도보 거리의 별개 역
];

// ── 유틸 ──────────────────────────────────────────────────
const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;
function dist(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const m = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}km` : `${Math.round(v)}m`);

const problems = [];
const report = (check, line, msg) => problems.push({ check, line, msg });

// ── 데이터 읽기 ────────────────────────────────────────────
const STATION_RE =
  /\{\s*name:\s*'([^']+)'\s*,\s*line:\s*'([^']+)'\s*,\s*order:\s*(\d+)\s*,\s*latitude:\s*(-?[\d.]+)\s*,\s*longitude:\s*(-?[\d.]+)([^}]*)\}/g;

function loadLines() {
  const files = readdirSync(DATA_DIR).filter((f) => /^Seoul_Line_.*\.ts$/.test(f));
  const lines = new Map();
  for (const file of files) {
    const src = readFileSync(join(DATA_DIR, file), 'utf8');
    const stations = [];
    for (const mt of src.matchAll(STATION_RE)) {
      stations.push({
        name: mt[1], line: mt[2], order: Number(mt[3]),
        lat: Number(mt[4]), lon: Number(mt[5]),
        flags: mt[6], file,
      });
    }
    if (!stations.length) { report('무결성', file, '역을 하나도 읽지 못했다 — 파일 형식이 바뀌었는지 확인'); continue; }
    lines.set(file.replace(/\.ts$/, ''), stations);
  }
  return lines;
}

// ── 1. 무결성 ─────────────────────────────────────────────
function checkIntegrity(lines) {
  for (const [key, sts] of lines) {
    const label = sts[0].line;
    sts.forEach((s, i) => {
      if (s.order !== i + 1) report('무결성', label, `${s.name} — order가 ${s.order}인데 배열 위치는 ${i + 1}번째`);
      if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) report('무결성', label, `${s.name} — 좌표 없음`);
      if (s.lat < 33 || s.lat > 39 || s.lon < 124 || s.lon > 132) report('무결성', label, `${s.name} — 좌표가 한국 밖 (${s.lat}, ${s.lon})`);
      if (s.line !== label) report('무결성', label, `${s.name} — line 값이 '${s.line}'로 파일 안에서 섞여 있음`);
    });
    const seen = new Set();
    for (const s of sts) {
      if (seen.has(s.name)) report('무결성', label, `${s.name} — 같은 노선에 두 번 나옴`);
      seen.add(s.name);
    }
    if (VERBOSE) console.log(`  · ${label} ${sts.length}개 역 읽음 (${key}.ts)`);
  }
}

// ── 2. 표준데이터 대조 ─────────────────────────────────────
function checkAgainstStandard(lines) {
  let ref;
  try {
    ref = JSON.parse(readFileSync(join(ROOT, 'scripts', 'std-reference.json'), 'utf8'));
  } catch {
    console.log('  (scripts/std-reference.json 이 없어 표준데이터 대조는 건너뜀)');
    return;
  }
  const byName = new Map();
  for (const s of ref.stations) {
    if (!byName.has(s.name)) byName.set(s.name, []);
    byName.get(s.name).push(s);
  }
  let checked = 0, unmatched = 0;
  for (const [, sts] of lines) {
    for (const s of sts) {
      if (STD_OVERRIDES.some(([l, n]) => l === s.line && n === s.name)) continue;
      const cands = byName.get(s.name);
      if (!cands) { unmatched++; continue; }
      checked++;
      // 가장 가까운 표준데이터 항목과 비교 — 노선마다 승강장 위치가 다를 수 있으므로
      let best = Infinity, bestLine = '';
      for (const c of cands) {
        const d = dist(s, c);
        if (d < best) { best = d; bestLine = c.line; }
      }
      if (best > STD_WARN_M) {
        report('표준데이터', s.line, `${s.name} — 표준데이터(${bestLine})와 ${m(best)} 차이`);
      }
    }
  }
  if (VERBOSE) console.log(`  · ${checked}개 역 대조, ${unmatched}개는 표준데이터에 없음 (GTX-A 등)`);
}

// ── 3. 인접역 간격 ────────────────────────────────────────
const inPairList = (list, line, a, b) =>
  list.some(([l, x, y]) => l === line && ((x === a && y === b) || (x === b && y === a)));
const isSeam = (line, a, b) => inPairList(KNOWN_SEAMS, line, a, b);
const isLongGap = (line, a, b) => inPairList(LONG_GAPS, line, a, b);

function checkGaps(lines) {
  for (const [, sts] of lines) {
    if (sts.length < 4) continue;
    const label = sts[0].line;
    const gaps = sts.slice(1).map((s, i) => ({ d: dist(sts[i], s), a: sts[i].name, b: s.name }));
    const sorted = [...gaps].map((g) => g.d).sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)];
    const limit = Math.max(median * GAP_FACTOR, GAP_FLOOR_M);
    for (const g of gaps) {
      if (g.d > limit && !isSeam(label, g.a, g.b) && !isLongGap(label, g.a, g.b)) {
        report('인접역 간격', label, `${g.a} ↔ ${g.b} — ${m(g.d)} (이 노선 중앙값 ${m(median)})`);
      }
    }
  }
}

// ── 4. 선형 이탈 ──────────────────────────────────────────
function checkDeviation(lines) {
  for (const [, sts] of lines) {
    const label = sts[0].line;
    for (let i = 1; i < sts.length - 1; i++) {
      const [a, b, c] = [sts[i - 1], sts[i], sts[i + 1]];
      if (isSeam(label, a.name, b.name) || isSeam(label, b.name, c.name)) continue;
      const straight = dist(a, c);
      const detour = dist(a, b) + dist(b, c);
      if (straight > 50 && detour / straight > DEVIATION_RATIO && detour - straight > DEVIATION_MIN_M) {
        report('선형 이탈', label,
          `${a.name} → ${b.name} → ${c.name} — 우회 ${(detour / straight).toFixed(1)}배 (+${m(detour - straight)}). 가운데 역 좌표를 의심할 것`);
      }
    }
  }
}

// ── 5. 환승역 교차검증 ─────────────────────────────────────
function checkTransfers(lines) {
  const byName = new Map();
  for (const [, sts] of lines) {
    for (const s of sts) {
      if (!byName.has(s.name)) byName.set(s.name, []);
      byName.get(s.name).push(s);
    }
  }
  for (const [name, group] of [...byName].sort()) {
    if (group.length < 2 || DISTINCT_STATIONS.includes(name)) continue;
    let worst = 0, pair = null;
    for (let i = 0; i < group.length; i++)
      for (let j = i + 1; j < group.length; j++) {
        const d = dist(group[i], group[j]);
        if (d > worst) { worst = d; pair = [group[i].line, group[j].line]; }
      }
    if (worst > TRANSFER_WARN_M) {
      report('환승역', pair.join(' / '),
        `${name} — 노선 간 ${m(worst)} 차이. 동명이역이면 정상, 아니면 한쪽 좌표가 틀린 것`);
    }
  }
}

// ── 실행 ──────────────────────────────────────────────────
console.log('역 데이터 검증\n');
const lines = loadLines();
console.log(`${lines.size}개 노선 / ${[...lines.values()].reduce((n, s) => n + s.length, 0)}개 역\n`);

for (const [title, fn] of [
  ['1. 무결성', checkIntegrity],
  ['2. 표준데이터 대조', checkAgainstStandard],
  ['3. 인접역 간격', checkGaps],
  ['4. 선형 이탈', checkDeviation],
  ['5. 환승역 교차검증', checkTransfers],
]) {
  const before = problems.length;
  console.log(title);
  fn(lines);
  const found = problems.slice(before);
  if (!found.length) console.log('  이상 없음');
  else for (const p of found) console.log(`  [${p.line}] ${p.msg}`);
  console.log('');
}

if (problems.length) {
  console.log(`총 ${problems.length}건 확인 필요.`);
  console.log('동명이역이거나 의도한 지선 이음매라면 KNOWN_SEAMS 또는 임계값을 조정할 것.');
  process.exit(1);
}
console.log('전부 통과.');
