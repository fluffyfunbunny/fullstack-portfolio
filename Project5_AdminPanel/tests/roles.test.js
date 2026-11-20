const { test, before, after } = require("node:test"),
  assert = require("node:assert/strict"),
  { createApp } = require("../server");
let server, db, base, admin, manager;
async function req(route, method = "GET", body, auth) {
  const r = await fetch(base + "/api" + route, {
    method,
    headers: { "Content-Type": "application/json", ...auth },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json(), headers: r.headers };
}
async function login(email, password) {
  const r = await req("/auth/login", "POST", { email, password });
  assert.equal(r.status, 200);
  return {
    Cookie: r.headers.get("set-cookie").split(";")[0],
    "X-CSRF-Token": r.data.csrf,
  };
}
before(async () => {
  const c = createApp({ dbPath: ":memory:" });
  db = c.db;
  server = c.app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = "http://127.0.0.1:" + server.address().port;
  admin = await login("admin@demo.local", "DemoAdmin2026!");
  manager = await login("manager@demo.local", "DemoManager2026!");
});
after(async () => {
  await new Promise((r) => server.close(r));
  db.close();
});
const body = {
  name: "Тестовый пользователь",
  email: "test@example.test",
  role: "manager",
  status: "active",
  password: "NewPassword2026!",
};
test("Manager sees statistics but all user API routes return 403", async () => {
  assert.equal(
    (await req("/dashboard", "GET", undefined, manager)).status,
    200,
  );
  assert.equal((await req("/users", "GET", undefined, manager)).status, 403);
  for (const [route, method] of [
    ["/users", "POST"],
    ["/users/1", "PUT"],
    ["/users/1", "DELETE"],
  ])
    assert.equal((await req(route, method, body, manager)).status, 403);
  assert.equal((await req("/dashboard")).status, 401);
});
test("Admin creates, edits, blocks, unblocks and deletes a user; sessions revoked", async () => {
  const created = await req("/users", "POST", body, admin);
  assert.equal(created.status, 201);
  assert.equal(created.data.password_hash, undefined);
  const id = created.data.id,
    newSession = await login(body.email, body.password);
  assert.equal(
    (await req("/dashboard", "GET", undefined, newSession)).status,
    200,
  );
  assert.equal(
    (
      await req(
        "/users/" + id,
        "PUT",
        { ...body, status: "blocked", password: "" },
        admin,
      )
    ).status,
    200,
  );
  assert.equal(
    (await req("/dashboard", "GET", undefined, newSession)).status,
    401,
  );
  assert.equal(
    (
      await req("/auth/login", "POST", {
        email: body.email,
        password: body.password,
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await req(
        "/users/" + id,
        "PUT",
        { ...body, name: "Обновлён", password: "" },
        admin,
      )
    ).status,
    200,
  );
  const list = await req("/users?q=Обновлён", "GET", undefined, admin);
  assert.equal(list.data.items.length, 1);
  assert.equal(list.data.items[0].name, "Обновлён");
  assert.equal(
    (await req("/users/" + id, "DELETE", undefined, admin)).status,
    200,
  );
  assert.equal(
    (await req("/users/" + id, "DELETE", undefined, admin)).status,
    404,
  );
});
test("Admin cannot delete, downgrade or block self; CSRF and invalid roles guarded", async () => {
  assert.equal((await req("/users/1", "DELETE", undefined, admin)).status, 409);
  assert.equal(
    (
      await req(
        "/users/1",
        "PUT",
        { ...body, email: "admin@demo.local", role: "manager" },
        admin,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await req(
        "/users/1",
        "PUT",
        {
          ...body,
          email: "admin@demo.local",
          role: "admin",
          status: "blocked",
        },
        admin,
      )
    ).status,
    409,
  );
  assert.equal(
    (await req("/users", "POST", { ...body, role: "owner" }, admin)).status,
    400,
  );
  assert.equal(
    (await req("/users", "POST", body, { Cookie: admin.Cookie })).status,
    403,
  );
});
test("Pagination, safe response and dashboard numeric aggregates", async () => {
  const r = await req("/users?page=1&limit=2", "GET", undefined, admin);
  assert.equal(r.status, 200);
  assert.equal(r.data.items.length, 2);
  assert.ok(r.data.pagination.total >= 5);
  assert.ok(r.data.items.every((u) => !("password_hash" in u)));
  const d = await req("/dashboard", "GET", undefined, manager);
  assert.equal(d.data.months.length, 6);
  assert.ok(d.data.projects.earned_cents > 0);
  assert.equal(
    (await req("/users?limit=1000", "GET", undefined, admin)).status,
    400,
  );
});
