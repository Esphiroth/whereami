import { Station } from './index';

/**
 * 9호선 — 급행 정차역 16곳에 isExpress를 달아 두었다.
 * 역 목록에서 '급행' 딱지로 보여주는 용도. 알람 로직은 아직 이 값을 쓰지 않는다.
 */

export const Seoul_Line_9: Station[] = [
  { name: '개화', line: '9호선', order: 1, latitude: 37.578591, longitude: 126.797833 },
  { name: '김포공항', line: '9호선', order: 2, latitude: 37.562056, longitude: 126.801633, isExpress: true },
  { name: '공항시장', line: '9호선', order: 3, latitude: 37.563726, longitude: 126.810678 },
  { name: '신방화', line: '9호선', order: 4, latitude: 37.5675, longitude: 126.816667 },
  { name: '마곡나루', line: '9호선', order: 5, latitude: 37.566717, longitude: 126.827607, isExpress: true },
  { name: '양천향교', line: '9호선', order: 6, latitude: 37.568333, longitude: 126.841389 },
  { name: '가양', line: '9호선', order: 7, latitude: 37.561111, longitude: 126.855078, isExpress: true },
  { name: '증미', line: '9호선', order: 8, latitude: 37.55785, longitude: 126.861067 },
  { name: '등촌', line: '9호선', order: 9, latitude: 37.551111, longitude: 126.864722 },
  { name: '염창', line: '9호선', order: 10, latitude: 37.546944, longitude: 126.874722, isExpress: true },
  { name: '신목동', line: '9호선', order: 11, latitude: 37.544167, longitude: 126.883056 },
  { name: '선유도', line: '9호선', order: 12, latitude: 37.537778, longitude: 126.893889 },
  { name: '당산', line: '9호선', order: 13, latitude: 37.533844, longitude: 126.902222, isExpress: true },
  { name: '국회의사당', line: '9호선', order: 14, latitude: 37.528105, longitude: 126.917874 },
  { name: '여의도', line: '9호선', order: 15, latitude: 37.521744, longitude: 126.924167, isExpress: true },
  { name: '샛강', line: '9호선', order: 16, latitude: 37.5173, longitude: 126.9284 },
  { name: '노량진', line: '9호선', order: 17, latitude: 37.513667, longitude: 126.940917, isExpress: true },
  { name: '노들', line: '9호선', order: 18, latitude: 37.512726, longitude: 126.953096 },
  { name: '흑석', line: '9호선', order: 19, latitude: 37.508889, longitude: 126.963611 },
  { name: '동작', line: '9호선', order: 20, latitude: 37.502878, longitude: 126.978278, isExpress: true },
  { name: '구반포', line: '9호선', order: 21, latitude: 37.501389, longitude: 126.987222 },
  { name: '신반포', line: '9호선', order: 22, latitude: 37.503503, longitude: 126.996044 },
  { name: '고속터미널', line: '9호선', order: 23, latitude: 37.505933, longitude: 127.004044, isExpress: true },
  { name: '사평', line: '9호선', order: 24, latitude: 37.504161, longitude: 127.015219 },
  { name: '신논현', line: '9호선', order: 25, latitude: 37.504444, longitude: 127.024417, isExpress: true },
  { name: '언주', line: '9호선', order: 26, latitude: 37.507287, longitude: 127.033868 },
  { name: '선정릉', line: '9호선', order: 27, latitude: 37.51028, longitude: 127.043759, isExpress: true },
  { name: '삼성중앙', line: '9호선', order: 28, latitude: 37.513011, longitude: 127.053282 },
  { name: '봉은사', line: '9호선', order: 29, latitude: 37.514219, longitude: 127.060245, isExpress: true },
  { name: '종합운동장', line: '9호선', order: 30, latitude: 37.511156, longitude: 127.076917, isExpress: true },
  { name: '삼전', line: '9호선', order: 31, latitude: 37.504531, longitude: 127.087211 },
  { name: '석촌고분', line: '9호선', order: 32, latitude: 37.502439, longitude: 127.096611 },
  { name: '석촌', line: '9호선', order: 33, latitude: 37.505078, longitude: 127.106944, isExpress: true },
  { name: '송파나루', line: '9호선', order: 34, latitude: 37.51055, longitude: 127.112451 },
  { name: '한성백제', line: '9호선', order: 35, latitude: 37.516369, longitude: 127.116211 },
  { name: '올림픽공원', line: '9호선', order: 36, latitude: 37.516111, longitude: 127.130333, isExpress: true },
  { name: '둔촌오륜', line: '9호선', order: 37, latitude: 37.519339, longitude: 127.138619 },
  { name: '중앙보훈병원', line: '9호선', order: 38, latitude: 37.528807, longitude: 127.148488, isExpress: true },
];
