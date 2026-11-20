"use strict";
const path = require("node:path"),
  { randomBytes } = require("node:crypto"),
  { base, fail, text, integer, email, listen } = require("./lib");
const today = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
function validDay(value) {
  const v = text(value, 10, true);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(v) ||
    !Number.isFinite(Date.parse(v)) ||
    new Date(v).toISOString().slice(0, 10) !== v ||
    v < today() ||
    Date.parse(v) > Date.parse(today()) + 90 * 86400000
  )
    fail("Выберите дату в ближайшие 90 дней.");
  return v;
}
function createApp({
  dbPath = path.join(__dirname, "data", "booking.sqlite"),
  seed = true,
} = {}) {
  const ctx = base({ root: __dirname, dbPath, seed }),
    { app, db, admin, throttle } = ctx;
  if (seed && !db.prepare("SELECT id FROM services LIMIT 1").get())
    for (const s of [
      [
        "Знакомство и консультация",
        "Обсудим задачу, цели и следующие шаги.",
        30,
        150000,
      ],
      [
        "Рабочая сессия",
        "Разберём проект и составим конкретный план.",
        60,
        350000,
      ],
      [
        "Глубокий разбор",
        "Время для сложной задачи и подробного решения.",
        90,
        500000,
      ],
    ])
      db.prepare(
        "INSERT INTO services(title,description,minutes,price_cents) VALUES(?,?,?,?)",
      ).run(...s);
  const service = (id) => {
    const s = db
      .prepare("SELECT * FROM services WHERE id=? AND active=1")
      .get(Number(id));
    if (!s) fail("Услуга не найдена.", 404);
    return s;
  };
  function slots(day, s) {
    const result = [];
    for (let h = 9; h < 18; h++) {
      const start = `${day}T${String(h).padStart(2, "0")}:00:00+03:00`,
        end = new Date(Date.parse(start) + s.minutes * 60000).toISOString();
      if (
        Date.parse(start) <= Date.now() ||
        Date.parse(end) > Date.parse(day + "T18:00:00+03:00")
      )
        continue;
      const conflict = db
        .prepare(
          "SELECT id FROM bookings WHERE status='confirmed' AND starts_at<? AND ends_at>? LIMIT 1",
        )
        .get(end, new Date(start).toISOString());
      result.push({
        time: String(h).padStart(2, "0") + ":00",
        available: !conflict,
      });
    }
    return result;
  }
  app.get("/api/services", (req, res) =>
    res.json(
      db.prepare("SELECT * FROM services WHERE active=1 ORDER BY id").all(),
    ),
  );
  app.get("/api/availability", (req, res) => {
    const s = service(req.query.service_id),
      day = validDay(req.query.date);
    res.json({ date: day, timeZone: "Europe/Moscow", slots: slots(day, s) });
  });
  app.post("/api/bookings", throttle, (req, res) => {
    const s = service(req.body.service_id),
      day = validDay(req.body.date),
      time = text(req.body.time, 5, true),
      name = text(req.body.name, 100, true),
      address = email(req.body.email),
      phone = text(req.body.phone, 40, true);
    if (!slots(day, s).some((slot) => slot.time === time))
      fail("Недопустимое время.");
    const start = new Date(`${day}T${time}:00+03:00`).toISOString(),
      end = new Date(Date.parse(start) + s.minutes * 60000).toISOString(),
      reference = randomBytes(5).toString("hex").toUpperCase();
    db.exec("BEGIN IMMEDIATE");
    try {
      if (
        db
          .prepare(
            "SELECT id FROM bookings WHERE status='confirmed' AND starts_at<? AND ends_at>? LIMIT 1",
          )
          .get(end, start)
      )
        fail("Это время уже занято. Выберите другой слот.", 409);
      const r = db
        .prepare(
          "INSERT INTO bookings(service_id,name,email,phone,starts_at,ends_at,status,reference) VALUES(?,?,?,?,?,?,'confirmed',?)",
        )
        .run(s.id, name, address, phone, start, end, reference);
      db.exec("COMMIT");
      res
        .status(201)
        .json({
          id: Number(r.lastInsertRowid),
          reference,
          starts_at: start,
          ends_at: end,
          service: s.title,
        });
    } catch (e) {
      db.exec("ROLLBACK");
      if (e.code?.startsWith("SQLITE_CONSTRAINT"))
        fail("Время уже занято.", 409);
      throw e;
    }
  });
  app.post("/api/inquiries", throttle, (req, res) => {
    db.prepare("INSERT INTO inquiries(name,email,message) VALUES(?,?,?)").run(
      text(req.body.name, 100, true),
      email(req.body.email),
      text(req.body.message, 2000, true),
    );
    res
      .status(201)
      .json({
        ok: true,
        message: "Обращение сохранено. Отправка email в демо не подключена.",
      });
  });
  app.get("/api/admin/bookings", admin, (req, res) =>
    res.json(
      db
        .prepare(
          "SELECT b.*,s.title AS service FROM bookings b JOIN services s ON s.id=b.service_id ORDER BY starts_at DESC LIMIT 200",
        )
        .all(),
    ),
  );
  app.patch("/api/admin/bookings/:id", admin, (req, res) => {
    if (req.body.status !== "cancelled") fail("Разрешена отмена записи.");
    if (
      !db
        .prepare("UPDATE bookings SET status='cancelled' WHERE id=?")
        .run(req.params.id).changes
    )
      fail("Запись не найдена.", 404);
    res.json({ ok: true });
  });
  app.delete("/api/admin/bookings/:id", admin, (req, res) => {
    const b = db
      .prepare("SELECT * FROM bookings WHERE id=?")
      .get(req.params.id);
    if (!b) fail("Запись не найдена.", 404);
    if (b.status !== "cancelled") fail("Сначала отмените запись.", 409);
    db.prepare("DELETE FROM bookings WHERE id=?").run(b.id);
    res.json({ ok: true });
  });
  app.get("/api/admin/inquiries", admin, (req, res) =>
    res.json(
      db.prepare("SELECT * FROM inquiries ORDER BY id DESC LIMIT 100").all(),
    ),
  );
  app.get("/api/admin/services", admin, (req, res) =>
    res.json(db.prepare("SELECT * FROM services ORDER BY id").all()),
  );
  function data(b) {
    return [
      text(b.title, 100, true),
      text(b.description, 500, true),
      integer(b.minutes, 15, 180),
      integer(b.price_cents),
      b.active === false ? 0 : 1,
    ];
  }
  app.post("/api/admin/services", admin, (req, res) => {
    const r = db
      .prepare(
        "INSERT INTO services(title,description,minutes,price_cents,active) VALUES(?,?,?,?,?)",
      )
      .run(...data(req.body));
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  app.put("/api/admin/services/:id", admin, (req, res) => {
    if (
      !db
        .prepare(
          "UPDATE services SET title=?,description=?,minutes=?,price_cents=?,active=? WHERE id=?",
        )
        .run(...data(req.body), req.params.id).changes
    )
      fail("Услуга не найдена.", 404);
    res.json({ ok: true });
  });
  app.delete("/api/admin/services/:id", admin, (req, res) => {
    if (
      db
        .prepare("SELECT id FROM bookings WHERE service_id=?")
        .get(req.params.id)
    )
      fail("Есть записи: отключите услугу вместо удаления.", 409);
    if (
      !db.prepare("DELETE FROM services WHERE id=?").run(req.params.id).changes
    )
      fail("Услуга не найдена.", 404);
    res.json({ ok: true });
  });
  return ctx.finish();
}
if (require.main === module) listen(createApp, 3102);
module.exports = { createApp, today };
