"use strict";
const $ = (id) => document.getElementById(id),
  el = (tag, cls, value) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (value != null) n.textContent = value;
    return n;
  },
  rub = Ui.rub;
let csrf = "",
  user = null,
  currentView = "dashboard",
  page = 1,
  pages = 1,
  userRows = [],
  editingId = null,
  searchTimer,
  usersRequest = 0;
const api = Ui.createApi({
  csrf: () => csrf,
  unauthorized: () => {
    if (user) showAuth();
  },
});
function showAuth() {
  usersRequest++;
  user = null;
  csrf = "";
  $("auth-view").hidden = false;
  $("app-view").hidden = true;
  $("users-body").replaceChildren();
  if ($("user-dialog").open) $("user-dialog").close();
  Ui.focusView("#login-form h2", "Вход — Atlas");
}
function toast(message) {
  $("toast").textContent = message;
}
async function enter(data) {
  user = data.user;
  csrf = data.csrf;
  $("auth-view").hidden = true;
  $("app-view").hidden = false;
  $("user-name").textContent = user.name;
  $("avatar").textContent = user.name[0].toUpperCase();
  $("user-role").textContent = user.role === "admin" ? "Admin" : "Manager";
  $("role-label").textContent = user.role === "admin" ? "ADMIN" : "MANAGER";
  $("role-description").textContent =
    user.role === "admin"
      ? "Статистика и управление пользователями"
      : "Обзор и статистика. Управление командой доступно Admin.";
  $("users-nav").hidden = user.role !== "admin";
  currentView = "dashboard";
  await loadDashboard();
  view("dashboard");
}
async function loadDashboard() {
  const [d, activity] = await Promise.all([
    api("/dashboard"),
    api("/activity"),
  ]);
  $("metric-earned").textContent = rub(d.projects.earned_cents || 0);
  $("metric-projects").textContent = d.projects.active || 0;
  $("metric-users").textContent = d.users.active || 0;
  $("metric-user-total").textContent =
    "Всего " + d.users.total + " в пространстве";
  $("metric-blocked").textContent = d.users.blocked || 0;
  $("revenue-chart").replaceChildren();
  const max = Math.max(1, ...d.months.map((m) => m.amount_cents));
  for (const m of d.months) {
    const row = el("div", "revenue-row"),
      progress = el("progress");
    progress.max = max;
    progress.value = m.amount_cents;
    const label = new Intl.DateTimeFormat("ru-RU", {
      month: "short",
      timeZone: "UTC",
    }).format(new Date(m.month + "-01"));
    progress.setAttribute("aria-label", label + ": " + rub(m.amount_cents));
    row.append(
      el("span", "", label),
      progress,
      el("strong", "", rub(m.amount_cents)),
    );
    $("revenue-chart").append(row);
  }
  $("status-chart").replaceChildren();
  for (const [status, label] of Object.entries({
    active: "В работе",
    review: "На проверке",
    completed: "Завершены",
  })) {
    const count = d.statuses.find((s) => s.status === status)?.count || 0,
      row = el("div", "status-row"),
      progress = el("progress");
    progress.max = Math.max(1, d.projects.total);
    progress.value = count;
    progress.setAttribute("aria-label", label + ": " + count);
    row.append(el("span", "", label), el("b", "", count), progress);
    $("status-chart").append(row);
  }
  $("activity-list").replaceChildren();
  for (const a of activity) {
    const row = el("article", "activity-row"),
      info = el("div");
    info.append(el("b", "", a.action), el("small", "", a.target_name));
    row.append(el("span", "activity-icon", "✓"), info);
    if (a.created_at)
      row.append(
        el(
          "time",
          "",
          new Intl.DateTimeFormat("ru-RU", { dateStyle: "short" }).format(
            new Date(a.created_at.replace(" ", "T") + "Z"),
          ),
        ),
      );
    $("activity-list").append(row);
  }
}
async function view(name) {
  if (name === "users" && user?.role !== "admin") return;
  currentView = name;
  $("dashboard-panel").hidden = name !== "dashboard";
  $("users-panel").hidden = name !== "users";
  $("breadcrumb").textContent = name === "dashboard" ? "Обзор" : "Пользователи";
  $("page-title").textContent =
    name === "dashboard" ? "Обзор пространства" : "Ваша команда";
  $("page-subtitle").textContent =
    name === "dashboard"
      ? "Команда, проекты и динамика работы."
      : "Роли, статусы и доступ к рабочему пространству.";
  document.querySelectorAll("[data-view]").forEach((b) => {
    b.classList.toggle("selected", b.dataset.view === name);
    b.setAttribute("aria-current", b.dataset.view === name ? "page" : "false");
  });
  Ui.focusView(
    "#page-title",
    (name === "users" ? "Пользователи" : "Обзор") + " — Atlas",
  );
  if (name === "users")
    try {
      await loadUsers();
    } catch (e) {
      $("page-error").textContent = e.message;
    }
}
async function loadUsers() {
  if (user?.role !== "admin") return;
  const ticket = ++usersRequest;
  const data = await api(
    "/users?page=" +
      page +
      "&limit=10&q=" +
      encodeURIComponent($("user-search").value),
  );
  if (ticket !== usersRequest || user?.role !== "admin") return;
  userRows = data.items;
  pages = data.pagination.pages;
  $("users-body").replaceChildren();
  $("users-empty").hidden = Boolean(userRows.length);
  for (const row of userRows) {
    const tr = el("tr"),
      identity = el("td"),
      role = el("td"),
      status = el("td"),
      date = el("td"),
      actions = el("td"),
      buttons = el("div", "row-actions");
    identity.append(el("b", "", row.name), el("small", "", row.email));
    role.append(
      el("span", "badge role", row.role === "admin" ? "Admin" : "Manager"),
    );
    status.append(
      el(
        "span",
        "badge " + row.status,
        row.status === "active" ? "Активен" : "Заблокирован",
      ),
    );
    date.textContent = new Intl.DateTimeFormat("ru-RU", {
      dateStyle: "short",
    }).format(new Date(row.created_at.replace(" ", "T") + "Z"));
    const edit = el("button", "", "Изменить"),
      remove = el("button", "danger", "Удалить");
    edit.addEventListener("click", () => openUser(row));
    remove.disabled = row.id === user.id;
    remove.addEventListener("click", async () => {
      if (
        confirm("Удалить аккаунт «" + row.name + "»? Действие нельзя отменить.")
      )
        try {
          await api("/users/" + row.id, { method: "DELETE" });
          await loadUsers();
          await loadDashboard();
          toast("Пользователь удалён");
        } catch (e) {
          $("page-error").textContent = e.message;
        }
    });
    buttons.append(edit, remove);
    actions.append(buttons);
    tr.append(identity, role, status, date, actions);
    $("users-body").append(tr);
  }
  $("page-number").textContent = pages
    ? "Страница " + page + " из " + pages
    : "Нет результатов";
  $("prev-page").disabled = page <= 1;
  $("next-page").disabled = page >= pages;
}
function openUser(row) {
  editingId = row?.id || null;
  $("user-form").reset();
  $("user-error").textContent = "";
  $("user-dialog-title").textContent = row
    ? "Изменить пользователя"
    : "Новый пользователь";
  $("edit-name").value = row?.name || "";
  $("edit-email").value = row?.email || "";
  $("edit-role").value = row?.role || "manager";
  $("edit-status").value = row?.status || "active";
  $("edit-role").disabled = row?.id === user.id;
  $("edit-status").disabled = row?.id === user.id;
  $("edit-password").required = !row;
  $("password-hint").textContent = row
    ? "Оставьте пустым, чтобы сохранить пароль. Новый пароль завершит сессии пользователя."
    : "Минимум 10 символов.";
  $("user-dialog").showModal();
  $("edit-name").focus();
}
$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-error").textContent = "";
  $("login-submit").disabled = true;
  try {
    await enter(
      await api("/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email: $("email").value,
          password: $("password").value,
        }),
      }),
    );
    $("password").value = "";
  } catch (error) {
    $("login-error").textContent = error.message;
  } finally {
    $("login-submit").disabled = false;
  }
});
for (const role of ["admin", "manager"])
  $("demo-" + role).addEventListener("click", () => {
    $("email").value = role + "@demo.local";
    $("password").value =
      role === "admin" ? "DemoAdmin2026!" : "DemoManager2026!";
    $("login-submit").focus();
  });
