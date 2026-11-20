"use strict";
let services = [],
  selectedService = null,
  selectedTime = "",
  editServiceId = null,
  slotsRequest = 0;
const dayString = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
function summary() {
  $("booking-summary").textContent = selectedService
    ? `${selectedService.title} · ${selectedService.minutes} мин · ${rub(selectedService.price_cents)}${selectedTime ? " · " + $("date").value + " в " + selectedTime : ""}`
    : "Выберите услугу и время";
}
async function loadServices() {
  services = await api("/services");
  if (!services.length) {
    selectedService = null;
    $("services").textContent = "Сейчас нет доступных услуг.";
    $("slots").replaceChildren();
    $("slot-status").textContent = "Запись временно недоступна.";
    summary();
    return;
  }
  selectedService =
    services.find((s) => s.id === selectedService?.id) || services[0];
  renderServices();
  await loadSlots();
}
function renderServices() {
  $("services").replaceChildren();
  for (const s of services) {
    const b = el(
      "button",
      "service" + (s.id === selectedService?.id ? " selected" : ""),
    );
    b.type = "button";
    b.setAttribute(
      "aria-pressed",
      s.id === selectedService?.id ? "true" : "false",
    );
    b.append(
      el("h3", "", s.title),
      el("p", "", s.description),
      el("strong", "", rub(s.price_cents)),
      el("small", "", s.minutes + " минут"),
    );
    b.addEventListener("click", async () => {
      selectedService = s;
      renderServices();
      try {
        await loadSlots();
      } catch (e) {
        $("slot-status").textContent = e.message;
      }
    });
    $("services").append(b);
  }
}
async function loadSlots() {
  selectedTime = "";
  summary();
  $("slots").replaceChildren();
  $("slot-status").textContent = "Проверяем расписание…";
  if (!selectedService) return;
  const ticket = ++slotsRequest;
  let d;
  try {
    d = await api(
      `/availability?service_id=${selectedService.id}&date=${encodeURIComponent($("date").value)}`,
    );
  } catch (error) {
    if (ticket === slotsRequest) {
      $("slot-status").textContent = error.message;
    }
    return;
  }
  if (ticket !== slotsRequest) return;
  $("slot-status").textContent = d.slots.some((s) => s.available)
    ? "Выберите подходящий слот."
    : "На эту дату свободного времени нет.";
  for (const s of d.slots) {
    const b = el("button", "slot", s.time);
    b.type = "button";
    b.disabled = !s.available;
    b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", () => {
      selectedTime = s.time;
      $("slots")
        .querySelectorAll("button")
        .forEach((n) => {
          const on = n === b;
          n.classList.toggle("selected", on);
          n.setAttribute("aria-pressed", String(on));
        });
      summary();
    });
    $("slots").append(b);
  }
}
$("date").value = new Date(Date.parse(dayString()) + 86400000)
  .toISOString()
  .slice(0, 10);
$("date").min = dayString();
$("date").max = new Date(Date.parse(dayString()) + 90 * 86400000)
  .toISOString()
  .slice(0, 10);
