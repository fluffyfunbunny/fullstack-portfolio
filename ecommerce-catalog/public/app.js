"use strict";
let page = 1,
  pages = 1,
  queryNumber = 0,
  categories = [],
  cart = {},
  cartQuote = null,
  editProductId = null,
  requestKey = "",
  searchTimer,
  cartRequest = 0;
try {
  const stored = JSON.parse(localStorage.getItem("form.cart.v1") || "{}");
  if (stored && typeof stored === "object" && !Array.isArray(stored))
    for (const [id, quantity] of Object.entries(stored))
      if (
        /^\d+$/.test(id) &&
        Number.isSafeInteger(quantity) &&
        quantity > 0 &&
        quantity <= 99
      )
        cart[id] = quantity;
  requestKey = localStorage.getItem("form.order-key") || "";
} catch (_) {
  notice("Не удалось прочитать корзину. Можно собрать её заново.");
}
function persistCart() {
  cartQuote = null;
  requestKey = "";
  try {
    localStorage.setItem("form.cart.v1", JSON.stringify(cart));
    localStorage.removeItem("form.order-key");
  } catch (_) {
    notice(
      "Хранилище браузера недоступно: корзина сохранится только до закрытия страницы.",
    );
  }
  updateCount();
}
function updateCount() {
  $("cart-count").textContent = Object.values(cart).reduce((a, b) => a + b, 0);
}
const cartItems = () =>
  Object.entries(cart).map(([id, quantity]) => ({
    product_id: Number(id),
    quantity,
  }));
