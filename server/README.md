# Sky Blade 같이 하기 중계 서버

두 사람의 게임을 이어 주는 작은 서버입니다. Cloudflare의 무료 요금제(Workers + Durable Objects)에서 돕니다.
게임 내용은 모르고, 한 사람이 보낸 것을 다른 사람에게 그대로 넘기기만 합니다. 저장하는 것은 방 코드와 마지막으로 쓴 시각뿐이고,
30일 동안 아무도 쓰지 않은 방은 지웁니다. 비밀 값(비밀번호, 키)은 없습니다.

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

- 컴퓨터에서 돌리는 Godot 게임은 `Origin: http://localhost`를 붙여 잇습니다.
- 웹 버전을 `http://localhost:8060/?coop_server=ws://127.0.0.1:8787`로 열면 이 서버에 이어집니다(localhost에서 열 때만 주소를 바꿀 수 있습니다).
