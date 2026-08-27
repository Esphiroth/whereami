import { Station } from './index';

/**
 * GTX-A · 수도권 광역급행철도 A노선
 *
 * 국토부 표준데이터에 GTX가 없어서 노선별로 출처가 다르다.
 *   · 대곡/연신내/서울역/수서/성남/구성 — 같은 역사를 쓰는 다른 노선의 표준데이터 좌표
 *   · 운정중앙/킨텍스/동탄 — 표준데이터에 없어 지도 실측 (2026-08-24)
 *
 * 지금은 두 구간이 끊겨 있다 (2026-08 기준).
 *   · 운정중앙 ~ 서울역   2024-12 개통
 *   · 수서 ~ 동탄        2024-03 개통 (구성역은 2024-06)
 * 서울역~수서는 삼성역 공사 지연으로 미개통이라, 배열에서는 이어져 있지만
 * 실제로는 열차가 다니지 않는다. 전 구간이 이어지면 이 주석을 지울 것.
 *
 * 창릉역은 2030년 개통 예정이라 아직 넣지 않았다. 삼성역도 마찬가지(2028 예정).
 */
export const Seoul_Line_GTX_A: Station[] = [
  { name: '운정중앙', line: 'GTX-A', order: 1, latitude: 37.7161534, longitude: 126.7280828, isTerminal: true },
  { name: '킨텍스', line: 'GTX-A', order: 2, latitude: 37.6651997, longitude: 126.7483237 },
  { name: '대곡', line: 'GTX-A', order: 3, latitude: 37.631629, longitude: 126.810225 },
  { name: '연신내', line: 'GTX-A', order: 4, latitude: 37.619295, longitude: 126.920959 },
  { name: '서울역', line: 'GTX-A', order: 5, latitude: 37.55585, longitude: 126.972103, isTerminal: true },
  { name: '수서', line: 'GTX-A', order: 6, latitude: 37.4875, longitude: 127.101924, isTerminal: true },
  { name: '성남', line: 'GTX-A', order: 7, latitude: 37.394709, longitude: 127.11949 },
  { name: '구성', line: 'GTX-A', order: 8, latitude: 37.299013, longitude: 127.105664 },
  { name: '동탄', line: 'GTX-A', order: 9, latitude: 37.2000684, longitude: 127.0954263, isTerminal: true },
];
