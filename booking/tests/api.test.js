const { test, before, after } = require("node:test"),
  assert = require("node:assert/strict"),
  { createApp, today } = require("../server");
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
const future = () =>
  new Date(Date.parse(today()) + 3 * 86400000).toISOString().slice(0, 10);
test("Services and valid slots; invalid dates rejected", async () => {
  assert.equal((await req("/services")).data.length, 3);
  const r = await req("/availability?service_id=1&date=" + future());
  assert.equal(r.status, 200);
  assert.ok(r.data.slots.find((s) => s.time === "10:00").available);
  assert.equal(
    (await req("/availability?service_id=1&date=2026-02-30")).status,
    400,
  );
});
test("Overlapping durations and simultaneous reservation attempts are guarded", async () => {
  const payload = {
    service_id: 3,
    date: future(),
    time: "10:00",
    name: "Тест",
    email: "test@example.test",
    phone: "000",
  };
  const results = await Promise.all([
    req("/bookings", "POST", payload),
    req("/bookings", "POST", payload),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  const overlapping = await req("/bookings", "POST", {
    ...payload,
    service_id: 1,
    time: "11:00",
  });
  assert.equal(overlapping.status, 409);
  const next = await req("/bookings", "POST", {
    ...payload,
    service_id: 1,
    time: "12:00",
  });
  assert.equal(next.status, 201);
});
test("Private contacts require auth; CSRF; cancellation frees interval; deletion", async () => {
  assert.equal((await req("/admin/bookings")).status, 401);
  const list = await req("/admin/bookings", "GET", undefined, true);
  assert.ok(list.data.length);
  const id = list.data[0].id;
  assert.equal(
    (
      await req(
        "/admin/bookings/" + id,
        "PATCH",
        { status: "cancelled" },
        true,
        { "X-CSRF-Token": "bad" },
      )
    ).status,
    403,
  );
  assert.equal(
    (await req("/admin/bookings/" + id, "DELETE", undefined, true)).status,
    409,
  );
  assert.equal(
    (await req("/admin/bookings/" + id, "PATCH", { status: "cancelled" }, true))
      .status,
    200,
  );
  assert.equal(
    (await req("/admin/bookings/" + id, "DELETE", undefined, true)).status,
    200,
  );
});
test("Service CRUD and inquiry form persist in SQLite", async () => {
  let r = await req(
    "/admin/services",
    "POST",
    {
      title: "Тестовая услуга",
      description: "Описание",
      minutes: 45,
      price_cents: 250000,
    },
    true,
  );
  assert.equal(r.status, 201);
  const id = r.data.id;
  assert.equal(
    (
      await req(
        "/admin/services/" + id,
        "PUT",
        {
          title: "Обновлено",
          description: "Описание",
          minutes: 30,
          price_cents: 120000,
          active: false,
        },
        true,
      )
    ).status,
    200,
  );
  assert.equal(
    (await req("/admin/services/" + id, "DELETE", undefined, true)).status,
    200,
  );
  assert.equal(
    (
      await req("/inquiries", "POST", {
        name: "Тест",
        email: "test@example.test",
        message: "Вопрос",
      })
    ).status,
    201,
  );
  assert.equal(
    (await req("/admin/inquiries", "GET", undefined, true)).data[0].message,
    "Вопрос",
  );
});
