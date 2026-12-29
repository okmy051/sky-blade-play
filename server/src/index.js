// Sky Blade 같이 하기 중계 서버(Cloudflare Worker + Durable Object)
//
// 두 사람의 게임을 WebSocket으로 이어 주기만 합니다. 게임 내용은 모르고, 아무것도 저장하지 않습니다
// (방 코드가 있다는 것과 마지막으로 쓴 시각만). 설계는 게임 저장소의 docs/dev/COOP.md 4장에 있고,
// 컴퓨터에서 시험할 때 쓰는 tools/coop_relay.js와 같은 규칙으로 돕니다.
//
// - 방 만들기: GET /room?create=1&id=<기기 번호>&v=<프로토콜>  → {"t":"room","code":"ABC234","n":1}
// - 들어가기:  GET /room?code=<방 코드>&id=...&v=...            → {"t":"room",...} 또는 {"t":"error","why":"missing"|"full"|"bad"|"origin"}
// - 두 사람이 다 오면 둘에게 {"t":"peer","on":true}, 한 사람이 나가면 남은 사람에게 {"t":"peer","on":false}
// - 같은 기기 번호로 다시 들어오면(아이폰에서 다른 앱에 다녀옴) 옛 연결에 {"t":"error","why":"replaced"}를 보내고 닫은 뒤 바꿔 끼웁니다.
// - 글 {"t":"time","c":<보낸 사람의 ms>} → {"t":"time","c":..,"s":<서버 ms>}(시각 맞추기). 다른 글은 버립니다.
// - 바이너리는 내용을 보지 않고 상대에게 그대로 넘깁니다. 한 개 64,000바이트까지, 1초에 평균 30개(한꺼번에 60개)까지.
// - 허용한 주소(ALLOWED_ORIGINS, 게임 페이지)에서 온 브라우저 연결만 받습니다.
import { DurableObject } from "cloudflare:workers";

const CODE_CHARS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LEN = 6;
const MAX_MESSAGE = 64000;
const RATE_PER_SEC = 30;
const RATE_BURST = 60;
const ROOM_DAYS = 30;
const DAY_MS = 86400000;
// 방을 둘 곳(한국에서 가까운 곳). 처음 만들 때만 쓰입니다.
const LOCATION = "apac-ne";

const isCode = (s) => typeof s === "string" && s.length === CODE_LEN && [...s].every((c) => CODE_CHARS.includes(c));
const isId = (s) => typeof s === "string" && s.length >= 8 && s.length <= 32 && [...s].every((c) => CODE_CHARS.includes(c));

function newCode() {
  const bytes = new Uint8Array(CODE_LEN);
  crypto.getRandomValues(bytes);
  let code = "";
  for (const b of bytes) code += CODE_CHARS[b % CODE_CHARS.length];
  return code;
}