async function loadProducts() {
  const ticket = ++queryNumber,
    params = new URLSearchParams({
      page,
      limit: 6,
      sort: $("sort").value,
      q: $("search").value,
    });
  if ($("category").value) params.set("category", $("category").value);
  if ($("min-price").value)
    params.set("min", Math.round(Number($("min-price").value) * 100));
  if ($("max-price").value)
    params.set("max", Math.round(Number($("max-price").value) * 100));
  $("products").setAttribute("aria-busy", "true");
  try {
    const data = await api("/products?" + params);
    if (ticket !== queryNumber) return;
    pages = data.pagination.pages;
    $("product-count").textContent =
      Ui.plural(data.pagination.total, {
        one: "предмет",
        few: "предмета",
        many: "предметов",
        other: "предмета",
      }) + " в коллекции";
    $("products").replaceChildren();
    for (const p of data.items) {
      const card = el("article", "product"),
        image = el("div", "product-image"),
        img = el("img"),
        info = el("div", "product-info"),
        detail = el("div"),
        button = el("button", "", p.stock ? "В корзину" : "Нет в наличии");
      img.src = "images/" + p.image + ".svg";
      img.alt = p.name;
      img.loading = "lazy";
      image.append(img, el("span", "product-category", p.category));
      detail.append(
        el("h3", "", p.name),
        el("p", "", p.description),
        el("strong", "", rub(p.price_cents)),
      );
      button.type = "button";
      button.disabled = !p.stock;
      button.addEventListener("click", () => {
        if ((cart[p.id] || 0) >= Math.min(p.stock, 99)) {
          notice("Больше товара сейчас нет в наличии.");
          return;
        }
        cart[p.id] = (cart[p.id] || 0) + 1;
        persistCart();
        notice(p.name + " добавлен в корзину");
      });
      info.append(detail, button);
      card.append(image, info);
      $("products").append(card);
    }
    if (!data.items.length)
      $("products").append(
        el(
          "p",
          "empty",
          "По этим фильтрам ничего не найдено. Попробуйте изменить условия.",
        ),
      );
    $("page-label").textContent = pages
      ? "Страница " + page + " из " + pages
      : "Нет результатов";
    $("prev-page").disabled = page <= 1;
    $("next-page").disabled = page >= pages;
  } catch (error) {
    if (ticket === queryNumber) {
      $("products").replaceChildren(el("p", "error", error.message));
    }
  } finally {
    if (ticket === queryNumber)
      $("products").setAttribute("aria-busy", "false");
  }
}
function localCartLine(id, quantity) {
  const row = el("div", "cart-line"),
    info = el("div"),
    remove = el("button", "remove-line", "Убрать");
  info.append(
    el("h3", "", "Товар #" + id),
    el("p", "", quantity + " шт. — проверьте доступность"),
  );
  remove.type = "button";
  remove.addEventListener("click", () => {
    delete cart[id];
    persistCart();
    loadCart();
  });
  row.append(info, remove);
  return row;
}
async function loadCart() {
  const ticket = ++cartRequest;
  $("cart-error").textContent = "";
  $("checkout-result").textContent = "";
  $("cart-lines").replaceChildren();
  $("checkout-submit").disabled = true;
  cartQuote = null;
  if (!Object.keys(cart).length) {
    $("cart-lines").append(
      el(
        "p",
        "subtle",
        "Корзина пока пуста. Найдите свой предмет в коллекции.",
      ),
    );
    $("cart-total").textContent = "";
    return;
  }
  try {
    const q = await api("/cart/quote", {
      method: "POST",
      body: JSON.stringify({ items: cartItems() }),
    });
    if (ticket !== cartRequest) return;
    cartQuote = q;
    for (const item of q.items) {
      const row = el("div", "cart-line"),
        img = el("img"),
        info = el("div"),
        quantity = el("div", "quantity"),
        remove = el("button", "remove-line", "Убрать");
      img.src = "images/" + item.image + ".svg";
      img.alt = item.name;
      info.append(
        el("h3", "", item.name),
        el("p", "", rub(item.unit_price_cents)),
      );
      for (const [mark, delta] of [
        ["−", -1],
        ["+", 1],
      ]) {
        const b = el("button", "", mark);
        b.type = "button";
        b.setAttribute(
          "aria-label",
          (delta > 0 ? "Увеличить" : "Уменьшить") + " количество " + item.name,
        );
        b.addEventListener("click", () => {
          const next = cart[item.product_id] + delta;
          if (next < 1) delete cart[item.product_id];
          else if (next <= 99) cart[item.product_id] = next;
          persistCart();
          loadCart();
        });
        if (delta < 0) quantity.append(b, el("span", "", item.quantity));
        else quantity.append(b);
      }
      remove.type = "button";
      remove.addEventListener("click", () => {
        delete cart[item.product_id];
        persistCart();
        loadCart();
      });
      info.append(quantity);
      row.append(img, info, remove);
      $("cart-lines").append(row);
    }
    $("cart-total").textContent = "Итого " + rub(q.total_cents);
    $("checkout-submit").disabled = false;
  } catch (error) {
    if (ticket !== cartRequest) return;
    $("cart-error").textContent = error.message;
    $("cart-total").textContent = "Итог недоступен до обновления корзины";
    for (const [id, q] of Object.entries(cart))
      $("cart-lines").append(localCartLine(id, q));
  }
}
$("open-cart").addEventListener("click", () => {
  $("cart-dialog").showModal();
  loadCart();
});
$("close-cart").addEventListener("click", () => $("cart-dialog").close());
$("checkout-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!cartQuote) return;
  $("checkout-submit").disabled = true;
  try {
    if (!requestKey) {
      requestKey = crypto.randomUUID();
      try {
        localStorage.setItem("form.order-key", requestKey);
      } catch (_) {}
    }
    const result = await api("/orders", {
      method: "POST",
      body: JSON.stringify({
        items: cartItems(),
        name: $("checkout-name").value,
        email: $("checkout-email").value,
        request_key: requestKey,
      }),
    });
    cart = {};
    persistCart();
    await loadCart();
    $("checkout-result").textContent =
      "Заявка " +
      result.reference +
      " сохранена на " +
      rub(result.total_cents) +
      ". Реальной оплаты нет.";
    await loadProducts();
  } catch (error) {
    $("cart-error").textContent = error.message;
    $("checkout-submit").disabled = false;
  }
});
$("filter-form").addEventListener("submit", (e) => {
  e.preventDefault();
  page = 1;
  loadProducts();
});
$("search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    page = 1;
    loadProducts();
  }, 250);
});
for (const id of ["category", "sort"])
  $(id).addEventListener("change", () => {
    page = 1;
    loadProducts();
  });
