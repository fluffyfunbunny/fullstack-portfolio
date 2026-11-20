const { test, before, after } = require("node:test"),
  assert = require("node:assert/strict"),
  { createApp } = require("../server");
let server, db, base, auth;
async function req(route, method = "GET", body, admin = false, extra = {}) {
  const r = await fetch(base + "/api" + route, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(admin ? auth : {}),
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json(), headers: r.headers };
}
before(async () => {
  const c = createApp({ dbPath: ":memory:" });
  db = c.db;
  server = c.app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = "http://127.0.0.1:" + server.address().port;
  const r = await req("/auth/login", "POST", {
    email: "admin@demo.local",
    password: "DemoAdmin2026!",
  });
  assert.equal(r.status, 200);
  auth = {
    Cookie: r.headers.get("set-cookie").split(";")[0],
    "X-CSRF-Token": r.data.csrf,
  };
});
after(async () => {
  await new Promise((r) => server.close(r));
  db.close();
});
test("API category, text, price, sort and pagination filters", async () => {
  const r = await req(
    "/products?category=1&min=700000&max=2000000&sort=price_asc&limit=1",
  );
  assert.equal(r.status, 200);
  assert.equal(r.data.items.length, 1);
  assert.equal(r.data.items[0].name, "Столик Round");
  assert.equal(r.data.pagination.total, 2);
  assert.equal((await req("/products?q=Arc")).data.items[0].name, "Лампа Arc");
  assert.equal((await req("/products?sort=DROP%20TABLE")).status, 400);
  assert.equal((await req("/products?limit=1000")).status, 400);
});
test("Cart ignores client price and computes amount from database", async () => {
  const r = await req("/cart/quote", "POST", {
    items: [{ product_id: 1, quantity: 2, price_cents: 1 }],
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.total_cents, 4980000);
  assert.equal(
    (
      await req("/cart/quote", "POST", {
        items: [{ product_id: 1, quantity: 99 }],
      })
    ).status,
    409,
  );
});
test("Order persistence, stock decrement, idempotent replay and mismatched key", async () => {
  const body = {
    name: "Тест",
    email: "test@example.test",
    items: [{ product_id: 2, quantity: 1 }],
    request_key: "portfolio-test-order-0001",
  };
  const first = await req("/orders", "POST", body);
  assert.equal(first.status, 201);
  const replay = await req("/orders", "POST", body);
  assert.equal(replay.status, 200);
  assert.equal(replay.data.reference, first.data.reference);
  assert.equal((await req("/products?q=Arc")).data.items[0].stock, 11);
  assert.equal(
    (await req("/orders", "POST", { ...body, name: "Другой" })).status,
    422,
  );
  assert.equal((await req("/admin/orders")).status, 401);
  assert.equal(
    (await req("/admin/orders", "GET", undefined, true)).data[0].items[0].name,
    "Лампа Arc",
  );
});
test("Product CRUD, CSRF and protected administration", async () => {
  const body = {
    category_id: 1,
    name: "Тестовый товар",
    description: "Описание",
    price_cents: 10000,
    stock: 1,
    image: "chair",
    active: true,
  };
  assert.equal((await req("/admin/products", "POST", body)).status, 401);
  assert.equal(
    (
      await req("/admin/products", "POST", body, true, {
        "X-CSRF-Token": "bad",
      })
    ).status,
    403,
  );
  const created = await req("/admin/products", "POST", body, true);
  assert.equal(created.status, 201);
  const id = created.data.id;
  assert.equal(
    (
      await req(
        "/admin/products/" + id,
        "PUT",
        { ...body, name: "Обновлено" },
        true,
      )
    ).status,
    200,
  );
  assert.equal(
    (await req("/admin/products/" + id, "DELETE", undefined, true)).status,
    200,
  );
  assert.equal(
    (
      await req(
        "/admin/products",
        "POST",
        { ...body, image: "https://evil.test/x.svg" },
        true,
      )
    ).status,
    400,
  );
});
