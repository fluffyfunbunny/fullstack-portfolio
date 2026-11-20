"use strict";
const path = require("node:path"),
  { randomBytes, createHash } = require("node:crypto"),
  { base, fail, text, integer, email, listen } = require("./lib");
const IMAGES = ["chair", "lamp", "table", "vase", "shelf", "stool"];
function createApp({
  dbPath = path.join(__dirname, "data", "catalog.sqlite"),
  seed = true,
} = {}) {
  const ctx = base({ root: __dirname, dbPath, seed }),
    { app, db, admin, throttle } = ctx;
  if (seed && !db.prepare("SELECT id FROM categories LIMIT 1").get()) {
    for (const name of ["Мебель", "Освещение", "Декор"])
      db.prepare("INSERT INTO categories(name) VALUES(?)").run(name);
    for (const row of [
      [
        1,
        "Кресло Line",
        "Мягкая форма, спокойный оттенок и прочный каркас. Учебный товар.",
        2490000,
        8,
        "chair",
      ],
      [
        2,
        "Лампа Arc",
        "Тёплый свет для рабочего стола и вечернего чтения.",
        890000,
        12,
        "lamp",
      ],
      [
        1,
        "Столик Round",
        "Компактный акцент для вашего пространства.",
        1250000,
        6,
        "table",
      ],
      [
        3,
        "Ваза Form",
        "Лаконичная форма из матовой керамики.",
        390000,
        20,
        "vase",
      ],
      [
        1,
        "Стеллаж Grid",
        "Открытая система для книг и любимых вещей.",
        1890000,
        4,
        "shelf",
      ],
      [
        1,
        "Табурет Soft",
        "Универсальный предмет для любого уголка дома.",
        690000,
        10,
        "stool",
      ],
    ])
      db.prepare(
        "INSERT INTO products(category_id,name,description,price_cents,stock,image) VALUES(?,?,?,?,?,?)",
      ).run(...row);
  }
  app.get("/api/categories", (req, res) =>
    res.json(db.prepare("SELECT * FROM categories ORDER BY id").all()),
  );
  app.get("/api/products", (req, res) => {
    const page = integer(Number(req.query.page || 1), 1, 10000),
      limit = integer(Number(req.query.limit || 12), 1, 50),
      search = text(req.query.q, 100),
      category = req.query.category
        ? integer(Number(req.query.category), 1)
        : 0,
      min = req.query.min ? integer(Number(req.query.min)) : 0,
      max = req.query.max ? integer(Number(req.query.max)) : 100000000;
    if (min > max) fail("Минимальная цена больше максимальной.");
    const where =
        "p.active=1 AND (?=0 OR p.category_id=?) AND p.price_cents BETWEEN ? AND ? AND (p.name LIKE ? OR p.description LIKE ?)",
      args = [
        category,
        category,
        min,
        max,
        "%" + search + "%",
        "%" + search + "%",
      ];
    const sorts = {
        newest: "p.id DESC",
        price_asc: "p.price_cents ASC,p.id",
        price_desc: "p.price_cents DESC,p.id",
      },
      sort = sorts[req.query.sort || "newest"];
    if (!sort) fail("Неизвестная сортировка.");
    const total = db
      .prepare("SELECT COUNT(*) AS count FROM products p WHERE " + where)
      .get(...args).count;
    const items = db
      .prepare(
        "SELECT p.*,c.name AS category FROM products p JOIN categories c ON c.id=p.category_id WHERE " +
          where +
          " ORDER BY " +
          sort +
          " LIMIT ? OFFSET ?",
      )
      .all(...args, limit, (page - 1) * limit);
    res.json({
      items,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  });
  function quote(raw) {
    if (!Array.isArray(raw) || !raw.length || raw.length > 25)
      fail("В корзине должно быть от 1 до 25 позиций.");
    const map = new Map();
    for (const item of raw) {
      const id = integer(item.product_id, 1),
        quantity = integer(item.quantity, 1, 99);
      map.set(id, (map.get(id) || 0) + quantity);
      if (map.get(id) > 99) fail("Слишком большое количество.");
    }
    const lines = [];
    let total = 0;
    for (const [id, quantity] of [...map].sort((a, b) => a[0] - b[0])) {
      const p = db
        .prepare("SELECT * FROM products WHERE id=? AND active=1")
        .get(id);
      if (!p) fail("Один из товаров недоступен.", 409);
      if (p.stock < quantity) fail("Недостаточно товара: " + p.name, 409);
      lines.push({
        product_id: id,
        name: p.name,
        quantity,
        unit_price_cents: p.price_cents,
        image: p.image,
      });
      total += p.price_cents * quantity;
    }
    return { items: lines, total_cents: total };
  }
  app.post("/api/cart/quote", throttle, (req, res) =>
    res.json(quote(req.body.items)),
  );
  app.post("/api/orders", throttle, (req, res) => {
    const name = text(req.body.name, 100, true),
      address = email(req.body.email),
      key = text(req.body.request_key, 100, true);
    if (!/^[a-zA-Z0-9_-]{16,100}$/.test(key))
      fail("Некорректный ключ запроса.");
    const raw = req.body.items;
    if (!Array.isArray(raw)) fail("Корзина не передана.");
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({ name, email: address, items: raw }))
      .digest("hex");
    db.exec("BEGIN IMMEDIATE");
    try {
      const old = db
        .prepare("SELECT * FROM orders WHERE request_key=?")
        .get(key);
      if (old) {
        if (old.request_hash !== fingerprint)
          fail("Этот ключ уже использован с другим содержимым.", 422);
        db.exec("COMMIT");
        return res.json({
          reference: old.reference,
          total_cents: old.total_cents,
          replayed: true,
        });
      }
      const q = quote(raw),
        reference = "FORM-" + randomBytes(4).toString("hex").toUpperCase(),
        r = db
          .prepare(
            "INSERT INTO orders(reference,name,email,total_cents,request_key,request_hash) VALUES(?,?,?,?,?,?)",
          )
          .run(reference, name, address, q.total_cents, key, fingerprint);
      for (const item of q.items) {
        if (
          !db
            .prepare(
              "UPDATE products SET stock=stock-? WHERE id=? AND stock>=?",
            )
            .run(item.quantity, item.product_id, item.quantity).changes
        )
          fail("Остаток изменился. Обновите корзину.", 409);
        db.prepare(
          "INSERT INTO order_items(order_id,product_id,name,quantity,unit_price_cents) VALUES(?,?,?,?,?)",
        ).run(
          r.lastInsertRowid,
          item.product_id,
          item.name,
          item.quantity,
          item.unit_price_cents,
        );
      }
      db.exec("COMMIT");
      res
        .status(201)
        .json({
          reference,
          total_cents: q.total_cents,
          message: "Заявка сохранена. Реальной оплаты нет.",
        });
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  });
  app.get("/api/admin/products", admin, (req, res) =>
    res.json(
      db
        .prepare(
          "SELECT p.*,c.name AS category FROM products p JOIN categories c ON c.id=p.category_id ORDER BY p.id DESC LIMIT 500",
        )
        .all(),
    ),
  );
  function data(b) {
    const category = integer(b.category_id, 1);
    if (!db.prepare("SELECT id FROM categories WHERE id=?").get(category))
      fail("Категория не найдена.");
    if (!IMAGES.includes(b.image)) fail("Выберите локальное изображение.");
    return [
      category,
      text(b.name, 100, true),
      text(b.description, 1500, true),
      integer(b.price_cents),
      integer(b.stock, 0, 100000),
      b.image,
      b.active === false ? 0 : 1,
    ];
  }
  app.post("/api/admin/products", admin, (req, res) => {
    const r = db
      .prepare(
        "INSERT INTO products(category_id,name,description,price_cents,stock,image,active) VALUES(?,?,?,?,?,?,?)",
      )
      .run(...data(req.body));
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  app.put("/api/admin/products/:id", admin, (req, res) => {
    if (
      !db
        .prepare(
          "UPDATE products SET category_id=?,name=?,description=?,price_cents=?,stock=?,image=?,active=? WHERE id=?",
        )
        .run(...data(req.body), req.params.id).changes
    )
      fail("Товар не найден.", 404);
    res.json({ ok: true });
  });
  app.delete("/api/admin/products/:id", admin, (req, res) => {
    if (
      !db.prepare("DELETE FROM products WHERE id=?").run(req.params.id).changes
    )
      fail("Товар не найден.", 404);
    res.json({ ok: true });
  });
  app.get("/api/admin/orders", admin, (req, res) =>
    res.json(
      db
        .prepare(
          "SELECT id,reference,name,email,total_cents,created_at FROM orders ORDER BY id DESC LIMIT 200",
        )
        .all()
        .map((o) => ({
          ...o,
          items: db
            .prepare(
              "SELECT name,quantity,unit_price_cents FROM order_items WHERE order_id=?",
            )
            .all(o.id),
        })),
    ),
  );
  return ctx.finish();
}
if (require.main === module) listen(createApp, 3103);
module.exports = { createApp };
