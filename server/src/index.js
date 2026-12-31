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
// - 글 {"t":"ice"} → {"t":"ice","servers":[...],"why":"ok"|"none"|"error"}: 두 휴대폰을 바로 잇지 못할 때 쓰는 빠른 중계(Cloudflare Realtime TURN)의
//   12시간짜리 자격. Worker 비밀값 TURN_KEY_ID와 TURN_KEY_API_TOKEN이 둘 다 있을 때만 만들고, 없으면 servers가 빈 채로 답합니다("none").
//   방에 들어와 있는 연결(허용한 주소에서 온)에만 답하고, 한 연결에 1분에 한 번만 답합니다. 비밀값은 게임에 보내지 않습니다.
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
// 빠른 중계(TURN) 자격이 쓰이는 시간(초)과, 같은 방에서 만든 자격을 다시 내주는 동안(ms, 끝나기 1시간 전까지)
const ICE_TTL = 43200;
const ICE_REUSE_MS = (ICE_TTL - 3600) * 1000;
const ICE_ASK_GAP_MS = 60000;
const TURN_API = "https://rtc.live.cloudflare.com/v1/turn/keys/";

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

// Cloudflare가 준 iceServers에서 모양이 맞는 것만 남깁니다(주소는 stun:, turn:, turns:로 시작하는 글만).
function cleanIce(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const it of list.slice(0, 4)) {
    if (!it || typeof it !== "object") continue;
    const urls = (Array.isArray(it.urls) ? it.urls : [it.urls])
      .filter((u) => typeof u === "string" && u.length <= 256 && /^(stun|turn|turns):/.test(u))
      .slice(0, 10);
    if (urls.length === 0) continue;
    const entry = { urls };
    if (typeof it.username === "string" && it.username.length <= 512) entry.username = it.username;
    if (typeof it.credential === "string" && it.credential.length <= 512) entry.credential = it.credential;
    out.push(entry);
  }
  return out;
}

// 자격을 만드는 주소. 시험할 때(wrangler dev)만 TURN_API_URL로 이 컴퓨터의 흉내 서버를 쓸 수 있습니다.
function turnApi(env) {
  const test = String(env.TURN_API_URL || "");
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(test)) return test;
  return TURN_API;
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
    this.iceAsked = new Map(); // 연결 → 마지막으로 빠른 중계 자격을 물은 때
    this.ice = null; // { servers, until }: 이 방에서 만든 자격(절전에서 깨어나면 새로 만듦)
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
      else if (msg && msg.t === "ice") await this.sendIce(ws);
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

  // 빠른 중계(TURN) 자격을 알려 줍니다. 비밀값이 없거나 만들지 못하면 servers가 빈 채로 답합니다(게임은 STUN만 씀).
  async sendIce(ws) {
    const now = Date.now();
    if (now - (this.iceAsked.get(ws) || 0) < ICE_ASK_GAP_MS) return;
    this.iceAsked.set(ws, now);
    const id = this.env.TURN_KEY_ID;
    const token = this.env.TURN_KEY_API_TOKEN;
    if (!id || !token) return this.sendJson(ws, { t: "ice", servers: [], why: "none" });
    if (!this.ice || now >= this.ice.until) {
      this.ice = null;
      try {
        const res = await fetch(turnApi(this.env) + encodeURIComponent(id) + "/credentials/generate-ice-servers", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ ttl: ICE_TTL }),
          signal: AbortSignal.timeout(5000),
        });
        const data = res.ok ? await res.json() : null;
        const servers = cleanIce(data && data.iceServers);
        if (servers.length > 0) this.ice = { servers, until: now + ICE_REUSE_MS };
      } catch {}
    }
    if (this.info(ws).gone || ws.readyState !== WebSocket.OPEN) return;
    if (!this.ice) return this.sendJson(ws, { t: "ice", servers: [], why: "error" });
    this.sendJson(ws, { t: "ice", servers: this.ice.servers, why: "ok" });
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
    this.iceAsked.delete(ws);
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
