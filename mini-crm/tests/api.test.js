"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../server");
let db, server, base;
before(async () => {
  const created = createApp({ dbPath: ":memory:", seed: false });
  db = created.db;
  server = created.app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = "http://127.0.0.1:" + server.address().port;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
});
async function request(
  route,
  { method = "GET", body, auth, headers = {} } = {},
) {
  const response = await fetch(base + "/api" + route, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(auth ? { Cookie: auth.cookie, "X-CSRF-Token": auth.csrf } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  return { response, data };
}
let userNumber = 0;
async function account() {
  const { response, data } = await request("/auth/register", {
    method: "POST",
    body: {
      name: "Test User",
      email: `test${++userNumber}@example.test`,
      password: "TestPassword2026!",
    },
  });
  assert.equal(response.status, 201);
  return {
    cookie: response.headers.get("set-cookie").split(";")[0],
    csrf: data.csrf,
    email: data.user.email,
  };
}
const clientBody = {
  name: "Тестовый клиент",
  company: "Studio",
  email: "client@example.test",
  phone: "",
  notes: "",
};
test("Authentication: registration, protected routes, login, CSRF and logout", async () => {
  assert.equal((await request("/clients")).response.status, 401);
  const auth = await account();
  assert.equal(
    (await request("/auth/me", { auth })).data.user.email,
    auth.email,
  );
  assert.equal(
    (
      await request("/clients", {
        method: "POST",
        auth,
        body: clientBody,
        headers: { "X-CSRF-Token": "invalid" },
      })
    ).response.status,
    403,
  );
  assert.equal(
    (
      await request("/clients", {
        method: "POST",
        auth,
        body: clientBody,
        headers: { Origin: "https://other.example" },
      })
    ).response.status,
    403,
  );
  const wrong = await request("/auth/login", {
    method: "POST",
    body: { email: auth.email, password: "WrongPassword!" },
  });
  assert.equal(wrong.response.status, 401);
  const login = await request("/auth/login", {
    method: "POST",
    body: { email: auth.email, password: "TestPassword2026!" },
  });
  assert.equal(login.response.status, 200);
  assert.match(login.response.headers.get("set-cookie"), /HttpOnly/i);
  assert.match(login.response.headers.get("set-cookie"), /SameSite=Strict/i);
  await request("/auth/logout", { method: "POST", auth });
  assert.equal((await request("/auth/me", { auth })).response.status, 401);
});
test("Client CRUD roundtrip, validation and not found", async () => {
  const auth = await account();
  const created = await request("/clients", {
    method: "POST",
    auth,
    body: clientBody,
  });
  assert.equal(created.response.status, 201);
  const id = created.data.id;
  const update = await request("/clients/" + id, {
    method: "PUT",
    auth,
    body: { ...clientBody, company: "New Company" },
  });
  assert.equal(update.data.company, "New Company");
  assert.equal((await request("/clients", { auth })).data.length, 1);
  assert.equal(
    (
      await request("/clients", {
        method: "POST",
        auth,
        body: { ...clientBody, name: "" },
      })
    ).response.status,
    400,
  );
  assert.equal(
    (await request("/clients/" + id, { method: "DELETE", auth })).response
      .status,
    200,
  );
  assert.equal(
    (await request("/clients/" + id, { method: "PUT", auth, body: clientBody }))
      .response.status,
    404,
  );
});
test("Order CRUD, filtering, money statistics and client referential integrity", async () => {
  const auth = await account(),
    client = (
      await request("/clients", { method: "POST", auth, body: clientBody })
    ).data;
  const body = {
    client_id: client.id,
    title: "Сайт",
    status: "active",
    amount_cents: 125050,
    paid_cents: 50000,
    due_date: "2026-12-10",
    notes: "Приёмка по макету",
  };
  const order = await request("/orders", { method: "POST", auth, body });
  assert.equal(order.response.status, 201);
  const dashboard = (await request("/dashboard", { auth })).data;
  assert.equal(dashboard.revenue_cents, 125050);
  assert.equal(dashboard.received_cents, 50000);
  assert.equal(dashboard.outstanding_cents, 75050);
  assert.equal(dashboard.active_orders, 1);
  assert.equal((await request("/orders?status=new", { auth })).data.length, 0);
  assert.equal(
    (await request("/orders?status=active", { auth })).data.length,
    1,
  );
  assert.equal(
    (await request("/clients/" + client.id, { method: "DELETE", auth }))
      .response.status,
    409,
  );
  const changed = await request("/orders/" + order.data.id, {
    method: "PUT",
    auth,
    body: { ...body, status: "completed", paid_cents: 125050 },
  });
  assert.equal(changed.response.status, 200);
  const done = (await request("/dashboard", { auth })).data;
  assert.equal(done.active_orders, 0);
  assert.equal(done.received_cents, 125050);
  await request("/orders/" + order.data.id, { method: "DELETE", auth });
  assert.equal((await request("/orders", { auth })).data.length, 0);
});
test("Tenant isolation prevents reading or editing another account records", async () => {
  const a = await account(),
    b = await account();
  const client = (
    await request("/clients", { method: "POST", auth: a, body: clientBody })
  ).data;
  assert.equal((await request("/clients", { auth: b })).data.length, 0);
  assert.equal(
    (
      await request("/clients/" + client.id, {
        method: "PUT",
        auth: b,
        body: clientBody,
      })
    ).response.status,
    404,
  );
  assert.equal(
    (await request("/clients/" + client.id, { method: "DELETE", auth: b }))
      .response.status,
    404,
  );
  const body = {
    client_id: client.id,
    title: "Private",
    status: "new",
    amount_cents: 10000,
    paid_cents: 0,
    due_date: "",
    notes: "",
  };
  assert.equal(
    (await request("/orders", { method: "POST", auth: b, body })).response
      .status,
    400,
  );
  const order = (await request("/orders", { method: "POST", auth: a, body }))
    .data;
  assert.equal((await request("/orders", { auth: b })).data.length, 0);
  assert.equal(
    (await request("/orders/" + order.id, { method: "PUT", auth: b, body }))
      .response.status,
    404,
  );
  assert.equal(
    (await request("/orders/" + order.id, { method: "DELETE", auth: b }))
      .response.status,
    404,
  );
});
test("Invalid totals, dates and statuses are rejected on the backend", async () => {
  const auth = await account(),
    client = (
      await request("/clients", { method: "POST", auth, body: clientBody })
    ).data;
  const body = {
    client_id: client.id,
    title: "Test",
    status: "new",
    amount_cents: 10000,
    paid_cents: 0,
    due_date: "",
    notes: "",
  };
  for (const patch of [
    { paid_cents: 10001 },
    { amount_cents: -1 },
    { amount_cents: 1.5 },
    { status: "invalid" },
    { due_date: "2026-02-30" },
  ])
    assert.equal(
      (
        await request("/orders", {
          method: "POST",
          auth,
          body: { ...body, ...patch },
        })
      ).response.status,
      400,
    );
  const duplicate = await request("/auth/register", {
    method: "POST",
    body: { name: "Copy", email: auth.email, password: "TestPassword2026!" },
  });
  assert.equal(duplicate.response.status, 409);
});
test("Static entry works; database and server source are not public", async () => {
  const response = await fetch(base);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Freelance Desk/);
  assert.match(
    response.headers.get("content-security-policy"),
    /script-src 'self'/,
  );
  for (const route of ["/server.js", "/database.sql", "/data/crm.sqlite"])
    assert.equal((await fetch(base + route)).status, 404);
});