document
  .querySelectorAll("[data-view]")
  .forEach((b) => b.addEventListener("click", () => view(b.dataset.view)));
$("logout").addEventListener("click", async () => {
  try {
    await api("/auth/logout", { method: "POST" });
    showAuth();
  } catch (e) {
    $("page-error").textContent = e.message;
  }
});
$("refresh").addEventListener("click", async () => {
  try {
    $("page-error").textContent = "";
    await loadDashboard();
    if (currentView === "users") await loadUsers();
    toast("Данные обновлены");
  } catch (e) {
    $("page-error").textContent = e.message;
  }
});
$("user-search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    page = 1;
    loadUsers().catch((e) => ($("page-error").textContent = e.message));
  }, 250);
});
$("prev-page").addEventListener("click", () => {
  if (page > 1) {
    page--;
    loadUsers().catch((e) => ($("page-error").textContent = e.message));
  }
});
$("next-page").addEventListener("click", () => {
  if (page < pages) {
    page++;
    loadUsers().catch((e) => ($("page-error").textContent = e.message));
  }
});
$("add-user").addEventListener("click", () => openUser());
for (const id of ["close-user", "cancel-user"])
  $(id).addEventListener("click", () => $("user-dialog").close());
$("user-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("save-user").disabled = true;
  $("user-error").textContent = "";
  try {
    await api("/users" + (editingId ? "/" + editingId : ""), {
      method: editingId ? "PUT" : "POST",
      body: JSON.stringify({
        name: $("edit-name").value,
        email: $("edit-email").value,
        role: $("edit-role").value,
        status: $("edit-status").value,
        password: $("edit-password").value,
      }),
    });
    $("user-dialog").close();
    await loadUsers();
    await loadDashboard();
    toast("Изменения сохранены");
  } catch (e) {
    $("user-error").textContent = e.message;
  } finally {
    $("save-user").disabled = false;
  }
});
api("/auth/me")
  .then(enter)
  .catch(() => showAuth());
