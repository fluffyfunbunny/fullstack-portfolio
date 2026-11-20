"use strict";
const express = require("express");
const { DatabaseSync } = require("node:sqlite");
const {
  randomBytes,
  scryptSync,
  timingSafeEqual,
  createHash,
} = require("node:crypto");
const { readFileSync, mkdirSync } = require("node:fs");
const path = require("node:path");
const STATUSES = ["new", "active", "review", "completed", "cancelled"];
const digest = (value) => createHash("sha256").update(value).digest("hex");
const passwordHash = (password) => {
  const salt = randomBytes(16).toString("hex");
  return salt + ":" + scryptSync(password, salt, 64).toString("hex");
};
function passwordMatches(password, stored) {
  const [salt, hash] = stored.split(":");
  return timingSafeEqual(
    Buffer.from(hash, "hex"),
    scryptSync(password, salt, 64),
  );
}
function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}
function text(value, max, required = false) {
  if (typeof value !== "string") {
    if (value == null && !required) return "";
    fail("Проверьте текстовые поля.");
  }
  const result = value.trim();
  if ((required && !result) || result.length > max)
    fail("Проверьте обязательные поля и длину текста.");
  return result;
}
function email(value, required = false) {
  const result = text(value, 200, required).toLowerCase();
  if (result && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result))
    fail("Укажите корректный email.");
  return result;
}
function money(value) {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > 100000000000
  )
    fail("Сумма должна быть целым числом копеек от 0 до 1 млрд ₽.");
  return value;
}
function date(value) {
  const result = text(value, 10);
  if (
    result &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(result) ||
      !Number.isFinite(Date.parse(result)) ||
      new Date(result).toISOString().slice(0, 10) !== result)
  )
    fail("Некорректная дата.");
  return result;
}
function createApp({
  dbPath = path.join(__dirname, "data", "crm.sqlite"),
  seed = true,
  secureCookies = process.env.NODE_ENV === "production",
} = {}) {
  if (dbPath !== ":memory:")
    mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(readFileSync(path.join(__dirname, "database.sql"), "utf8"));
  if (seed && !db.prepare("SELECT id FROM users LIMIT 1").get()) seedDemo(db);
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "32kb" }));
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
    if (
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      req.get("Origin") &&
      req.get("Origin") !== `${req.protocol}://${req.get("host")}`
    )
      return res
        .status(403)
        .json({ error: "Запрос с другого сайта отклонён." });
    next();
  });
  const sessionCookie = (res, token, maxAge) =>
    res.cookie("crm_session", token, {
      httpOnly: true,
      sameSite: "strict",
      secure: secureCookies,
      maxAge,
      path: "/",
    });
  function newSession(res, user) {
    const token = randomBytes(32).toString("hex"),
      csrf = randomBytes(24).toString("hex"),
      ttl = 7 * 24 * 60 * 60 * 1000;
    db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
    db.prepare(
      "INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES(?,?,?,?)",
    ).run(digest(token), user.id, csrf, Date.now() + ttl);
    sessionCookie(res, token, ttl);
    return { user: { id: user.id, name: user.name, email: user.email }, csrf };
  }
  // A small in-memory login throttle; a reverse proxy/shared limiter is needed for public deployments.
  const attempts = new Map();
  function throttle(req, res, next) {
    const key = req.ip,
      now = Date.now();
    for (const [ip, entry] of attempts)
      if (entry.until < now) attempts.delete(ip);
    let entry = attempts.get(key);
    if (!entry) {
      entry = { count: 0, until: now + 15 * 60000 };
      attempts.set(key, entry);
    }
    if (++entry.count > 30)
      return res
        .status(429)
        .json({ error: "Слишком много попыток. Повторите через 15 минут." });
    next();
  }
  app.post("/api/auth/register", throttle, (req, res) => {
    const name = text(req.body.name, 100, true),
      address = email(req.body.email, true),
      password = text(req.body.password, 128, true);
    if (password.length < 10)
      fail("Пароль должен содержать минимум 10 символов.");
    if (db.prepare("SELECT id FROM users WHERE email=?").get(address))
      fail("Этот email уже зарегистрирован.", 409);
    const result = db
      .prepare("INSERT INTO users(name,email,password_hash) VALUES(?,?,?)")
      .run(name, address, passwordHash(password));
    res
      .status(201)
      .json(
        newSession(res, {
          id: Number(result.lastInsertRowid),
          name,
          email: address,
        }),
      );
  });
  app.post("/api/auth/login", throttle, (req, res) => {
    const address = email(req.body.email, true),
      password = text(req.body.password, 128, true);
    const user = db.prepare("SELECT * FROM users WHERE email=?").get(address);
    // Run scrypt for missing users too, without disclosing account existence.
    const valid = passwordMatches(
      password,
      user ? user.password_hash : "dummy:" + "00".repeat(64),
    );
    if (!user || !valid) fail("Неверный email или пароль.", 401);
    res.json(newSession(res, user));
  });
  app.use("/api", (req, res, next) => {
    const token = (req.get("cookie") || "")
      .split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith("crm_session="))
      ?.slice(12);
    if (!token || !/^[a-f0-9]{64}$/.test(token))
      return res.status(401).json({ error: "Войдите в аккаунт." });
    const session = db
      .prepare(
        "SELECT s.*,u.name,u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE token_hash=? AND expires_at>?",
      )
      .get(digest(token), Date.now());
    if (!session)
      return res.status(401).json({ error: "Сессия истекла. Войдите снова." });
    if (
      !["GET", "HEAD"].includes(req.method) &&
      req.get("X-CSRF-Token") !== session.csrf
    )
      return res
        .status(403)
        .json({ error: "Обновите страницу перед сохранением." });
    req.session = session;
    req.userId = session.user_id;
    next();
  });
  app.get("/api/auth/me", (req, res) =>
    res.json({
      user: {
        id: req.userId,
        name: req.session.name,
        email: req.session.email,
      },
      csrf: req.session.csrf,
    }),
  );
  app.post("/api/auth/logout", (req, res) => {
    db.prepare("DELETE FROM sessions WHERE token_hash=?").run(
      req.session.token_hash,
    );
    sessionCookie(res, "", 0);
    res.json({ ok: true });
  });
  app.get("/api/clients", (req, res) =>
    res.json(
      db
        .prepare("SELECT * FROM clients WHERE user_id=? ORDER BY id DESC")
        .all(req.userId),
    ),
  );
  function clientData(body) {
    return [
      text(body.name, 100, true),
      text(body.company, 100),
      email(body.email),
      text(body.phone, 50),
      text(body.notes, 2000),
    ];
  }
  app.post("/api/clients", (req, res) => {
    const result = db
      .prepare(
        "INSERT INTO clients(name,company,email,phone,notes,user_id) VALUES(?,?,?,?,?,?)",
      )
      .run(...clientData(req.body), req.userId);
    res
      .status(201)
      .json(
        db
          .prepare("SELECT * FROM clients WHERE id=?")
          .get(result.lastInsertRowid),
      );
  });
  app.put("/api/clients/:id", (req, res) => {
    const result = db
      .prepare(
        "UPDATE clients SET name=?,company=?,email=?,phone=?,notes=? WHERE id=? AND user_id=?",
      )
      .run(...clientData(req.body), req.params.id, req.userId);
    if (!result.changes) fail("Клиент не найден.", 404);
    res.json(
      db
        .prepare("SELECT * FROM clients WHERE id=? AND user_id=?")
        .get(req.params.id, req.userId),
    );
  });
  app.delete("/api/clients/:id", (req, res) => {
    if (
      db
        .prepare("SELECT id FROM orders WHERE client_id=? AND user_id=?")
        .get(req.params.id, req.userId)
    )
      fail("Сначала удалите или перенесите заказы этого клиента.", 409);
    if (
      !db
        .prepare("DELETE FROM clients WHERE id=? AND user_id=?")
        .run(req.params.id, req.userId).changes
    )
      fail("Клиент не найден.", 404);
    res.json({ ok: true });
  });
  app.get("/api/orders", (req, res) => {
    const status = req.query.status || "";
    if (status && !STATUSES.includes(status)) fail("Неизвестный статус.");
    res.json(
      db
        .prepare(
          "SELECT o.*,c.name AS client_name,c.company AS client_company FROM orders o JOIN clients c ON c.id=o.client_id WHERE o.user_id=? AND (?='' OR o.status=?) ORDER BY o.id DESC",
        )
        .all(req.userId, status, status),
    );
  });
  function orderData(body, userId) {
    if (
      !Number.isSafeInteger(body.client_id) ||
      !db
        .prepare("SELECT id FROM clients WHERE id=? AND user_id=?")
        .get(body.client_id, userId)
    )
      fail("Выберите своего клиента.");
    if (!STATUSES.includes(body.status)) fail("Выберите допустимый статус.");
    const amount = money(body.amount_cents),
      paid = money(body.paid_cents);
    if (paid > amount) fail("Оплата не может превышать стоимость.");
    return [
      body.client_id,
      text(body.title, 160, true),
      body.status,
      amount,
      paid,
      date(body.due_date),
      text(body.notes, 2000),
    ];
  }
  app.post("/api/orders", (req, res) => {
    const result = db
      .prepare(
        "INSERT INTO orders(client_id,title,status,amount_cents,paid_cents,due_date,notes,user_id) VALUES(?,?,?,?,?,?,?,?)",
      )
      .run(...orderData(req.body, req.userId), req.userId);
    res
      .status(201)
      .json(
        db
          .prepare("SELECT * FROM orders WHERE id=?")
          .get(result.lastInsertRowid),
      );
  });
  app.put("/api/orders/:id", (req, res) => {
    if (
      !db
        .prepare("SELECT id FROM orders WHERE id=? AND user_id=?")
        .get(req.params.id, req.userId)
    )
      fail("Заказ не найден.", 404);
    db.prepare(
      "UPDATE orders SET client_id=?,title=?,status=?,amount_cents=?,paid_cents=?,due_date=?,notes=? WHERE id=? AND user_id=?",
    ).run(...orderData(req.body, req.userId), req.params.id, req.userId);
    res.json(
      db
        .prepare("SELECT * FROM orders WHERE id=? AND user_id=?")
        .get(req.params.id, req.userId),
    );
  });
  app.delete("/api/orders/:id", (req, res) => {
    if (
      !db
        .prepare("DELETE FROM orders WHERE id=? AND user_id=?")
        .run(req.params.id, req.userId).changes
    )
      fail("Заказ не найден.", 404);
    res.json({ ok: true });
  });
  app.get("/api/dashboard", (req, res) => {
    const totals = db
      .prepare(
        "SELECT COUNT(*) AS total_orders,COALESCE(SUM(CASE WHEN status IN ('new','active','review') THEN 1 ELSE 0 END),0) AS active_orders,COALESCE(SUM(CASE WHEN status!='cancelled' THEN amount_cents ELSE 0 END),0) AS revenue_cents,COALESCE(SUM(paid_cents),0) AS received_cents,COALESCE(SUM(CASE WHEN status IN ('new','active','review') THEN amount_cents-paid_cents ELSE 0 END),0) AS outstanding_cents FROM orders WHERE user_id=?",
      )
      .get(req.userId);
    const clients = db
      .prepare("SELECT COUNT(*) AS count FROM clients WHERE user_id=?")
      .get(req.userId).count;
    const statuses = db
      .prepare(
        "SELECT status,COUNT(*) AS count FROM orders WHERE user_id=? GROUP BY status",
      )
      .all(req.userId);
    res.json({ ...totals, clients, statuses });
  });
  app.use("/api", (req, res) =>
    res.status(404).json({ error: "Метод API не найден." }),
  );
  app.use(
    express.static(path.join(__dirname, "public"), { index: "index.html" }),
  );
  app.use((error, req, res, next) => {
    if (error.type === "entity.parse.failed")
      return res.status(400).json({ error: "Некорректный JSON." });
    const status = error.status || 500;
    if (status >= 500) console.error("Server error:", error.code || error.name);
    res
      .status(status)
      .json({
        error:
          status >= 500 ? "Ошибка сервера. Попробуйте снова." : error.message,
      });
  });
  return { app, db };
}
function seedDemo(db) {
  const user = db
    .prepare("INSERT INTO users(name,email,password_hash) VALUES(?,?,?)")
    .run("Глеб", "demo@studio.local", passwordHash("DemoCRM2026!"));
  const owner = Number(user.lastInsertRowid),
    clientIds = [];
  for (const row of [
    ["Анна Смирнова", "North Studio", "anna@example.test"],
    ["Михаил Орлов", "Forma Coffee", "mikhail@example.test"],
    ["Елена Ким", "Bloom Beauty", "elena@example.test"],
    ["Денис Волков", "Orbit Digital", "denis@example.test"],
  ])
    clientIds.push(
      Number(
        db
          .prepare(
            "INSERT INTO clients(user_id,name,company,email) VALUES(?,?,?,?)",
          )
          .run(owner, ...row).lastInsertRowid,
      ),
    );
  const today = new Date();
  const future = (offset) => {
    const d = new Date(today);
    d.setDate(d.getDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  const rows = [
    [0, "Лендинг для дизайн-студии", "active", 3500000, 1750000, 4],
    [1, "Каталог кофейни", "review", 2200000, 1100000, 2],
    [2, "Форма записи на услуги", "new", 1800000, 0, 8],
    [3, "Адаптация корпоративного сайта", "completed", 2800000, 2800000, -2],
    [0, "Обновление портфолио студии", "completed", 1200000, 1200000, -5],
    [1, "Доработка меню и карточек", "active", 950000, 475000, 6],
  ];
  for (const [client, title, status, amount, paid, days] of rows)
    db.prepare(
      "INSERT INTO orders(user_id,client_id,title,status,amount_cents,paid_cents,due_date,notes) VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      owner,
      clientIds[client],
      title,
      status,
      amount,
      paid,
      future(days),
      "Учебные данные для демонстрации портфолио.",
    );
}
if (require.main === module) {
  const { app, db } = createApp();
  const port = Number(process.env.PORT || 3101);
  const server = app.listen(port, "127.0.0.1", () =>
    console.log(`Mini-CRM: http://127.0.0.1:${port}`),
  );
  const stop = () =>
    server.close(() => {
      db.close();
      process.exit(0);
    });
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
module.exports = { createApp };
