"use strict";
const $ = (id) => document.getElementById(id);
const labels = {
  new: "Новый",
  active: "В работе",
  review: "На проверке",
  completed: "Завершён",
  cancelled: "Отменён",
};
const state = {
  user: null,
  csrf: "",
  clients: [],
  orders: [],
  dashboard: {},
  view: "dashboard",
  editType: "",
  editId: null,
  register: false,
};
const rub = (cents) =>
  new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
    maximumFractionDigits: cents % 100 ? 2 : 0,
  }).format(cents / 100);
let ordersRequest = 0;
function node(tag, cls, value) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (value != null) el.textContent = value;
  return el;
}
function toast(text) {
  $("toast").textContent = text;
}
const api = Ui.createApi({
  csrf: () => state.csrf,
  unauthorized: () => {
    if (state.user) {
      state.user = null;
      showAuth();
    }
  },
});
function showAuth() {
  $("workspace").hidden = true;
  $("auth-view").hidden = false;
  if ($("editor").open) $("editor").close();
  Ui.focusView("#auth-title", "Вход — Freelance Desk");
}
async function enter(data) {
  state.user = data.user;
  state.csrf = data.csrf;
  $("auth-view").hidden = true;
  $("workspace").hidden = false;
  $("user-name").textContent = state.user.name;
  $("user-avatar").textContent = state.user.name.slice(0, 1).toUpperCase();
  await load();
  Ui.focusView("#page-title", "Обзор — Freelance Desk");
}
async function load() {
  const [clients, orders, dashboard] = await Promise.all([
    api("/clients"),
    api("/orders"),
    api("/dashboard"),
  ]);
  state.clients = clients;
  state.orders = orders;
  state.filteredOrders = null;
  state.dashboard = dashboard;
  $("page-error").textContent = "";
  render();
}
function setView(view) {
  state.view = view;
  ["dashboard", "orders", "clients"].forEach((name) => {
    $(name + "-panel").hidden = view !== name;
  });
  document.querySelectorAll("[data-view]").forEach((button) => {
    button.classList.toggle("selected", button.dataset.view === view);
    button.setAttribute(
      "aria-current",
      button.dataset.view === view ? "page" : "false",
    );
  });
  const titles = {
    dashboard: [
      "Обзор",
      "Обзор пространства",
      "Как идут проекты и что требует внимания.",
    ],
    orders: [
      "Заказы",
      "Ваши проекты",
      "Задачи, сроки и оплаты — без потерянных деталей.",
    ],
    clients: [
      "Клиенты",
      "Люди за проектами",
      "Контакты и договорённости в одном месте.",
    ],
  };
  $("breadcrumb").textContent = titles[view][0];
  $("page-title").textContent = titles[view][1];
  $("page-subtitle").textContent = titles[view][2];
  $("primary-create").textContent =
    view === "clients" ? "+ Новый клиент" : "+ Новый заказ";
  Ui.focusView("#page-title", titles[view][0] + " — Freelance Desk");
}
function badge(status) {
  return node("span", "badge " + status, labels[status]);
}
function initials(name) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] || "")
    .join("")
    .toUpperCase();
}
function render() {
  const d = state.dashboard;
  $("nav-order-count").textContent = state.orders.length;
  $("nav-client-count").textContent = state.clients.length;
  $("metric-revenue").textContent = rub(d.revenue_cents || 0);
  $("metric-received").textContent = rub(d.received_cents || 0);
  $("metric-outstanding").textContent = rub(d.outstanding_cents || 0);
  $("metric-active").textContent = d.active_orders || 0;
  $("metric-clients").textContent =
    Ui.plural(d.clients || 0, {
      one: "клиент",
      few: "клиента",
      many: "клиентов",
      other: "клиента",
    }) + " в пространстве";
  $("recent-orders").replaceChildren();
  state.orders.slice(0, 5).forEach((order) => {
    const row = node("article", "recent-row"),
      left = node("div"),
      right = node("div", "right");
    left.append(
      node("h3", "", order.title),
      node("p", "", order.client_company || order.client_name),
    );
    right.append(
      node("strong", "", rub(order.amount_cents)),
      badge(order.status),
    );
    row.append(left, right);
    $("recent-orders").append(row);
  });
  if (!state.orders.length)
    $("recent-orders").append(
      node(
        "p",
        "empty",
        "Добавьте клиента и первый заказ — здесь появится обзор.",
      ),
    );
  $("status-chart").replaceChildren();
  for (const [status, label] of Object.entries(labels)) {
    const count =
        d.statuses?.find((item) => item.status === status)?.count || 0,
      row = node("div", "chart-row"),
      track = node("div", "track"),
      fill = node("div", "track-fill");
    // Native progress avoids inline styles and remains accessible with a strict CSP.
    const progress = document.createElement("progress");
    progress.max = Math.max(1, state.orders.length);
    progress.value = count;
    progress.setAttribute("aria-label", label + ": " + count);
    track.append(progress);
    row.append(node("span", "", label), node("b", "", String(count)), track);
    $("status-chart").append(row);
  }
  $("dashboard-clients").replaceChildren();
  state.clients.slice(0, 4).forEach((client) => {
    const item = node("div", "client-mini"),
      info = node("div");
    info.append(
      node("strong", "", client.name),
      node("small", "", client.company || "Частный клиент"),
    );
    item.append(node("span", "avatar", initials(client.name)), info);
    $("dashboard-clients").append(item);
  });
  if (!state.clients.length)
    $("dashboard-clients").append(
      node("p", "muted", "Клиенты появятся после добавления."),
    );
  renderOrders();
  renderClients();
  setView(state.view);
}
function actions(type, item) {
  const group = node("div", "row-actions"),
    edit = node("button", "", "Изменить"),
    remove = node("button", "danger", "Удалить");
  edit.type = remove.type = "button";
  edit.addEventListener("click", () => openEditor(type, item));
  remove.addEventListener("click", async () => {
    if (
      !confirm(
        "Удалить " +
          (type === "client"
            ? "клиента «" + item.name
            : "заказ «" + item.title) +
          "»? Это действие нельзя отменить.",
      )
    )
      return;
    try {
      await api(
        "/" + (type === "client" ? "clients" : "orders") + "/" + item.id,
        { method: "DELETE" },
      );
      await load();
      toast("Запись удалена");
    } catch (error) {
      $("page-error").textContent = error.message;
    }
  });
  group.append(edit, remove);
  return group;
}
function renderOrders() {
  const query = $("orders-search").value.toLocaleLowerCase("ru"),
    status = $("orders-status").value;
  const orders = (state.filteredOrders || state.orders).filter(
    (order) =>
      (!status || order.status === status) &&
      [order.title, order.client_name, order.client_company].some((value) =>
        value.toLocaleLowerCase("ru").includes(query),
      ),
  );
  $("orders-body").replaceChildren();
  $("orders-empty").hidden = orders.length > 0;
  for (const order of orders) {
    const row = node("tr"),
      project = node("td"),
      phase = node("td"),
      amount = node("td"),
      due = node("td"),
      controls = node("td");
    project.append(
      node("strong", "", order.title),
      node("small", "", order.client_name),
    );
    phase.append(badge(order.status));
    amount.append(
      node("strong", "", rub(order.amount_cents)),
      node("small", "", "Оплачено " + rub(order.paid_cents)),
    );
    due.textContent = order.due_date
      ? new Intl.DateTimeFormat("ru-RU", {
          day: "numeric",
          month: "short",
          timeZone: "UTC",
        }).format(new Date(order.due_date))
      : "Не указан";
    controls.append(actions("order", order));
    row.append(project, phase, amount, due, controls);
    $("orders-body").append(row);
  }
}
function renderClients() {
  const query = $("clients-search").value.toLocaleLowerCase("ru"),
    clients = state.clients.filter((client) =>
      [client.name, client.company, client.email].some((value) =>
        value.toLocaleLowerCase("ru").includes(query),
      ),
    );
  $("clients-grid").replaceChildren();
  $("clients-empty").hidden = clients.length > 0;
  for (const client of clients) {
    const card = node("article", "client-card"),
      contact = node("div", "contact");
    contact.append(
      node("div", "", client.email || "Email не указан"),
      node("div", "", client.phone || "Телефон не указан"),
    );
    card.append(
      node("span", "avatar", initials(client.name)),
      node("h3", "", client.name),
      node("p", "", client.company || "Частный клиент"),
      contact,
    );
    if (client.notes) card.append(node("p", "", client.notes));
    card.append(actions("client", client));
    $("clients-grid").append(card);
  }
}
function openEditor(type, item = null) {
  if (type === "order" && !state.clients.length) {
    setView("clients");
    toast("Сначала добавьте клиента");
    return openEditor("client");
  }
  state.editType = type;
  state.editId = item?.id || null;
  $("editor-form").reset();
  $("editor-error").textContent = "";
  $("client-fields").hidden = type !== "client";
  $("order-fields").hidden = type !== "order";
  document
    .querySelectorAll("#client-fields input, #client-fields textarea")
    .forEach((input) => {
      input.disabled = type !== "client";
    });
  document
    .querySelectorAll(
      "#order-fields input, #order-fields textarea, #order-fields select",
    )
    .forEach((input) => {
      input.disabled = type !== "order";
    });
  $("client-name").required = type === "client";
  $("order-title").required = type === "order";
  $("order-amount").required = type === "order";
  $("editor-title").textContent =
    (item ? "Изменить " : "Новый ") +
    (type === "client" ? (item ? "клиента" : "клиент") : "заказ");
  if (type === "client")
    for (const field of ["name", "company", "email", "phone", "notes"])
      $("client-" + field).value = item?.[field] || "";
  else {
    $("order-client").replaceChildren();
    state.clients.forEach((client) => {
      const option = node(
        "option",
        "",
        client.name + (client.company ? " · " + client.company : ""),
      );
      option.value = client.id;
      $("order-client").append(option);
    });
    $("order-client").value = item?.client_id || state.clients[0].id;
    $("order-title").value = item?.title || "";
    $("order-status").value = item?.status || "new";
    $("order-amount").value = item ? item.amount_cents / 100 : "";
    $("order-paid").value = item ? item.paid_cents / 100 : 0;
    $("order-date").value = item?.due_date || "";
    $("order-notes").value = item?.notes || "";
  }
  $("editor").showModal();
  $(type === "client" ? "client-name" : "order-title").focus();
}
$("auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("auth-error").textContent = "";
  $("auth-submit").disabled = true;
  try {
    await enter(
      await api("/auth/" + (state.register ? "register" : "login"), {
        method: "POST",
        body: JSON.stringify({
          name: $("auth-name").value,
          email: $("auth-email").value,
          password: $("auth-password").value,
        }),
      }),
    );
    $("auth-password").value = "";
  } catch (error) {
    $("auth-error").textContent = error.message;
  } finally {
    $("auth-submit").disabled = false;
  }
});
$("auth-toggle").addEventListener("click", () => {
  state.register = !state.register;
  $("name-row").hidden = !state.register;
  $("auth-name").required = state.register;
  $("auth-title").textContent = state.register
    ? "Ваше новое пространство"
    : "С возвращением";
  $("auth-submit").textContent = state.register
    ? "Создать аккаунт"
    : "Войти в пространство";
  $("auth-toggle").textContent = state.register
    ? "У меня уже есть аккаунт"
    : "Создать новый аккаунт";
  $("auth-password").autocomplete = state.register
    ? "new-password"
    : "current-password";
  $("auth-error").textContent = "";
});
$("demo-fill").addEventListener("click", () => {
  if (state.register) $("auth-toggle").click();
  $("auth-email").value = "demo@studio.local";
  $("auth-password").value = "DemoCRM2026!";
  $("auth-submit").focus();
});
$("logout").addEventListener("click", async () => {
  try {
    await api("/auth/logout", { method: "POST" });
    state.user = null;
    state.csrf = "";
    state.clients = [];
    state.orders = [];
    state.dashboard = {};
    $("auth-error").textContent = "";
    showAuth();
  } catch (error) {
    $("page-error").textContent = error.message;
  }
});
document
  .querySelectorAll("[data-view]")
  .forEach((button) =>
    button.addEventListener("click", () => setView(button.dataset.view)),
  );
