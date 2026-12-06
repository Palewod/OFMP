(function () {
  "use strict";

  const labels = {
    CN: {
      country: "中国",
      category: { admin: "县级以上", town: "村镇", urban: "城区社区" },
      option: { admin: "县级以上 · 城市与区县", town: "村镇 · 小型聚落", urban: "城区社区 · 街道地名" },
      symbol: "中",
    },
    JP: {
      country: "日本",
      category: { admin: "市区町村", town: "町村聚落", urban: "城区街坊" },
      option: { admin: "市区町村 · 都道府县与市区", town: "町村 · 小型聚落", urban: "城区街坊 · 町丁目与社区" },
      symbol: "日",
    },
    EN: { country: "English", style: "english", symbol: "EN" },
    FR: { country: "French", style: "french", symbol: "FR" },
    ESPT: { country: "Spanish–Portuguese", style: "spanish-portuguese", symbol: "ES·PT" },
    IT: { country: "Italian", style: "italian", symbol: "IT" },
    GERN: { country: "Germanic–Nordic", style: "germanic-nordic", symbol: "DE·N" },
    SLAV: { country: "Slavic–Cyrillic", style: "slavic-cyrillic", symbol: "КИР" },
  };

  const form = document.getElementById("generator-form");
  const countrySelect = document.getElementById("country");
  const categorySelect = document.getElementById("category");
  const categoryLabel = document.getElementById("category-label");
  const categoryWrap = document.getElementById("category-wrap");
  const countInput = document.getElementById("count");
  const seedInput = document.getElementById("seed");
  const grid = document.getElementById("name-grid");
  const copyAllButton = document.getElementById("copy-all");
  const resultContext = document.getElementById("result-context");
  const resultCount = document.getElementById("result-count");
  const seedReadout = document.getElementById("seed-readout");
  const countrySymbol = document.getElementById("country-symbol");
  const toast = document.getElementById("toast");
  const methodCopy = document.getElementById("method-copy");
  const dataNote = document.getElementById("data-note");
  const generator = new window.PlaceNameGeneratorModule.PlaceNameGenerator(window.PlaceNameData);
  const latinGenerator = new window.LatinPlaceNameGeneratorModule.LatinPlaceNameGenerator(window.LatinPlaceData || {});
  let latestNames = [];
  let toastTimer = 0;

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add("visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("visible"), 1450);
  }

  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const helper = document.createElement("textarea");
    helper.value = text;
    helper.setAttribute("readonly", "");
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    document.body.appendChild(helper);
    helper.select();
    const copied = document.execCommand("copy");
    helper.remove();
    if (!copied) throw new Error("当前窗口不允许访问剪贴板，请手动选择名字复制。");
  }

  function render(names) {
    latestNames = names;
    grid.replaceChildren();
    const fragment = document.createDocumentFragment();
    for (const name of names) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "name-card";
      button.textContent = name;
      button.setAttribute("aria-label", `复制地名${name}`);
      button.addEventListener("click", async () => {
        try {
          await copyText(name);
          button.classList.add("copied");
          showToast(`已复制「${name}」`);
          window.setTimeout(() => button.classList.remove("copied"), 850);
        } catch (error) {
          showToast(error.message);
        }
      });
      fragment.appendChild(button);
    }
    grid.appendChild(fragment);
    copyAllButton.disabled = names.length === 0;
    resultCount.textContent = String(names.length);
    const country = countrySelect.value;
    const category = categorySelect.value;
    resultContext.textContent = labels[country].style
      ? `${labels[country].country} · settlement`
      : `${labels[country].country} · ${labels[country].category[category]}`;
    seedReadout.textContent = seedInput.value.trim() ? `种子 ${seedInput.value.trim()}` : "随机生成";
  }

  function generate(event) {
    if (event) event.preventDefault();
    const count = Number(countInput.value);
    if (!Number.isInteger(count) || count < 1 || count > 1000) {
      countInput.setCustomValidity(document.documentElement.lang === "en"
        ? "Enter a whole number from 1 to 1,000." : "请输入 1 到 1000 之间的整数。");
      countInput.reportValidity();
      return;
    }
    countInput.setCustomValidity("");
    try {
      const options = {
        count,
      };
      const selected = labels[countrySelect.value];
      if (selected.style) options.style = selected.style;
      else {
        options.country = countrySelect.value;
        options.category = categorySelect.value;
      }
      const seed = seedInput.value.trim();
      if (seed) options.seed = seed;
      if (selected.style && !latinGenerator.getDiagnostics().find((item) => item.style === selected.style)?.models.length) {
        latestNames = [];
        grid.replaceChildren();
        copyAllButton.disabled = true;
        resultCount.textContent = "0";
        resultContext.textContent = `${selected.country} · settlement`;
        seedReadout.textContent = seed ? `种子 ${seed}` : "随机生成";
        showToast("此风格的聚落语料尚未构建。");
        return;
      }
      render(selected.style ? latinGenerator.generate(options) : generator.generate(options));
    } catch (error) {
      showToast(error.message);
    }
  }

  function updateCategoryOptions() {
    const label = labels[countrySelect.value];
    const isLatin = Boolean(label.style);
    categoryLabel.hidden = isLatin;
    categoryWrap.hidden = isLatin;
    countrySymbol.textContent = label.symbol;
    countrySymbol.classList.toggle("latin-symbol", isLatin);
    document.body.classList.toggle("latin-output", isLatin);
    if (isLatin) {
      methodCopy.textContent = "在同一种来源国家的词形模型内组合字母与语素，保留该语言的拼写习惯、常见连接词与名称结构。";
      const available = latinGenerator.getDiagnostics().find((item) => item.style === label.style)?.models.length > 0;
      dataNote.innerHTML = available
        ? '<span class="mini-check">✓</span>本地聚落语料 · GeoNames CC BY 4.0'
        : '<span class="mini-check">!</span>该风格的来源数据尚未构建';
      dataNote.classList.toggle("data-note-pending", !available);
      return;
    }
    for (const option of categorySelect.options) {
      option.textContent = label.option[option.value];
    }
    methodCopy.innerHTML = "只取 <b>1–2 字前缀</b>与<b>1 字后缀</b>。每次组合后都会与现实地名黑名单核对。";
    dataNote.innerHTML = '<span class="mini-check">✓</span>六组汉字词库 · GeoNames CC BY 4.0';
    dataNote.classList.remove("data-note-pending");
  }

  form.addEventListener("submit", generate);
  countrySelect.addEventListener("change", () => {
    updateCategoryOptions();
    generate();
  });
  categorySelect.addEventListener("change", generate);
  countInput.addEventListener("change", generate);
  seedInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") generate(event);
  });
  document.getElementById("random-seed").addEventListener("click", () => {
    const seed = Math.floor(Math.random() * 0x7fffffff).toString();
    seedInput.value = seed;
    generate();
  });
  copyAllButton.addEventListener("click", async () => {
    try {
      await copyText(latestNames.join("\n"));
      showToast(`已复制 ${latestNames.length} 个地名`);
    } catch (error) {
      showToast(error.message);
    }
  });

  updateCategoryOptions();
  generate();
})();
