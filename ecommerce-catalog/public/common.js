"use strict";
const $ = (id) => document.getElementById(id),
  el = (tag, cls, value) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (value != null) n.textContent = value;
    return n;
  };
const rub = Ui.rub;
let csrf = "",
  currentUser = null;
const api = Ui.createApi({ csrf: () => csrf });
function notice(message) {
  $("notice").textContent = message;
  $("notice").hidden = false;
}
function openLogin() {
  $("login-error").textContent = "";
  $("login-dialog").showModal();
}
async function loggedIn(data) {
  csrf = data.csrf;
  currentUser = data.user;
  $("login-dialog").close();
  await loadAdmin();
}
$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-submit").disabled = true;
  try {
    await loggedIn(
      await api("/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email: $("login-email").value,
          password: $("login-password").value,
        }),
      }),
    );
    $("login-password").value = "";
  } catch (error) {
    $("login-error").textContent = error.message;
  } finally {
    $("login-submit").disabled = false;
  }
});
$("close-login").addEventListener("click", () => $("login-dialog").close());
$("admin-link").addEventListener("click", async () => {
  try {
    await loggedIn(await api("/auth/me"));
  } catch (_) {
    openLogin();
  }
});
$("logout").addEventListener("click", async () => {
  try {
    await api("/auth/logout", { method: "POST" });
    csrf = "";
    currentUser = null;
    $("admin-panel").hidden = true;
    $("public-panel").hidden = false;
    Ui.focusView("#public-panel h1", document.title.split("—")[0]);
  } catch (error) {
    notice(error.message);
  }
});
$("back-public").addEventListener("click", () => {
  $("admin-panel").hidden = true;
  $("public-panel").hidden = false;
  Ui.focusView("#public-panel h1", document.title.split("—")[0]);
});
