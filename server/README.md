# Sky Blade 같이 하기 중계 서버

두 사람의 게임을 이어 주는 작은 서버입니다. Cloudflare의 무료 요금제(Workers + Durable Objects)에서 돕니다.
게임 내용은 모르고, 한 사람이 보낸 것을 다른 사람에게 그대로 넘기기만 합니다. 저장하는 것은 방 코드와 마지막으로 쓴 시각뿐이고,
30일 동안 아무도 쓰지 않은 방은 지웁니다. 비밀 값은 빠른 중계(TURN)를 켤 때 넣는 두 개뿐이고, 넣지 않아도 서버는 그대로 돕니다(아래 "빠른 중계 켜기").

## 올리기 (처음 한 번)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/okmy051/sky-blade-play/tree/main/server)

1. 위 버튼을 누릅니다. Cloudflare 계정이 없으면 무료로 만듭니다(카드 등록은 필요 없습니다).
2. GitHub 계정을 이으라고 하면 잇습니다. Cloudflare가 이 폴더를 복사한 저장소를 내 GitHub에 하나 만들고, 그 저장소에서 서버를 올립니다.
3. 설정 화면에서 `ALLOWED_ORIGINS`가 게임 주소(`https://okmy051.github.io`)인지 확인합니다. 이 주소에서 연 게임만 서버에 이어집니다.
4. [Deploy]를 누르고 1~2분 기다리면 서버 주소가 나옵니다. 예: `https://sky-blade-coop.<내 계정 이름>.workers.dev`
5. 브라우저에서 `<서버 주소>/health`를 열어 `ok`가 보이면 된 것입니다.
6. 게임 저장소의 `project.godot` 맨 끝 `[coop]` 절의 `server_url`에 이 주소를 적고 웹 버전을 다시 만들어 올립니다.
   비어 있으면 게임의 [같이 하기] 창에 "아직 준비 중"이라고 보입니다.

```
[coop]

server_url="https://sky-blade-coop.<내 계정 이름>.workers.dev"
```

명령으로 올릴 수도 있습니다: 이 폴더에서 `npm install` 뒤 `npx wrangler login`, `npx wrangler deploy`

## 빠른 중계(TURN) 켜기 (선택, 휴대폰에서 할 수 있음)

게임은 두 휴대폰을 바로 이으려고 합니다(직접 연결, 0.05초 안팎). 휴대폰 망끼리는 통신사 사정으로 바로 닿지 못할 때가 있고, 그때는 이 서버를 거쳐 함께 합니다(0.1초 넘게 늦음).
Cloudflare의 빠른 중계(Realtime TURN)를 켜 두면 그런 망에서도 그 중계를 거쳐 직접 연결과 비슷하게 빠르게 이어집니다.
Cloudflare의 안내로는 매달 1,000 GB까지 무료이고, 두 사람이 이 중계를 거쳐 한 시간 하면 많아야 0.1 GB쯤 씁니다.

비밀 값 두 개(키 ID와 키의 비밀)를 Cloudflare 화면에만 넣습니다. **이 저장소, 게임 설정, 채팅에는 적지 않습니다.**

1. 휴대폰 브라우저로 `https://dash.cloudflare.com`에 로그인합니다(서버를 올린 계정).
2. 메뉴(휴대폰에서는 왼쪽 위의 줄 세 개 단추)에서 **Realtime** > **TURN Server**로 갑니다.
3. TURN 키를 하나 만듭니다(Create). 이름은 아무것이나 됩니다(예: `sky-blade`).
4. 만들고 나면 **키 ID**와 **비밀(secret, `k1`로 시작하는 긴 글)** 두 값이 보입니다. 비밀은 이때 한 번만 보이므로 화면을 닫지 말고 다음 단계로 갑니다.
   놓쳤으면 그 키를 지우고 새로 만들면 됩니다.
5. 새 탭에서 메뉴의 **Workers & Pages**로 가서 목록의 `sky-blade-coop`을 누르고 **Settings**를 누릅니다.
6. **Variables and Secrets**의 **Add**를 누릅니다.
   - Type: **Secret**(꼭 Secret으로 합니다. 글(Text)로 넣으면 보이고, GitHub에서 다시 올릴 때 지워질 수 있습니다)
   - Variable name: `TURN_KEY_ID`, Value: 4번의 키 ID
7. **Add variable**을 눌러 하나 더 넣습니다.
   - Type: **Secret**, Variable name: `TURN_KEY_API_TOKEN`, Value: 4번의 비밀 전체(`k1`부터 끝까지)
8. **Deploy**를 누릅니다. 이름은 대문자와 밑줄까지 위와 똑같아야 합니다.

확인: 두 사람이 같은 방에 들어가면 [같이 하기] 창의 방 코드 아래 글의 첫 말이 길을 알려 줍니다.

| 첫 말 | 뜻 |
|---|---|
| 직접 연결 | 두 휴대폰이 바로 이어짐(가장 빠름) |
| 빠른 중계(TURN) | 바로는 막혀서 빠른 중계를 거침(켠 것이 쓰이는 중) |
| 서버 거쳐 연결(직접 연결 막힘) | 바로는 막혔고 빠른 중계 자격이 없음(비밀 값이 없거나 이 서버가 옛 판) |
| 서버 거쳐 연결(직접 연결과 빠른 중계 모두 막힘) | 빠른 중계까지 해 봤지만 닿지 못함 |
| 서버 거쳐 연결(직접 연결 잇는 중) | 방에 막 들어와서 바로 잇는 중(몇 초 뒤 바뀜) |
| 서버 거쳐 연결(상대 게임이 옛 판) | 상대가 예전 판 게임이라 바로 잇기를 모름(상대가 게임을 새로 고치면 됨) |

