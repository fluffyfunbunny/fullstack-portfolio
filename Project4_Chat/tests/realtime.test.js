const { test, before, after } = require("node:test"),
  assert = require("node:assert/strict"),
  { io: connect } = require("socket.io-client"),
  { createServer } = require("../server");
let c, base, operatorAuth;
const sockets = [];
async function req(route, method = "GET", body, headers = {}) {
  const r = await fetch(base + "/api" + route, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json(), headers: r.headers };
}
async function socket(cookie) {
  const s = connect(base, {
    transports: ["websocket"],
    extraHeaders: { Cookie: cookie, Origin: base },
    reconnection: false,
  });
  sockets.push(s);
  await new Promise((resolve, reject) => {
    s.once("connect", resolve);
    s.once("connect_error", reject);
  });
  return s;
}
const ack = (s, event, data) =>
  new Promise((resolve, reject) =>
    s.timeout(3000).emit(event, data, (e, r) => (e ? reject(e) : resolve(r))),
  );
before(async () => {
  c = createServer({ dbPath: ":memory:" });
  c.server.listen(0, "127.0.0.1");
  await new Promise((r) => c.server.once("listening", r));
  base = "http://127.0.0.1:" + c.server.address().port;
  const r = await req("/auth/login", "POST", {
    email: "admin@demo.local",
    password: "DemoAdmin2026!",
  });
  assert.equal(r.status, 200);
  operatorAuth = {
    Cookie: r.headers.get("set-cookie").split(";")[0],
    "X-CSRF-Token": r.data.csrf,
  };
});
after(async () => {
  sockets.forEach((s) => s.disconnect());
  await new Promise((r) => c.io.close(r));
  if (c.server.listening) await new Promise((r) => c.server.close(r));
  c.db.close();
});
test("Visitor starts with a name and has private persistent history", async () => {
  assert.equal((await req("/conversations/me")).status, 401);
  const r = await req("/conversations", "POST", { name: "Посетитель" });
  assert.equal(r.status, 201);
  const cookie = r.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (await req("/conversations/me", "GET", undefined, { Cookie: cookie })).data
      .conversation.name,
    "Посетитель",
  );
  assert.equal((await req("/admin/conversations")).status, 401);
});
test("Real WebSocket exchange, room isolation, retry deduplication and history", async () => {
  const guest = await req("/conversations", "POST", { name: "Тест чата" }),
    id = guest.data.conversation.id,
    cookie = guest.headers.get("set-cookie").split(";")[0],
    visitor = await socket(cookie),
    operator = await socket(operatorAuth.Cookie);
  assert.equal(visitor.io.engine.transport.name, "websocket");
  assert.equal((await ack(operator, "conversation:join", { id })).ok, true);
  const incoming = new Promise((resolve) =>
    operator.once("message:new", resolve),
  );
  const payload = {
    conversation_id: id,
    body: "Нужна помощь",
    nonce: "test-visitor-message-0001",
  };
  const sent = await ack(visitor, "message:send", payload);
  assert.equal(sent.ok, true);
  assert.equal((await incoming).body, "Нужна помощь");
  const repeated = await ack(visitor, "message:send", payload);
  assert.equal(repeated.replayed, true);
  assert.equal(
    c.db
      .prepare("SELECT COUNT(*) AS count FROM messages WHERE conversation_id=?")
      .get(id).count,
    1,
  );
  assert.equal(
    (await ack(visitor, "message:send", { ...payload, body: "Другое" })).ok,
    false,
  );
  const replyReceived = new Promise((resolve) =>
    visitor.once("message:new", resolve),
  );
  assert.equal(
    (
      await ack(operator, "message:send", {
        conversation_id: id,
        body: "Уже разбираемся",
        nonce: "test-operator-message-0002",
      })
    ).ok,
    true,
  );
  assert.equal((await replyReceived).author, "operator");
  const other = await req("/conversations", "POST", { name: "Другой" }),
    otherSocket = await socket(other.headers.get("set-cookie").split(";")[0]);
  assert.equal((await ack(otherSocket, "conversation:join", { id })).ok, false);
  assert.equal(
    (
      await ack(otherSocket, "message:send", {
        conversation_id: id,
        body: "Запрещено",
        nonce: "test-intruder-message-0003",
      })
    ).ok,
    false,
  );
  const history = await req("/conversations/me", "GET", undefined, {
    Cookie: cookie,
  });
  assert.equal(history.data.messages.length, 2);
  assert.equal(history.data.messages[1].body, "Уже разбираемся");
  assert.equal(
    (
      await req(
        "/admin/conversations/" + id,
        "PATCH",
        { status: "closed" },
        operatorAuth,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await ack(visitor, "message:send", {
        ...payload,
        nonce: "test-after-close-0004",
      })
    ).ok,
    false,
  );
  assert.equal(
    (await req("/admin/conversations/" + id, "DELETE", undefined, operatorAuth))
      .status,
    200,
  );
  assert.equal(
    c.db
      .prepare("SELECT COUNT(*) AS count FROM messages WHERE conversation_id=?")
      .get(id).count,
    0,
  );
});
test("Invalid message body, public listing and missing operator CSRF are rejected", async () => {
  assert.equal((await req("/conversations", "POST", { name: "" })).status, 400);
  const r = await req("/conversations", "POST", { name: "Validation" }),
    id = r.data.conversation.id;
  assert.equal(
    (
      await req(
        "/admin/conversations/" + id,
        "PATCH",
        { status: "closed" },
        { Cookie: operatorAuth.Cookie },
      )
    ).status,
    403,
  );
  assert.equal(
    (await req("/admin/conversations/" + id, "DELETE", undefined, operatorAuth))
      .status,
    409,
  );
});
