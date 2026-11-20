"use strict";
const $ = (id) => document.getElementById(id);
let csrf = "",
  socket,
  selected = null,
  known = new Set(),
  chooseRequest = 0,
  listRequest = 0,
  sessionGeneration = 0;
const drafts = new Map();
const pendingReplies = new Map();
const api = Ui.createApi({ csrf: () => csrf });
function error(message) {
  $("operator-error").textContent = message;
}
function addMessage(m) {
  if (m.conversation_id !== selected?.id || known.has(m.id)) return;
  known.add(m.id);
  const row = document.createElement("article");
  row.className = "message" + (m.author === "operator" ? " mine" : "");
  const author = document.createElement("span");
  author.className = "author";
  author.textContent =
    m.author === "operator" ? "Вы — оператор" : selected.name;
  const body = document.createElement("p");
  body.textContent = m.body;
  const time = document.createElement("time");
  time.textContent = new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(m.created_at.replace(" ", "T") + "Z"));
  row.append(author, body, time);
  $("operator-log").append(row);
  $("operator-log").scrollTop = $("operator-log").scrollHeight;
}
function refreshSelected() {
  const open = selected?.status === "open";
  $("conversation-title").textContent = selected
    ? selected.name
    : "Выберите диалог";
  $("conversation-status").disabled = !selected;
  $("conversation-status").textContent = open
    ? "Закрыть диалог"
    : "Открыть диалог";
  $("delete-conversation").hidden = !selected || open;
  $("reply-input").disabled = !open;
  $("reply-send").disabled = !open || pendingReplies.has(selected?.id);
}
async function choose(room) {
  const ticket = ++chooseRequest;
  if (selected) drafts.set(selected.id, $("reply-input").value);
  selected = room;
  $("reply-input").value = drafts.get(room.id) || "";
  known = new Set();
  $("operator-log").replaceChildren();
  refreshSelected();
  const history = await api("/admin/conversations/" + room.id + "/messages");
  if (ticket !== chooseRequest || selected?.id !== room.id) return;
  history.forEach(addMessage);
  $("reply-input").focus();
  if (socket.connected)
    socket.emit("conversation:join", { id: room.id }, (r) => {
      if (r.ok) r.messages.forEach(addMessage);
      else error(r.error);
    });
  await list();
}
async function list() {
  const ticket = ++listRequest;
  const rooms = await api("/admin/conversations");
  if (ticket !== listRequest) return;
  const focusedId =
    document.activeElement.closest(".conversation-item")?.dataset.id;
  $("conversation-count").textContent = rooms.length;
  $("conversations").replaceChildren();
  for (const room of rooms) {
    const b = document.createElement("button");
    b.className =
      "conversation-item" + (room.id === selected?.id ? " selected" : "");
    b.setAttribute("aria-pressed", String(room.id === selected?.id));
    b.dataset.id = String(room.id);
    const name = document.createElement("strong");
    name.textContent = room.name;
    const snippet = document.createElement("p");
    snippet.textContent = room.last_message || "Новый разговор";
    const phase = document.createElement("small");
    phase.textContent =
      (room.status === "open" ? "Открыт" : "Закрыт") +
      " · " +
      Ui.plural(room.count, {
        one: "сообщение",
        few: "сообщения",
        many: "сообщений",
        other: "сообщения",
      });
    b.append(name, snippet, phase);
    b.addEventListener("click", () =>
      choose(room).catch((e) => error(e.message)),
    );
    $("conversations").append(b);
  }
  if (focusedId) {
    const replacement = [...$("conversations").children].find(
      (button) => button.dataset.id === focusedId,
    );
    if (replacement) replacement.focus({ preventScroll: true });
    else Ui.focusView(".inbox-heading h2");
  }
  if (!rooms.length)
    $("conversations").textContent =
      "Пока нет обращений. Откройте сайт и начните разговор.";
  if (selected) {
    const fresh = rooms.find((r) => r.id === selected.id);
    if (fresh) selected = fresh;
    else {
      selected = null;
      known = new Set();
      $("operator-log").replaceChildren();
    }
    refreshSelected();
  }
}
async function enter(data) {
  sessionGeneration++;
  csrf = data.csrf;
  $("operator-auth").hidden = true;
  $("operator-workspace").hidden = false;
  $("operator-logout").hidden = false;
  if (socket) socket.disconnect();
  socket = io({ transports: ["websocket", "polling"] });
  socket.on("connect", () => {
    $("operator-connection").textContent = "Соединение установлено";
    if (selected)
      socket.emit("conversation:join", { id: selected.id }, (r) => {
        if (r.ok) r.messages.forEach(addMessage);
      });
  });
  socket.on(
    "disconnect",
    () => ($("operator-connection").textContent = "Переподключаемся…"),
  );
  socket.on("connect_error", (e) => error(e.message));
  socket.on("message:new", addMessage);
  socket.on("conversations:changed", () =>
    list().catch((e) => error(e.message)),
  );
  socket.on("conversation:status", (r) => {
    if (selected?.id === r.id) {
      selected.status = r.status;
      refreshSelected();
    }
  });
  await list();
  Ui.focusView(".inbox-heading h2", "Входящие — Pulse Support");
}
$("operator-login").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-error").textContent = "";
  e.submitter.disabled = true;
  try {
    await enter(
      await api("/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email: $("operator-email").value,
          password: $("operator-password").value,
        }),
      }),
    );
    $("operator-password").value = "";
  } catch (error) {
    $("login-error").textContent = error.message;
  } finally {
    e.submitter.disabled = false;
  }
});
$("reply-form").addEventListener("submit", (e) => {
  e.preventDefault();
  error("");
  if (!selected || selected.status !== "open" || !socket?.connected) {
    error("Выберите открытый диалог и дождитесь соединения.");
    return;
  }
  const roomId = selected.id;
  if (pendingReplies.has(roomId)) return;
  const inputValue = $("reply-input").value;
  const body = inputValue.trim();
  if (!body) return;
  const generation = sessionGeneration;
  drafts.set(roomId, inputValue);
  pendingReplies.set(roomId, inputValue);
  refreshSelected();
  socket.timeout(7000).emit(
    "message:send",
    {
      conversation_id: roomId,
      body,
      nonce: crypto.randomUUID(),
    },
    (err, result) => {
      if (generation !== sessionGeneration) return;
      pendingReplies.delete(roomId);
      refreshSelected();
      if (err || !result.ok) {
        const message = err
          ? "Подтверждение не получено. Проверьте историю перед повтором."
          : result.error;
        if (selected?.id === roomId) error(message);
        else
          Ui.announce(
            "Ответ в другом диалоге не подтверждён. Откройте его и проверьте историю перед повтором.",
          );
        return;
      }
      addMessage(result.message);
      if (drafts.get(roomId) === inputValue) drafts.delete(roomId);
      if (selected?.id === roomId && $("reply-input").value === inputValue) {
        $("reply-input").value = "";
        $("reply-input").focus();
      }
    },
  );
});
$("reply-input").addEventListener("input", () => {
  if (selected) drafts.set(selected.id, $("reply-input").value);
});
$("conversation-status").addEventListener("click", async () => {
  if (!selected) return;
  try {
    await api("/admin/conversations/" + selected.id, {
      method: "PATCH",
      body: JSON.stringify({
        status: selected.status === "open" ? "closed" : "open",
      }),
    });
    await list();
  } catch (e) {
    error(e.message);
  }
});
$("delete-conversation").addEventListener("click", async () => {
  if (selected && confirm("Удалить закрытый диалог и его историю?"))
    try {
      await api("/admin/conversations/" + selected.id, { method: "DELETE" });
      await list();
    } catch (e) {
      error(e.message);
    }
});
$("operator-logout").addEventListener("click", async () => {
  try {
    await api("/auth/logout", { method: "POST" });
    sessionGeneration++;
    chooseRequest++;
    listRequest++;
    drafts.clear();
    pendingReplies.clear();
    socket.disconnect();
    csrf = "";
    selected = null;
    known = new Set();
    $("operator-auth").hidden = false;
    $("operator-workspace").hidden = true;
    $("operator-logout").hidden = true;
    $("conversations").replaceChildren();
    $("operator-log").replaceChildren();
    Ui.focusView("#operator-auth h1", "Вход — Pulse Support");
  } catch (e) {
    error(e.message);
  }
});
api("/auth/me")
  .then(enter)
  .catch(() => {});
