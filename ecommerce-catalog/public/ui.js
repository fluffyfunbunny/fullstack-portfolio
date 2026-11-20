/* Shared interface foundation. Each project keeps its own copy and runs independently. */
(() => {
  "use strict";
  const number = new Intl.PluralRules("ru-RU");
  const currency = new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });

  function createApi({ csrf = () => "", unauthorized = () => {} } = {}) {
    return async function api(url, options = {}) {
      let response;
      try {
        response = await fetch("/api" + url, {
          credentials: "same-origin",
          ...options,
          signal: options.signal || AbortSignal.timeout(15000),
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrf(),
            ...options.headers,
          },
        });
      } catch (error) {
        if (options.signal?.aborted) throw error;
        throw new Error(
          "Нет ответа от сервера. Проверьте соединение и повторите действие.",
        );
      }
      let data;
      try {
        data = await response.json();
      } catch {
        throw new Error(
          "Не удалось прочитать ответ. Обновите страницу и повторите действие.",
        );
      }
      if (!response.ok) {
        if (response.status === 401) unauthorized();
        throw new Error(
          data.error ||
            "Не удалось выполнить действие. Обновите страницу и повторите.",
        );
      }
      return data;
    };
  }

  function focusView(selector, title) {
    const target = document.querySelector(selector);
    if (title) document.title = title;
    if (!target || target.closest("[hidden]")) return;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }

  function plural(value, forms) {
    return `${value} ${forms[number.select(value)] || forms.other}`;
  }
  function announce(message) {
    document.getElementById("ui-status").textContent = message;
  }

  window.Ui = Object.freeze({
    createApi,
    focusView,
    plural,
    announce,
    rub: (cents) => currency.format(cents / 100),
  });

  document.querySelector(".skip-link").addEventListener("click", (event) => {
    event.preventDefault();
    const target = [...document.querySelectorAll('main, [role="main"]')].find(
      (node) => !node.closest("[hidden]") && node.getClientRects().length,
    );
    if (target) {
      target.tabIndex = -1;
      target.focus();
      target.scrollIntoView({ block: "start" });
    }
  });

  document.querySelectorAll("input, select, textarea").forEach((field) => {
    field.addEventListener("invalid", () =>
      field.setAttribute("aria-invalid", "true"),
    );
    field.addEventListener("input", () => {
      if (field.validity.valid) field.removeAttribute("aria-invalid");
    });
  });
  document.querySelectorAll(".table-wrap").forEach((container) => {
    container.tabIndex = 0;
    container.setAttribute("role", "region");
    container.setAttribute(
      "aria-label",
      "Таблица. Если все столбцы не видны, прокрутите по горизонтали.",
    );
  });
})();
