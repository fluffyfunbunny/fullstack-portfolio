"use strict";
const path = require("node:path"),
  http = require("node:http"),
  { Server } = require("socket.io"),
  { randomBytes, createHash } = require("node:crypto"),
  { base, text, integer, fail } = require("./lib");
const digest = (v) => createHash("sha256").update(v).digest("hex");
const cookie = (header, name) =>
  (header || "")
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(name + "="))
    ?.slice(name.length + 1);
function createServer({
  dbPath = path.join(__dirname, "data", "chat.sqlite"),
  seed = true,
} = {}) {
  const ctx = base({ root: __dirname, dbPath, seed }),
    { app, db, admin, throttle } = ctx;
  const server = http.createServer(app);
  const io = new Server(server, {
    maxHttpBufferSize: 16384,
    allowRequest: (req, cb) => {
      const origin = req.headers.origin;
      cb(
        null,
        !origin ||
          origin === "http://" + req.headers.host ||
          origin === "https://" + req.headers.host,
      );
    },
  });
  function guest(req) {
    const token = cookie(req.headers.cookie, "chat_guest");
    return token && /^[a-f0-9]{64}$/.test(token)
      ? db
          .prepare("SELECT * FROM conversations WHERE token_hash=?")
          .get(digest(token))
      : null;
  }
  const history = (id) =>
    db
      .prepare(
        "SELECT id,conversation_id,author,body,created_at FROM (SELECT * FROM messages WHERE conversation_id=? ORDER BY id DESC LIMIT 100) ORDER BY id",
      )
      .all(id);
  app.post("/api/conversations", throttle, (req, res) => {
    const existing = guest(req);
    if (existing && existing.status === "open")
      return res.json({
        conversation: {
          id: existing.id,
          name: existing.name,
          status: existing.status,
        },
        messages: history(existing.id),
      });
    const name = text(req.body.name, 80, true),
      token = randomBytes(32).toString("hex");
    const r = db
      .prepare("INSERT INTO conversations(name,token_hash) VALUES(?,?)")
      .run(name, digest(token));
    res.cookie("chat_guest", token, {
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 30 * 86400000,
    });
    res
      .status(201)
      .json({
        conversation: { id: Number(r.lastInsertRowid), name, status: "open" },
        messages: [],
      });
    io.to("operators").emit("conversations:changed");
  });
  app.get("/api/conversations/me", (req, res) => {
    const room = guest(req);
    if (!room) fail("Сначала представьтесь.", 401);
    res.json({
      conversation: { id: room.id, name: room.name, status: room.status },
      messages: history(room.id),
    });
  });
  app.get("/api/admin/conversations", admin, (req, res) =>
    res.json(
      db
        .prepare(
          "SELECT c.id,c.name,c.status,c.created_at,(SELECT body FROM messages WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1) AS last_message,(SELECT COUNT(*) FROM messages WHERE conversation_id=c.id) AS count FROM conversations c ORDER BY id DESC LIMIT 100",
        )
        .all(),
    ),
  );
  app.get("/api/admin/conversations/:id/messages", admin, (req, res) => {
    if (
      !db.prepare("SELECT id FROM conversations WHERE id=?").get(req.params.id)
    )
      fail("Диалог не найден.", 404);
    res.json(history(req.params.id));
  });
  app.patch("/api/admin/conversations/:id", admin, (req, res) => {
    if (!["open", "closed"].includes(req.body.status))
      fail("Некорректный статус.");
    if (
      !db
        .prepare("UPDATE conversations SET status=? WHERE id=?")
        .run(req.body.status, req.params.id).changes
    )
      fail("Диалог не найден.", 404);
    io.to("conversation:" + req.params.id).emit("conversation:status", {
      id: Number(req.params.id),
      status: req.body.status,
    });
    io.to("operators").emit("conversations:changed");
    res.json({ ok: true });
  });
  app.delete("/api/admin/conversations/:id", admin, (req, res) => {
    const room = db
      .prepare("SELECT * FROM conversations WHERE id=?")
      .get(req.params.id);
    if (!room) fail("Диалог не найден.", 404);
    if (room.status !== "closed") fail("Сначала закройте диалог.", 409);
    db.prepare("DELETE FROM conversations WHERE id=?").run(room.id);
    io.to("conversation:" + room.id).emit("conversation:status", {
      id: room.id,
      status: "deleted",
    });
    io.to("operators").emit("conversations:changed");
    res.json({ ok: true });
  });
  function operator(headers) {
    const token = cookie(headers.cookie, "Project4_Chat_session");
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
    return db
      .prepare(
        "SELECT s.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE token_hash=? AND expires_at>? AND u.role='admin' AND u.status='active'",
      )
      .get(digest(token), Date.now());
  }
  io.use((socket, next) => {
    const op = operator(socket.request.headers),
      visitor = guest(socket.request);
    if (op) {
      socket.data.role = "operator";
      socket.data.sessionHash = op.token_hash;
    } else if (visitor) {
      socket.data.role = "visitor";
      socket.data.conversationId = visitor.id;
    } else return next(new Error("Войдите или представьтесь."));
    next();
  });
  io.on("connection", (socket) => {
    if (socket.data.role === "operator") socket.join("operators");
    else socket.join("conversation:" + socket.data.conversationId);
    function permitted(id) {
      if (socket.data.role === "operator") {
        if (!operator(socket.request.headers))
          fail("Сессия оператора истекла.", 401);
        return;
      }
      if (id !== socket.data.conversationId)
        fail("Нет доступа к диалогу.", 403);
    }
    socket.on("conversation:join", (raw, ack) => {
      try {
        const id = integer(raw?.id, 1);
        permitted(id);
        if (!db.prepare("SELECT id FROM conversations WHERE id=?").get(id))
          fail("Диалог не найден.", 404);
        for (const room of socket.rooms)
          if (room.startsWith("conversation:")) socket.leave(room);
        socket.join("conversation:" + id);
        if (typeof ack === "function") ack({ ok: true, messages: history(id) });
      } catch (e) {
        if (typeof ack === "function")
          ack({ ok: false, error: e.status ? e.message : "Ошибка запроса." });
      }
    });
    let sent = 0,
      windowStart = Date.now();
    socket.on("message:send", (raw, ack) => {
      try {
        if (Date.now() - windowStart > 10000) {
          sent = 0;
          windowStart = Date.now();
        }
        if (++sent > 15) fail("Слишком много сообщений. Подождите.");
        const id = integer(raw?.conversation_id, 1);
        permitted(id);
        const body = text(raw.body, 2000, true),
          nonce = text(raw.nonce, 100, true);
        if (!/^[a-zA-Z0-9_-]{16,100}$/.test(nonce))
          fail("Некорректный идентификатор сообщения.");
        const room = db
          .prepare("SELECT * FROM conversations WHERE id=?")
          .get(id);
        if (!room || room.status !== "open") fail("Диалог закрыт.", 409);
        const existing = db
          .prepare("SELECT * FROM messages WHERE conversation_id=? AND nonce=?")
          .get(id, nonce);
        if (existing) {
          if (existing.author !== socket.data.role || existing.body !== body)
            fail("Повторный идентификатор с другим сообщением.", 422);
          if (typeof ack === "function")
            ack({
              ok: true,
              message: {
                id: existing.id,
                conversation_id: id,
                author: existing.author,
                body: existing.body,
                created_at: existing.created_at,
              },
              replayed: true,
            });
          return;
        }
        const r = db
            .prepare(
              "INSERT INTO messages(conversation_id,author,body,nonce) VALUES(?,?,?,?)",
            )
            .run(id, socket.data.role, body, nonce),
          message = db
            .prepare(
              "SELECT id,conversation_id,author,body,created_at FROM messages WHERE id=?",
            )
            .get(r.lastInsertRowid);
        io.to("conversation:" + id).emit("message:new", message);
        io.to("operators").emit("conversations:changed");
        if (typeof ack === "function") ack({ ok: true, message });
      } catch (e) {
        if (typeof ack === "function")
          ack({
            ok: false,
            error: e.status ? e.message : "Не удалось сохранить сообщение.",
          });
      }
    });
  });
  ctx.finish();
  return { app, db, server, io };
}
if (require.main === module) {
  const c = createServer();
  c.server.listen(Number(process.env.PORT || 3104), "127.0.0.1", () =>
    console.log("Local: http://127.0.0.1:" + c.server.address().port),
  );
  const stop = () =>
    c.io.close(() =>
      c.server.close(() => {
        c.db.close();
        process.exit(0);
      }),
    );
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
module.exports = { createServer };