$("date").addEventListener("change", () =>
  loadSlots().catch((e) => ($("slot-status").textContent = e.message)),
);
$("booking-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("booking-error").textContent = "";
  if (!selectedService || !selectedTime) {
    $("booking-error").textContent = "Выберите услугу и время.";
    return;
  }
  $("book-submit").disabled = true;
  try {
    const r = await api("/bookings", {
      method: "POST",
      body: JSON.stringify({
        service_id: selectedService.id,
        date: $("date").value,
        time: selectedTime,
        name: $("name").value,
        email: $("email").value,
        phone: $("phone").value,
      }),
    });
    $("success-message").textContent =
      `${r.service}. Номер ${r.reference}. ${new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", dateStyle: "long", timeStyle: "short" }).format(new Date(r.starts_at))} (Москва).`;
    $("success-dialog").showModal();
    $("booking-form").reset();
    await loadSlots();
  } catch (error) {
    $("booking-error").textContent = error.message;
    try {
      await loadSlots();
    } catch (_) {}
  } finally {
    $("book-submit").disabled = false;
  }
});
$("close-success").addEventListener("click", () => $("success-dialog").close());
$("contact-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const b = e.submitter;
  b.disabled = true;
  try {
    const r = await api("/inquiries", {
      method: "POST",
      body: JSON.stringify({
        name: $("contact-name").value,
        email: $("contact-email").value,
        message: $("contact-message").value,
      }),
    });
    $("contact-status").textContent = r.message;
    $("contact-form").reset();
  } catch (error) {
    $("contact-status").textContent = error.message;
  } finally {
    b.disabled = false;
  }
});
function action(label, fn) {
  const b = el("button", "button secondary", label);
  b.type = "button";
  b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      await fn();
    } catch (error) {
      notice(error.message);
    } finally {
      b.disabled = false;
    }
  });
  return b;
}
async function loadAdmin() {
  const [bookings, allServices, inquiries] = await Promise.all([
    api("/admin/bookings"),
    api("/admin/services"),
    api("/admin/inquiries"),
  ]);
  $("public-panel").hidden = true;
  $("admin-panel").hidden = false;
  Ui.focusView("#admin-panel h1", "Расписание — Точка встречи");
  for (const id of ["bookings-list", "admin-services", "inquiries-list"])
    $(id).replaceChildren();
  for (const b of bookings) {
    const row = el("article", "admin-row"),
      info = el("div"),
      buttons = el("div", "actions");
    info.append(
      el("strong", "", b.service + " · " + b.name),
      el(
        "p",
        "",
        new Intl.DateTimeFormat("ru-RU", {
          timeZone: "Europe/Moscow",
          dateStyle: "short",
          timeStyle: "short",
        }).format(new Date(b.starts_at)) +
          " · " +
          (b.status === "confirmed" ? "Подтверждена" : "Отменена"),
      ),
      el("p", "", b.email + " · " + b.phone + " · " + b.reference),
    );
    if (b.status === "confirmed")
      buttons.append(
        action("Отменить", async () => {
          await api("/admin/bookings/" + b.id, {
            method: "PATCH",
            body: JSON.stringify({ status: "cancelled" }),
          });
          await loadAdmin();
        }),
      );
    else
      buttons.append(
        action("Удалить", async () => {
          if (confirm("Удалить отменённую запись?")) {
            await api("/admin/bookings/" + b.id, { method: "DELETE" });
            await loadAdmin();
          }
        }),
      );
    row.append(info, buttons);
    $("bookings-list").append(row);
  }
  if (!bookings.length) $("bookings-list").textContent = "Записей пока нет.";
  for (const s of allServices) {
    const row = el("article", "admin-row"),
      info = el("div"),
      buttons = el("div", "actions");
    info.append(
      el("strong", "", s.title),
      el(
        "p",
        "",
        s.minutes +
          " мин · " +
          rub(s.price_cents) +
          " · " +
          (s.active ? "Доступна" : "Отключена"),
      ),
    );
    buttons.append(
      action("Изменить", () => editService(s)),
      action("Удалить", async () => {
        if (confirm("Удалить услугу без записей?")) {
          await api("/admin/services/" + s.id, { method: "DELETE" });
          await loadAdmin();
        }
      }),
    );
    row.append(info, buttons);
    $("admin-services").append(row);
  }
  for (const q of inquiries) {
    const row = el("article", "admin-row");
    row.append(
      el("strong", "", q.name + " · " + q.email),
      el("p", "", q.message),
    );
    $("inquiries-list").append(row);
  }
  if (!inquiries.length)
    $("inquiries-list").textContent = "Обращений пока нет.";
}
function editService(s) {
  editServiceId = s?.id || null;
  $("service-form").reset();
  $("service-name").value = s?.title || "";
  $("service-description").value = s?.description || "";
  $("service-minutes").value = s?.minutes || 60;
  $("service-price").value = s ? s.price_cents / 100 : 0;
  $("service-active").checked = s ? Boolean(s.active) : true;
  $("service-error").textContent = "";
  $("service-dialog").showModal();
}
$("new-service").addEventListener("click", () => editService(null));
$("close-service").addEventListener("click", () => $("service-dialog").close());
$("refresh-admin").addEventListener("click", () =>
  loadAdmin().catch((e) => notice(e.message)),
);
$("service-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const submit = e.submitter;
  submit.disabled = true;
  try {
    await api("/admin/services" + (editServiceId ? "/" + editServiceId : ""), {
      method: editServiceId ? "PUT" : "POST",
      body: JSON.stringify({
        title: $("service-name").value,
        description: $("service-description").value,
        minutes: Number($("service-minutes").value),
        price_cents: Math.round(Number($("service-price").value) * 100),
        active: $("service-active").checked,
      }),
    });
    $("service-dialog").close();
    await loadAdmin();
    await loadServices();
  } catch (error) {
    $("service-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
loadServices().catch((e) => {
  $("services").textContent = "Не удалось загрузить услуги.";
  notice(e.message);
});