function allowedOrigins(env) {
  return String(env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

// WebSocket을 받은 뒤 까닭을 알려 주고 닫습니다(브라우저는 연결 전의 HTTP 오류 내용을 게임에 주지 않으므로).
function refuse(why) {
  const pair = new WebSocketPair();
  const [client, server] = Object.values(pair);
  server.accept();
  server.send(JSON.stringify({ t: "error", why }));
  server.close(4000, why);
  return new Response(null, { status: 101, webSocket: client });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");
    if (url.pathname !== "/room") return new Response("Sky Blade 같이 하기 중계 서버입니다.", { status: 404 });
    if ((request.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
      return new Response("WebSocket으로 이어 주세요.", { status: 426 });
    }
    const origins = allowedOrigins(env);
    if (origins.length > 0 && !origins.includes(request.headers.get("Origin") || "")) return refuse("origin");
    const id = url.searchParams.get("id");
    const create = url.searchParams.get("create") === "1";
    const code = url.searchParams.get("code");
    if (!isId(id) || (!create && !isCode(code))) return refuse("bad");
    if (!create) return roomStub(env, code).fetch(withRoom(request, code, false));
    // 쓰지 않는 코드가 나올 때까지 몇 번 해 봅니다(방이 이미 있으면 409).
    for (let n = 0; n < 8; n++) {
      const fresh = newCode();
      const res = await roomStub(env, fresh).fetch(withRoom(request, fresh, true));
      if (res.status !== 409) return res;
    }
    return refuse("bad");
  },
};

function roomStub(env, code) {
  return env.ROOMS.get(env.ROOMS.idFromName(code), { locationHint: LOCATION });
}

function withRoom(request, code, create) {
  const headers = new Headers(request.headers);
  headers.set("X-Room-Code", code);
  headers.set("X-Room-Create", create ? "1" : "0");
  return new Request(request.url, { headers, method: "GET" });
}

// 방 하나. 연결은 WebSocket 절전 방식(acceptWebSocket)으로 받아서, 아무도 말하지 않는 동안에는 메모리에 머물지 않습니다.
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.buckets = new Map(); // 연결 → { tokens, last } (절전에서 깨어나면 새로 시작해도 괜찮음)
  }

  async fetch(request) {
    const url = new URL(request.url);
    const code = request.headers.get("X-Room-Code");
    const create = request.headers.get("X-Room-Create") === "1";
    const id = url.searchParams.get("id");
    const now = Date.now();
    const used = await this.ctx.storage.get("used");
    const alive = typeof used === "number" && now - used < ROOM_DAYS * DAY_MS;
    if (create) {
      if (alive || this.members().length > 0) return new Response("taken", { status: 409 });
    } else if (!alive) {
      return refuse("missing");
    }
    const members = this.members();
    const old = members.find((ws) => this.info(ws).id === id);
    if (!old && members.length >= 2) return refuse("full");

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id, gone: false });
    if (old) {
      // 같은 기기가 다시 들어왔습니다. 옛 연결은 닫고, 남은 사람에게는 나갔다 들어온 것으로 알립니다.
      old.serializeAttachment({ ...this.info(old), gone: true });
      this.sendJson(old, { t: "error", why: "replaced" });
      try { old.close(4001, "replaced"); } catch {}
      for (const ws of this.members()) if (ws !== server) this.sendJson(ws, { t: "peer", on: false });
    }
    await this.ctx.storage.put("used", now);
    // 쓰지 않는 방을 지울 때를 잡아 둡니다. 안 되더라도(요금제 등) 연결은 그대로 받습니다.
    try { await this.ctx.storage.setAlarm(now + ROOM_DAYS * DAY_MS + 60000); } catch {}
    const list = this.members();
    this.sendJson(server, { t: "room", code, n: list.length });
    if (list.length === 2) for (const ws of list) this.sendJson(ws, { t: "peer", on: true });
    return new Response(null, { status: 101, webSocket: client });
  }

  // 방에 들어와 있는 연결(바꿔 끼워 닫는 중인 옛 연결은 뺌)
  members() {
    return this.ctx.getWebSockets().filter((ws) => !this.info(ws).gone && ws.readyState === WebSocket.OPEN);
  }

  info(ws) {
    try { return ws.deserializeAttachment() || {}; } catch { return {}; }
  }

  sendJson(ws, obj) {
    try { ws.send(JSON.stringify(obj)); } catch {}
  }

  // 1초에 RATE_PER_SEC개씩 채워지는 통(한꺼번에 RATE_BURST개까지)
  allowed(ws) {
    const now = Date.now();
    const b = this.buckets.get(ws) || { tokens: RATE_BURST, last: now };
    b.tokens = Math.min(RATE_BURST, b.tokens + ((now - b.last) / 1000) * RATE_PER_SEC);
    b.last = now;
    this.buckets.set(ws, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  async webSocketMessage(ws, message) {
    if (this.info(ws).gone) return;
    if (!this.allowed(ws)) {
      this.sendJson(ws, { t: "error", why: "rate" });
      try { ws.close(4008, "rate"); } catch {}
      return;
    }
    if (typeof message === "string") {
      if (message.length > 2000) return;
      let msg;
      try { msg = JSON.parse(message); } catch { return; }
      if (msg && msg.t === "time" && typeof msg.c === "number") this.sendJson(ws, { t: "time", c: msg.c, s: Date.now() });
      return;
    }
    if (message.byteLength > MAX_MESSAGE) {
      try { ws.close(1009, "too big"); } catch {}
      return;
    }
    for (const other of this.members()) {
      if (other !== ws) {
        try { other.send(message); } catch {}
      }
    }
  }

  async webSocketClose(ws, code, reason) {
    this.left(ws);
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code, reason); } catch {}
  }

  async webSocketError(ws) {
    this.left(ws);
  }

  left(ws) {
    this.buckets.delete(ws);
    const info = this.info(ws);
    if (info.gone) return; // 바꿔 끼운 옛 연결: 남은 사람에게는 이미 알렸습니다.
    try { ws.serializeAttachment({ ...info, gone: true }); } catch {}
    for (const other of this.members()) if (other !== ws) this.sendJson(other, { t: "peer", on: false });
  }

  // 30일 동안 아무도 쓰지 않은 방은 지웁니다(코드를 기억해 둔 두 사람이 다시 쓰면 그때마다 늘어남).
  async alarm() {
    const used = await this.ctx.storage.get("used");
    if (this.members().length === 0 && (typeof used !== "number" || Date.now() - used >= ROOM_DAYS * DAY_MS)) {
      await this.ctx.storage.deleteAll();
    }
  }
}