- 이 기능은 이 판의 서버 코드(`src/index.js`에 `TURN_KEY_ID`가 있는 판)를 올린 뒤에 쓰입니다. 옛 서버 코드에 비밀 값만 넣어도 문제는 없고, 아무 일도 일어나지 않습니다.
- 서버는 방에 들어온 사람(게임 주소 `ALLOWED_ORIGINS`에서 연 게임)이 물을 때만 12시간짜리 자격을 만들어 줍니다. 같은 방에서는 11시간 동안 만든 것을 다시 쓰고,
  한 연결에는 1분에 한 번만 답합니다. 비밀 값 자체는 게임에 보내지 않습니다.
- 다만 주소 검사는 브라우저만 지키므로, 마음먹은 사람이 프로그램으로 방을 만들어 자격을 받아 갈 수는 있습니다. 가끔 **Realtime** > **TURN Server**에서 쓴 양을 보고,
  이상하게 많으면 그 키를 지웁니다. 키를 지우면 서버가 자격을 만들지 못하고, 게임은 오류 없이 예전처럼 직접 연결 아니면 서버 거쳐 연결로 합니다.
- 끄려면 6번 화면에서 두 비밀 값을 지우고 **Deploy**를 누릅니다.

## 무료 요금제 안에서 쓰는 양

| 한도(하루) | 두 사람이 같이 할 때 |
|---|---|
| 요청 100,000개(받은 메시지 20개가 요청 1개) | 둘이 합쳐 1초에 40개쯤 보내므로 하루 14시간쯤 |
| Durable Object 실행 13,000 GB-s | 방 하나가 깨어 있는 동안 1초에 0.128 GB-s, 하루 28시간쯤 |

한도를 넘기면 그날은 연결이 되지 않고(돈은 나가지 않음), 다음 날 다시 됩니다. 게임은 혼자 하기로 그대로 할 수 있습니다.

## 서버가 하는 일

- `GET /room?create=1&id=<기기 번호>&v=<버전>`(WebSocket): 새 방을 만들고 `{"t":"room","code":"ABC234","n":1}`을 보냅니다. 코드는 헷갈리는 글자(0, O, 1, I, L)를 뺀 6글자입니다.
- `GET /room?code=<방 코드>&id=...&v=...`: 그 방에 들어갑니다. 두 사람이 다 오면 둘에게 `{"t":"peer","on":true}`를 보냅니다.
- 거절할 때는 `{"t":"error","why":"..."}`를 보내고 닫습니다. `missing`(없는 방), `full`(이미 두 사람), `bad`(틀린 값), `origin`(허용하지 않은 주소), `rate`(너무 많이 보냄), `replaced`(같은 기기 번호가 다시 들어와서 옛 연결을 닫음)
- 글 `{"t":"time","c":<ms>}`에는 서버 시각을 붙여 돌려줍니다(두 게임의 시계 맞추기). 바이너리는 내용을 보지 않고 상대에게 넘깁니다.
- 글 `{"t":"ice"}`에는 `{"t":"ice","servers":[...],"why":"ok"}`(빠른 중계 자격, 위 "빠른 중계 켜기")로 답합니다. 비밀 값이 없으면 `servers`가 빈 채로 `"why":"none"`,
  Cloudflare에서 만들지 못하면 `"why":"error"`입니다. 한 연결에 1분에 한 번만 답하고, 그 밖의 글은 버립니다. 이 글을 모르는 옛 서버는 답하지 않으므로 게임은 2.5초 기다린 뒤 STUN만 씁니다.
- 메시지 하나는 64,000바이트까지, 한 사람이 1초에 평균 30개(한꺼번에 60개)까지 보낼 수 있습니다.
- 방은 가까운 곳(apac-ne, 동북아시아)에 만듭니다.

같은 규칙을 컴퓨터에서 돌리는 `tools/coop_relay.js`(게임 저장소)가 있어서, 게임 쪽 시험은 그것으로 합니다.

## 컴퓨터에서 돌려 보기

```bash
npm install
npx wrangler dev --ip 127.0.0.1 --port 8787 --var "ALLOWED_ORIGINS:http://localhost,http://localhost:8060"
# 다른 창에서(게임 저장소 맨 위 폴더)
node tests/coop/server_check.mjs ws://127.0.0.1:8787
GODOT=<Godot 실행 파일> python3 tests/coop/run.py --server ws://127.0.0.1:8787 --delay 0
```

빠른 중계 자격 만들기는 Cloudflare 대신 이 컴퓨터의 흉내 서버로 시험합니다(가짜 비밀 값, 진짜 비밀 값은 쓰지 않음).

```bash
npx wrangler dev --ip 127.0.0.1 --port 8787 --var "ALLOWED_ORIGINS:http://localhost,http://localhost:8060" \
  --var "TURN_KEY_ID:key-test" --var "TURN_KEY_API_TOKEN:token-test" --var "TURN_API_URL:http://127.0.0.1:8799/"
# 다른 창에서(게임 저장소 맨 위 폴더). 이 스크립트가 127.0.0.1:8799에 흉내 서버를 띄웁니다.
node tests/coop/server_check.mjs ws://127.0.0.1:8787 --mock-turn 8799
```

`TURN_API_URL`은 `http://127.0.0.1`이나 `http://localhost`로 시작할 때만 쓰이고, 그 밖의 값은 무시합니다(올린 서버에는 넣지 않습니다).

- 컴퓨터에서 돌리는 Godot 게임은 `Origin: http://localhost`를 붙여 잇습니다.
- 웹 버전을 `http://localhost:8060/?coop_server=ws://127.0.0.1:8787`로 열면 이 서버에 이어집니다(localhost에서 열 때만 주소를 바꿀 수 있습니다).