$("primary-create").addEventListener("click", () =>
  openEditor(state.view === "clients" ? "client" : "order"),
);
$("show-all-orders").addEventListener("click", () => setView("orders"));
$("show-all-clients").addEventListener("click", () => setView("clients"));
$("orders-search").addEventListener("input", renderOrders);
$("orders-status").addEventListener("change", async () => {
  const ticket = ++ordersRequest;
  try {
    const orders = await api(
      "/orders?status=" + encodeURIComponent($("orders-status").value),
    );
    if (ticket !== ordersRequest) return;
    state.filteredOrders = orders;
    renderOrders();
  } catch (error) {
    if (ticket === ordersRequest) $("page-error").textContent = error.message;
  }
});
$("clients-search").addEventListener("input", renderClients);
["close-editor", "cancel-editor"].forEach((id) =>
  $(id).addEventListener("click", () => $("editor").close()),
);
$("editor-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("save-editor").disabled = true;
  $("editor-error").textContent = "";
  let body;
  if (state.editType === "client")
    body = Object.fromEntries(
      ["name", "company", "email", "phone", "notes"].map((field) => [
        field,
        $("client-" + field).value,
      ]),
    );
  else
    body = {
      title: $("order-title").value,
      client_id: Number($("order-client").value),
      status: $("order-status").value,
      amount_cents: Math.round(Number($("order-amount").value) * 100),
      paid_cents: Math.round(Number($("order-paid").value || 0) * 100),
      due_date: $("order-date").value,
      notes: $("order-notes").value,
    };
  try {
    await api(
      "/" +
        (state.editType === "client" ? "clients" : "orders") +
        (state.editId ? "/" + state.editId : ""),
      { method: state.editId ? "PUT" : "POST", body: JSON.stringify(body) },
    );
    $("editor").close();
    await load();
    toast("Изменения сохранены");
  } catch (error) {
    $("editor-error").textContent = error.message;
  } finally {
    $("save-editor").disabled = false;
  }
});
(async () => {
  try {
    await enter(await api("/auth/me"));
  } catch (error) {
    showAuth();
    if (!/Войдите|Сессия/.test(error.message))
      $("auth-error").textContent = error.message;
  }
})();
