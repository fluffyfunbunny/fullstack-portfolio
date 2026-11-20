"use strict";
const express = require("express"),
  { DatabaseSync } = require("node:sqlite"),
  crypto = require("node:crypto"),
  fs = require("node:fs"),
  path = require("node:path");
function fail(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  throw e;
}
function text(value, max = 200, required = false) {
  if (value == null && !required) return "";
  if (typeof value !== "string") fail("Ожидается текст.");
  const v = value.trim();
  if (v.length > max || (required && !v))
    fail("Заполните обязательные поля и проверьте длину.");
  return v;
}
function integer(v, min = 0, max = 100000000) {
  if (!Number.isSafeInteger(v) || v < min || v > max)
    fail("Некорректное числовое значение.");
  return v;
}
function email(v) {
  const s = text(v, 200, true).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) fail("Некорректный email.");
  return s;
}
const digest = (v) => crypto.createHash("sha256").update(v).digest("hex");
function hash(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  return salt + ":" + crypto.scryptSync(password, salt, 64).toString("hex");
}
function base({ root, dbPath, seed = true }) {
  if (dbPath !== ":memory:")
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(fs.readFileSync(path.join(root, "database.sql"), "utf8"));
  if (seed && !db.prepare("SELECT id FROM users LIMIT 1").get())
    db.prepare(
      "INSERT INTO users(name,email,password_hash,role,status) VALUES(?,?,?,?,?)",
    ).run(
      "Администратор",
      "admin@demo.local",
      hash("DemoAdmin2026!"),
      "admin",
      "active",
    );
  const cookieName =
    path.basename(root).replace(/[^a-z0-9]/gi, "_") + "_session";
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "32kb" }));
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    });
    if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
    if (
      !["GET", "HEAD"].includes(req.method) &&
      req.get("Origin") &&
      req.get("Origin") !== `${req.protocol}://${req.get("host")}`
    )
      return res
        .status(403)
        .json({ error: "Запрос с другого сайта отклонён." });
    next();
  });
  const attempts = new Map();
  function throttle(req, res, next) {
    const now = Date.now();
    for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
    const key = req.ip + ":" + req.path,
      v = attempts.get(key) || { count: 0, until: now + 600000 };
    attempts.set(key, v);
    if (++v.count > 40)
      return res
        .status(429)
        .json({ error: "Слишком много запросов. Повторите позже." });
    next();
  }
  function session(req) {
    const token = (req.get("cookie") || "")
      .split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith(cookieName + "="))
      ?.slice(cookieName.length + 1);
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
    return db
      .prepare(
        "SELECT s.*,u.name,u.email,u.role,u.status FROM sessions s JOIN users u ON u.id=s.user_id WHERE token_hash=? AND expires_at>?",
      )
      .get(digest(token), Date.now());
  }
  function auth(req, res, next) {
    const s = session(req);
    if (!s || s.status !== "active")
      return res.status(401).json({ error: "Войдите в аккаунт." });
    if (
      !["GET", "HEAD"].includes(req.method) &&
      req.get("X-CSRF-Token") !== s.csrf
    )
      return res
        .status(403)
        .json({ error: "Обновите страницу перед сохранением." });
    req.user = s;
    next();
  }
  function admin(req, res, next) {
    auth(req, res, () => {
      if (req.user.role !== "admin")
        return res.status(403).json({ error: "Доступ только администратору." });
      next();
    });
  }
  app.post("/api/auth/login", throttle, (req, res) => {
    const address = email(req.body.email),
      password = text(req.body.password, 128, true),
      u = db.prepare("SELECT * FROM users WHERE email=?").get(address);
    const [salt, h] = (u ? u.password_hash : "dummy:" + "00".repeat(64)).split(
      ":",
    );
    const valid = crypto.timingSafeEqual(
      Buffer.from(h, "hex"),
      crypto.scryptSync(password, salt, 64),
    );
    if (!u || !valid || u.status !== "active")
      fail("Неверный email или пароль.", 401);
    const token = crypto.randomBytes(32).toString("hex"),
      csrf = crypto.randomBytes(24).toString("hex");
    db.prepare("DELETE FROM sessions WHERE expires_at<?").run(Date.now());
    db.prepare("INSERT INTO sessions VALUES(?,?,?,?)").run(
      digest(token),
      u.id,
      csrf,
      Date.now() + 86400000,
    );
    res.cookie(cookieName, token, {
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
      maxAge: 86400000,
      path: "/",
    });
    res.json({
      user: { id: u.id, name: u.name, email: u.email, role: u.role },
      csrf,
    });
  });
  app.get("/api/auth/me", auth, (req, res) =>
    res.json({
      user: {
        id: req.user.user_id,
        name: req.user.name,
        email: req.user.email,
        role: req.user.role,
      },
      csrf: req.user.csrf,
    }),
  );
  app.post("/api/auth/logout", auth, (req, res) => {
    db.prepare("DELETE FROM sessions WHERE token_hash=?").run(
      req.user.token_hash,
    );
    res.clearCookie(cookieName, {
      path: "/",
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
    });
    res.json({ ok: true });
  });
  function finish() {
    app.use("/api", (req, res) =>
      res.status(404).json({ error: "Метод API не найден." }),
    );
    app.use(express.static(path.join(root, "public")));
    app.use((err, req, res, next) => {
      const status =
        err.type === "entity.parse.failed" ? 400 : err.status || 500;
      res
        .status(status)
        .json({
          error:
            status >= 500
              ? "Ошибка сервера. Повторите позже."
              : err.type === "entity.parse.failed"
                ? "Некорректный JSON."
                : err.message,
        });
    });
    return { app, db };
  }
  return { app, db, auth, admin, throttle, finish };
}
function listen(createApp, port) {
  const { app, db } = createApp();
  const server = app.listen(Number(process.env.PORT || port), "127.0.0.1", () =>
    console.log("Local: http://127.0.0.1:" + server.address().port),
  );
  const stop = () =>
    server.close(() => {
      db.close();
      process.exit(0);
    });
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  return server;
}
module.exports = { base, fail, text, integer, email, hash, listen };
