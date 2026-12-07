# vix-data

CBOE 공식 자료(VIX·S&P500 일별 종가)로 계산한 VIX 구간·과거 성적 요약(`vix.json`).
클라우드 예약 작업이 매일 아침 `node update.mjs`를 실행해 갱신합니다.

- `vixcalc.cjs` — 계산 엔진 (앱과 같은 파일)
- `update.mjs` — 자료 받기 → `vix.json` 저장 → 구간이 바뀌면 알림
- 공개 시장 자료만 담습니다. 개인 정보 없음. 투자 권유가 아닙니다.
