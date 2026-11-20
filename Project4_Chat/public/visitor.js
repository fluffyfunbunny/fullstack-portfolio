"use strict";
const $ = (id) => document.getElementById(id);
let socket,
  conversation = null,
  messages = new Map();
function setError(message) {
  $("chat-error").textContent = message;
}
function renderMessage(message) {
  if (messages.has(message.id)) return;
  messages.set(message.id, message);
  const row = document.createElement("article");
  row.className = "message" + (message.author === "visitor" ? " mine" : "");
  const author = document.createElement("span");
  author.className = "author";
  author.textContent =
    message.author === "visitor" ? "Вы" : "Команда Northline";
  const body = document.createElement("p");
  body.textContent = message.body;
  const time = document.createElement("time");
  time.textContent = new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(message.created_at.replace(" ", "T") + "Z"));
  row.append(author, body, time);
  $("chat-log").append(row);
  $("chat-log").scrollTop = $("chat-log").scrollHeight;
}
function status(value) {
  conversation.status = value;
  const closed = value !== "open";
  $("closed-status").hidden = !closed;
  $("message-form").hidden = closed;
  $("new-conversation").hidden = !closed;
}
function connect(data) {
  conversation = data.conversation;
  messages = new Map();
  $("chat-log").replaceChildren();
  for (const m of data.messages) renderMessage(m);
  $("intro-view").hidden = true;
  $("conversation-view").hidden = false;
  status(conversation.status);
  if (socket) socket.disconnect();
  socket = io({ transports: ["websocket", "polling"] });
  socket.on("connect", () => {
    $("connection-status").textContent = "Соединение установлено";
    socket.emit("conversation:join", { id: conversation.id }, (r) => {
      if (r.ok) r.messages.forEach(renderMessage);
    });
  });
  socket.on(
    "disconnect",
    () => ($("connection-status").textContent = "Переподключаемся…"),
  );
  socket.on("connect_error", (e) => setError(e.message));
  socket.on("message:new", renderMessage);
  socket.on("conversation:status", (r) => {
    if (r.id === conversation.id) status(r.status);
  });
}
let chatTrigger = null;
function toggle(open) {
  if (open) chatTrigger = document.activeElement;
  $("chat-widget").hidden = !open;
  $("chat-toggle").setAttribute("aria-expanded", String(open));
  if (open)
    $(
      conversation
        ? conversation.status === "open"
          ? "message-input"
          : "new-conversation"
        : "visitor-name",
    ).focus();
  else (chatTrigger?.isConnected ? chatTrigger : $("chat-toggle")).focus();
}
$("chat-widget").addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    toggle(false);
  }
});
$("chat-toggle").addEventListener("click", () =>
  toggle($("chat-widget").hidden),
);
$("hero-chat").addEventListener("click", () => toggle(true));
$("close-chat").addEventListener("click", () => toggle(false));
$("name-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  setError("");
  e.submitter.disabled = true;
  try {
    const r = await fetch("/api/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: $("visitor-name").value }),
    });
    const data = await r.json();
    if (!r.ok) throw Error(data.error);
    connect(data);
    $("message-input").focus();
  } catch (error) {
    setError(error.message);
  } finally {
    e.submitter.disabled = false;
  }
});
$("message-form").addEventListener("submit", (e) => {
  e.preventDefault();
  setError("");
  if (!socket?.connected) {
    setError("Подождите восстановления соединения.");
    return;
  }
  const body = $("message-input").value.trim();
  if (!body) return;
  $("send-message").disabled = true;
  socket
    .timeout(7000)
    .emit(
      "message:send",
      { conversation_id: conversation.id, body, nonce: crypto.randomUUID() },
      (error, result) => {
        $("send-message").disabled = false;
        if (error) {
          setError(
            "Ответ не получен. Проверьте историю перед повторной отправкой.",
          );
          return;
        }
        if (!result.ok) {
          setError(result.error);
          return;
        }
        renderMessage(result.message);
        $("message-input").value = "";
        $("message-input").focus();
      },
    );
});
$("new-conversation").addEventListener("click", () => {
  conversation = null;
  if (socket) socket.disconnect();
  $("intro-view").hidden = false;
  $("conversation-view").hidden = true;
  $("visitor-name").focus();
});
fetch("/api/conversations/me")
  .then(async (r) => {
    if (r.ok) connect(await r.json());
  })
  .catch(() =>
    setError(
      "Не удалось подключиться. Проверьте соединение и обновите страницу.",
    ),
  );
