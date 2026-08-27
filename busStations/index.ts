// ── 역/정류장 타입 ──
export type Station = {
  name: string;
  line: string;
  latitude: number;
  longitude: number;
  order: number;
  /** 버스 정류장 전용 — 이 값보다 작은 반경은 선택할 수 없음 */
  minRadius?: number;
  /** 종점역 (예: 오이도, 까치산). 지정하지 않으면 order 기준으로 자동 판정 */
  isTerminal?: boolean;
  /** 분기역 (예: 성수, 군자). 현재는 표시만 하고 로직은 추후 */
  isBranch?: boolean;
};

export { Seoul_Line_1 } from './Seoul_Line_1';
export { Seoul_Line_2 } from './Seoul_Line_2';
export { Seoul_Line_3 } from './Seoul_Line_3';
export { Seoul_Line_4 } from './Seoul_Line_4';
export { Seoul_Line_5 } from './Seoul_Line_5';
export { Seoul_Line_6 } from './Seoul_Line_6';
export { Seoul_Line_7 } from './Seoul_Line_7';
export { Seoul_Line_8 } from './Seoul_Line_8';
export { Seoul_Line_9 } from './Seoul_Line_9';
export { Seoul_Line_GTX_A } from './Seoul_Line_GTX_A';
export { Seoul_Line_SuinBundang } from './Seoul_Line_SuinBundang';
export { Seoul_Line_ShinBundang } from './Seoul_Line_ShinBundang';
export { Seoul_Line_Gyeongchun } from './Seoul_Line_Gyeongchun';
export { Seoul_Line_GyeonguiJungang } from './Seoul_Line_GyeonguiJungang';
export { Seoul_Bus_1000_Goyang } from './Seoul_Bus_1000_Goyang';
export { Seoul_Bus_3102 } from './Seoul_Bus_3102';
export { Seoul_Bus_7770 } from './Seoul_Bus_7770';
export { Seoul_Bus_9401 } from './Seoul_Bus_9401';

import { Seoul_Line_1 } from './Seoul_Line_1';
import { Seoul_Line_2 } from './Seoul_Line_2';
import { Seoul_Line_3 } from './Seoul_Line_3';
import { Seoul_Line_4 } from './Seoul_Line_4';
import { Seoul_Line_5 } from './Seoul_Line_5';
import { Seoul_Line_6 } from './Seoul_Line_6';
import { Seoul_Line_7 } from './Seoul_Line_7';
import { Seoul_Line_8 } from './Seoul_Line_8';
import { Seoul_Line_9 } from './Seoul_Line_9';
import { Seoul_Line_GTX_A } from './Seoul_Line_GTX_A';
import { Seoul_Line_SuinBundang } from './Seoul_Line_SuinBundang';
import { Seoul_Line_ShinBundang } from './Seoul_Line_ShinBundang';
import { Seoul_Line_Gyeongchun } from './Seoul_Line_Gyeongchun';
import { Seoul_Line_GyeonguiJungang } from './Seoul_Line_GyeonguiJungang';
import { Seoul_Bus_1000_Goyang } from './Seoul_Bus_1000_Goyang';
import { Seoul_Bus_3102 } from './Seoul_Bus_3102';
import { Seoul_Bus_7770 } from './Seoul_Bus_7770';
import { Seoul_Bus_9401 } from './Seoul_Bus_9401';

export const stations: Station[] = [
  ...Seoul_Line_1,
  ...Seoul_Line_2,
  ...Seoul_Line_3,
  ...Seoul_Line_4,
  ...Seoul_Line_5,
  ...Seoul_Line_6,
  ...Seoul_Line_7,
  ...Seoul_Line_8,
  ...Seoul_Line_9,
  ...Seoul_Line_GTX_A,
  ...Seoul_Line_SuinBundang,
  ...Seoul_Line_ShinBundang,
  ...Seoul_Line_Gyeongchun,
  ...Seoul_Line_GyeonguiJungang,
  ...Seoul_Bus_1000_Goyang,
  ...Seoul_Bus_3102,
  ...Seoul_Bus_7770,
  ...Seoul_Bus_9401,
];