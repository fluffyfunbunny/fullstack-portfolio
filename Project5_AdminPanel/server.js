"use strict";
const path = require("node:path"),
  { base, fail, text, integer, email, hash, listen } = require("./lib");
function createApp({
  dbPath = path.join(__dirname, "data", "admin.sqlite"),
  seed = true,
} = {}) {
  const ctx = base({ root: __dirname, dbPath, seed }),
    { app, db, auth, admin } = ctx;
  if (seed && !db.prepare("SELECT id FROM work_items LIMIT 1").get()) {
    if (
      !db
        .prepare("SELECT id FROM users WHERE email=?")
        .get("manager@demo.local")
    )
      db.prepare(
        "INSERT INTO users(name,email,password_hash,role,status) VALUES(?,?,?,?,?)",
      ).run(
        "Мария Соколова",
        "manager@demo.local",
        hash("DemoManager2026!"),
        "manager",
        "active",
      );
    for (const [name, address, role, status] of [
      ["Алексей Морозов", "alex@example.test", "manager", "active"],
      ["Анна Белова", "anna@example.test", "manager", "active"],
      ["Игорь Петров", "igor@example.test", "manager", "blocked"],
    ])
      db.prepare(
        "INSERT INTO users(name,email,password_hash,role,status) VALUES(?,?,?,?,?)",
      ).run(name, address, hash("DemoUser2026!"), role, status);
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
      const d = new Date(
          Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1),
        ),
        month = d.toISOString().slice(0, 7);
      for (const [title, status, amount] of [
        ["Разработка интерфейса", "completed", 2800000 + (5 - i) * 500000],
        ["Интеграции и настройка", "completed", 1800000 + (5 - i) * 250000],
        ["Развитие продукта", i === 0 ? "active" : "completed", 2200000],
        ["Проверка релиза", i === 0 ? "review" : "completed", 1500000],
      ])
        db.prepare(
          "INSERT INTO work_items(title,status,amount_cents,month) VALUES(?,?,?,?)",
        ).run(title, status, amount, month);
    }
    db.prepare(
      "INSERT INTO audit_events(actor_id,action,target_name) VALUES(?,?,?)",
    ).run(1, "Демонстрационное пространство создано", "Atlas Workspace");
  }
  app.get("/api/dashboard", auth, (req, res) => {
    const users = db
      .prepare(
        "SELECT COUNT(*) AS total,SUM(CASE WHEN status='active' THEN 1 ELSE 0 END) AS active,SUM(CASE WHEN status='blocked' THEN 1 ELSE 0 END) AS blocked FROM users",
      )
      .get();
    const projects = db
      .prepare(
        "SELECT COUNT(*) AS total,SUM(CASE WHEN status!='completed' THEN 1 ELSE 0 END) AS active,SUM(CASE WHEN status='completed' THEN amount_cents ELSE 0 END) AS earned_cents FROM work_items",
      )
      .get();
    const months = db
      .prepare(
        "SELECT month,SUM(CASE WHEN status='completed' THEN amount_cents ELSE 0 END) AS amount_cents FROM work_items GROUP BY month ORDER BY month",
      )
      .all();
    const statuses = db
      .prepare(
        "SELECT status,COUNT(*) AS count FROM work_items GROUP BY status",
      )
      .all();
    res.json({ users, projects, months, statuses, role: req.user.role });
  });
  app.get("/api/activity", auth, (req, res) => {
    if (req.user.role === "admin")
      res.json(
        db
          .prepare(
            "SELECT action,target_name,created_at FROM audit_events ORDER BY id DESC LIMIT 8",
          )
          .all(),
      );
    else
      res.json([
        {
          action: "Доступ Manager: статистика и обзор проектов",
          target_name: "Управление пользователями доступно Admin",
          created_at: null,
        },
      ]);
  });
  app.get("/api/users", admin, (req, res) => {
    const page = integer(Number(req.query.page || 1), 1, 10000),
      limit = integer(Number(req.query.limit || 10), 1, 50),
      q = "%" + text(req.query.q, 100) + "%";
    const total = db
      .prepare(
        "SELECT COUNT(*) AS count FROM users WHERE name LIKE ? OR email LIKE ?",
      )
      .get(q, q).count;
    res.json({
      items: db
        .prepare(
          "SELECT id,name,email,role,status,created_at FROM users WHERE name LIKE ? OR email LIKE ? ORDER BY id DESC LIMIT ? OFFSET ?",
        )
        .all(q, q, limit, (page - 1) * limit),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  });
  function fields(body) {
    const name = text(body.name, 100, true),
      address = email(body.email);
    if (
      !["admin", "manager"].includes(body.role) ||
      !["active", "blocked"].includes(body.status)
    )
      fail("Некорректная роль или статус.");
    return { name, address, role: body.role, status: body.status };
  }
  const transaction = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      db.exec("COMMIT");
      return value;
    } catch (e) {
      db.exec("ROLLBACK");
      if (e.code?.startsWith("SQLITE_CONSTRAINT"))
        fail("Этот email уже используется.", 409);
      throw e;
    }
  };
  function protect(req, old, next, remove = false) {
    if (
      old.id === req.user.user_id &&
      (remove || next.role !== "admin" || next.status !== "active")
    )
      fail(
        "Нельзя удалить, заблокировать или понизить собственный аккаунт.",
        409,
      );
    if (
      old.role === "admin" &&
      old.status === "active" &&
      (remove || next.role !== "admin" || next.status !== "active") &&
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM users WHERE role='admin' AND status='active'",
        )
        .get().count <= 1
    )
      fail("Нужен хотя бы один активный Admin.", 409);
  }
  const safeUser = (id) =>
    db
      .prepare(
        "SELECT id,name,email,role,status,created_at FROM users WHERE id=?",
      )
      .get(id);
  app.post("/api/users", admin, (req, res) => {
    const f = fields(req.body),
      password = text(req.body.password, 128, true);
    if (password.length < 10)
      fail("Пароль должен содержать минимум 10 символов.");
    const result = transaction(() => {
      const r = db
        .prepare(
          "INSERT INTO users(name,email,password_hash,role,status) VALUES(?,?,?,?,?)",
        )
        .run(f.name, f.address, hash(password), f.role, f.status);
      db.prepare(
        "INSERT INTO audit_events(actor_id,action,target_name) VALUES(?,?,?)",
      ).run(req.user.user_id, "Пользователь добавлен", f.name);
      return safeUser(r.lastInsertRowid);
    });
    res.status(201).json(result);
  });
  app.put("/api/users/:id", admin, (req, res) => {
    const f = fields(req.body),
      password = text(req.body.password, 128);
    if (password && password.length < 10)
      fail("Пароль должен содержать минимум 10 символов.");
    const result = transaction(() => {
      const old = db
        .prepare("SELECT * FROM users WHERE id=?")
        .get(req.params.id);
      if (!old) fail("Пользователь не найден.", 404);
      protect(req, old, f);
      db.prepare(
        "UPDATE users SET name=?,email=?,role=?,status=?,password_hash=? WHERE id=?",
      ).run(
        f.name,
        f.address,
        f.role,
        f.status,
        password ? hash(password) : old.password_hash,
        old.id,
      );
      if (f.status === "blocked" || f.role !== old.role || password)
        db.prepare("DELETE FROM sessions WHERE user_id=?").run(old.id);
      db.prepare(
        "INSERT INTO audit_events(actor_id,action,target_name) VALUES(?,?,?)",
      ).run(
        req.user.user_id,
        f.status === "blocked"
          ? "Пользователь заблокирован"
          : "Профиль обновлён",
        f.name,
      );
      return safeUser(old.id);
    });
    res.json(result);
  });
  app.delete("/api/users/:id", admin, (req, res) => {
    transaction(() => {
      const old = db
        .prepare("SELECT * FROM users WHERE id=?")
        .get(req.params.id);
      if (!old) fail("Пользователь не найден.", 404);
      protect(req, old, {}, true);
      db.prepare("DELETE FROM users WHERE id=?").run(old.id);
      db.prepare(
        "INSERT INTO audit_events(actor_id,action,target_name) VALUES(?,?,?)",
      ).run(req.user.user_id, "Пользователь удалён", old.name);
    });
    res.json({ ok: true });
  });
  return ctx.finish();
}
if (require.main === module) listen(createApp, 3105);
module.exports = { createApp };