$("prev-page").addEventListener("click", () => {
  if (page > 1) {
    page--;
    loadProducts();
  }
});
$("next-page").addEventListener("click", () => {
  if (page < pages) {
    page++;
    loadProducts();
  }
});
function action(label, fn) {
  const b = el("button", "button secondary", label);
  b.type = "button";
  b.addEventListener("click", async () => {
    try {
      await fn();
    } catch (e) {
      notice(e.message);
    }
  });
  return b;
}
async function loadAdmin() {
  const [products, orders] = await Promise.all([
    api("/admin/products"),
    api("/admin/orders"),
  ]);
  $("public-panel").hidden = true;
  $("admin-panel").hidden = false;
  Ui.focusView("#admin-panel h1", "Каталог и заявки — Форма");
  $("admin-products").replaceChildren();
  $("admin-orders").replaceChildren();
  for (const p of products) {
    const row = el("article", "admin-row"),
      img = el("img"),
      info = el("div"),
      buttons = el("div", "actions");
    img.src = "images/" + p.image + ".svg";
    img.alt = p.name;
    info.append(
      el("strong", "", p.name),
      el(
        "p",
        "",
        rub(p.price_cents) +
          " · " +
          p.stock +
          " шт. · " +
          (p.active ? "В каталоге" : "Скрыт"),
      ),
    );
    buttons.append(
      action("Изменить", () => editProduct(p)),
      action("Удалить", async () => {
        if (confirm("Удалить товар из каталога?")) {
          await api("/admin/products/" + p.id, { method: "DELETE" });
          await loadAdmin();
          await loadProducts();
        }
      }),
    );
    row.append(img, info, buttons);
    $("admin-products").append(row);
  }
  for (const o of orders) {
    const row = el("article", "admin-row"),
      info = el("div");
    info.append(
      el("strong", "", o.reference + " · " + rub(o.total_cents)),
      el("p", "", o.name + " · " + o.email),
      el("p", "", o.items.map((i) => i.name + " × " + i.quantity).join(", ")),
    );
    row.append(info);
    $("admin-orders").append(row);
  }
  if (!orders.length) $("admin-orders").textContent = "Заявок пока нет.";
}
function editProduct(p) {
  editProductId = p?.id || null;
  $("product-form").reset();
  $("product-name").value = p?.name || "";
  $("product-description").value = p?.description || "";
  $("product-category").value = p?.category_id || categories[0]?.id;
  $("product-image").value = p?.image || "chair";
  $("product-price").value = p ? p.price_cents / 100 : 0;
  $("product-stock").value = p?.stock || 0;
  $("product-active").checked = p ? Boolean(p.active) : true;
  $("product-error").textContent = "";
  $("product-dialog").showModal();
}
$("new-product").addEventListener("click", () => editProduct(null));
$("close-product").addEventListener("click", () => $("product-dialog").close());
$("product-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const submit = e.submitter;
  submit.disabled = true;
  try {
    await api("/admin/products" + (editProductId ? "/" + editProductId : ""), {
      method: editProductId ? "PUT" : "POST",
      body: JSON.stringify({
        name: $("product-name").value,
        description: $("product-description").value,
        category_id: Number($("product-category").value),
        image: $("product-image").value,
        price_cents: Math.round(Number($("product-price").value) * 100),
        stock: Number($("product-stock").value),
        active: $("product-active").checked,
      }),
    });
    $("product-dialog").close();
    await loadAdmin();
    await loadProducts();
  } catch (error) {
    $("product-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
(async () => {
  updateCount();
  try {
    categories = await api("/categories");
    for (const c of categories) {
      const a = el("option", "", c.name);
      a.value = c.id;
      $("category").append(a);
      const b = a.cloneNode(true);
      $("product-category").append(b);
    }
    await loadProducts();
  } catch (error) {
    notice(error.message);
  }
})();
