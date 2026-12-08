# vix-data

'슬기로운 은퇴생활' 앱이 받아 쓰는 공개 시장 자료 요약. 클라우드 예약 작업이 평일 아침 갱신합니다.

| 파일 | 만드는 스크립트 | 자료 출처 |
|---|---|---|
| `vix.json` | `update.mjs` (+ `vixcalc.cjs`) | CBOE 공식 CSV (VIX·S&P500) |
| `btc.json` | `btc.mjs` (+ `btccalc.cjs`) | blockchain.com 시세, alternative.me 공포·탐욕 지수, 업비트·Yahoo(원화·환율) |
| `quant.json` | `quant.mjs` (+ `quantcalc.cjs`) | 네이버 증권(한국 주식 분기 재무·일별 주가), Yahoo Finance(듀얼 모멘텀 ETF) |
| `gurus.json` | `gurus.mjs` (+ `figi-cache.json`) | SEC EDGAR 13F, OpenFIGI(CUSIP→티커), Yahoo Finance(배당 포함 주가) |

- `vixcalc.cjs`·`btccalc.cjs`·`quantcalc.cjs`는 앱과 같은 파일입니다.
- 공개 시장 자료만 담습니다. 개인 정보 없음. 투자 권유가 아닙니다.
