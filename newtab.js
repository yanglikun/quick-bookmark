// 数据结构：
// {
//   activeTabId: string,
//   tabs: [{ id, name, groups: [{ id, name, links: [{ id, name, url }] }] }]
// }

const STORAGE_KEY = "speedDialData";
const MODE_KEY = "speedDialStorageMode"; // 存在 localStorage，"sync" | "local"

function getMode() {
  const m = localStorage.getItem(MODE_KEY);
  return m === "sync" ? "sync" : "local"; // 默认 local
}
function setMode(m) {
  localStorage.setItem(MODE_KEY, m);
}
function chromeArea() {
  const m = getMode();
  if (m === "sync" && chrome?.storage?.sync) return chrome.storage.sync;
  if (chrome?.storage?.local) return chrome.storage.local;
  return null;
}

const defaultData = () => ({
  activeTabId: "tab-home",
  tabs: [
    {
      id: "tab-home",
      name: "主页",
      groups: [
        {
          id: genId(),
          name: "常用",
          links: [
            { id: genId(), name: "Google", url: "https://www.google.com" },
            { id: genId(), name: "GitHub", url: "https://github.com" },
          ],
        },
      ],
    },
  ],
});

function genId() {
  return "id-" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

let state = defaultData();
let selectedGroupId = null;
let modalContext = null; // { mode: 'add'|'edit', tabId, groupId, linkId? }

// ---------- 存储 ----------
function chromeAreaGet(area, key) {
  return new Promise((resolve) => area.get([key], (res) => resolve(res?.[key] ?? null)));
}
function chromeAreaSet(area, key, val) {
  return new Promise((resolve, reject) => {
    area.set({ [key]: val }, () => {
      if (chrome.runtime?.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}

const storage = {
  async get() {
    const area = chromeArea();
    if (area) {
      let data = await chromeAreaGet(area, STORAGE_KEY);
      // 当前 area 没数据时，尝试从另一个 area 迁移
      if (!data) {
        const other = getMode() === "sync" ? chrome?.storage?.local : chrome?.storage?.sync;
        if (other) data = await chromeAreaGet(other, STORAGE_KEY);
      }
      return data;
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  },
  async set(data) {
    const area = chromeArea();
    if (area) {
      try {
        await chromeAreaSet(area, STORAGE_KEY, data);
      } catch (e) {
        console.warn("[Quicklinks] 保存失败，回退 local：", e.message);
        if (chrome?.storage?.local && area !== chrome.storage.local) {
          await chromeAreaSet(chrome.storage.local, STORAGE_KEY, data);
        }
      }
      return;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  },
  // 在两个 area 之间迁移：把当前 state 写到目标 area，并清空源
  async migrateTo(targetMode) {
    if (!chrome?.storage?.sync || !chrome?.storage?.local) {
      setMode(targetMode);
      return;
    }
    const target = targetMode === "sync" ? chrome.storage.sync : chrome.storage.local;
    const source = targetMode === "sync" ? chrome.storage.local : chrome.storage.sync;
    try {
      await chromeAreaSet(target, STORAGE_KEY, state);
      await new Promise((r) => source.remove(STORAGE_KEY, r));
      setMode(targetMode);
    } catch (e) {
      throw new Error("迁移失败：" + e.message);
    }
  },
};

async function save() {
  await storage.set(state);
}

async function load() {
  const data = await storage.get();
  if (data && data.tabs && data.tabs.length) {
    state = data;
    if (!state.tabs.find((t) => t.id === state.activeTabId)) {
      state.activeTabId = state.tabs[0].id;
    }
  } else {
    state = defaultData();
    await save();
  }
}

// ---------- 渲染 ----------
function getActiveTab() {
  return state.tabs.find((t) => t.id === state.activeTabId);
}

function render() {
  renderTabs();
  renderContent();
}

function renderTabs() {
  const container = document.getElementById("tabs");
  container.innerHTML = "";
  state.tabs.forEach((tab) => {
    const el = document.createElement("div");
    el.className = "tab" + (tab.id === state.activeTabId ? " active" : "");
    el.dataset.tabId = tab.id;

    const nameSpan = document.createElement("span");
    nameSpan.textContent = tab.name;
    nameSpan.title = "单击切换，双击重命名";
    el.appendChild(nameSpan);

    if (state.tabs.length > 1) {
      const close = document.createElement("span");
      close.className = "tab-close";
      close.textContent = "✕";
      close.title = "删除标签";
      close.addEventListener("click", (e) => {
        e.stopPropagation();
        if (confirm(`确定删除标签「${tab.name}」？该标签下所有数据将被删除。`)) {
          state.tabs = state.tabs.filter((t) => t.id !== tab.id);
          if (state.activeTabId === tab.id) state.activeTabId = state.tabs[0].id;
          save();
          render();
        }
      });
      el.appendChild(close);
    }

    el.addEventListener("click", () => {
      state.activeTabId = tab.id;
      selectedGroupId = null;
      save();
      render();
    });

    nameSpan.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      startRenameTab(el, nameSpan, tab);
    });

    container.appendChild(el);
  });
}

function startRenameTab(tabEl, nameSpan, tab) {
  const input = document.createElement("input");
  input.className = "tab-name-input";
  input.value = tab.name;
  nameSpan.replaceWith(input);
  input.focus();
  input.select();
  const finish = () => {
    const v = input.value.trim();
    if (v) tab.name = v;
    save();
    render();
  };
  input.addEventListener("blur", finish);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") input.blur();
    if (e.key === "Escape") {
      input.value = tab.name;
      input.blur();
    }
  });
}

function renderContent() {
  const content = document.getElementById("content");
  content.innerHTML = "";
  const tab = getActiveTab();
  if (!tab) return;

  tab.groups.forEach((group) => {
    content.appendChild(renderGroup(tab, group));
  });

  // 添加分组卡片
  const addCard = document.createElement("div");
  addCard.className = "add-group";
  addCard.textContent = "+ 添加分组";
  addCard.addEventListener("click", () => {
    const name = prompt("分组名称：", "新分组");
    if (!name) return;
    tab.groups.push({ id: genId(), name: name.trim(), links: [] });
    save();
    render();
  });
  content.appendChild(addCard);
}

function renderGroup(tab, group) {
  const el = document.createElement("div");
  el.className = "group" + (group.id === selectedGroupId ? " selected" : "");
  el.dataset.groupId = group.id;
  el.tabIndex = 0;

  el.addEventListener("click", (e) => {
    if (e.target.closest("a") || e.target.closest("button") || e.target.closest("input")) return;
    selectedGroupId = group.id;
    document.querySelectorAll(".group").forEach((g) => g.classList.remove("selected"));
    el.classList.add("selected");
  });

  // 头部
  const header = document.createElement("div");
  header.className = "group-header";

  const name = document.createElement("div");
  name.className = "group-name";
  name.contentEditable = "true";
  name.spellcheck = false;
  name.textContent = group.name;
  name.addEventListener("blur", () => {
    const v = name.textContent.trim();
    if (v && v !== group.name) {
      group.name = v;
      save();
    } else {
      name.textContent = group.name;
    }
  });
  name.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      name.blur();
    }
  });
  header.appendChild(name);

  const actions = document.createElement("div");
  actions.className = "group-actions";

  const addBtn = document.createElement("button");
  addBtn.className = "icon-btn";
  addBtn.textContent = "+";
  addBtn.title = "添加链接";
  addBtn.addEventListener("click", () => openModal({ mode: "add", tabId: tab.id, groupId: group.id }));
  actions.appendChild(addBtn);

  const delBtn = document.createElement("button");
  delBtn.className = "icon-btn danger";
  delBtn.textContent = "🗑";
  delBtn.title = "删除分组";
  delBtn.addEventListener("click", () => {
    if (confirm(`确定删除分组「${group.name}」？`)) {
      tab.groups = tab.groups.filter((g) => g.id !== group.id);
      if (selectedGroupId === group.id) selectedGroupId = null;
      save();
      render();
    }
  });
  actions.appendChild(delBtn);

  header.appendChild(actions);
  el.appendChild(header);

  // 链接列表
  const list = document.createElement("div");
  list.className = "link-list";

  if (group.links.length === 0) {
    const tip = document.createElement("div");
    tip.className = "empty-tip";
    tip.textContent = "选中此分组后粘贴 (Cmd/Ctrl+V) 或点击 + 添加链接";
    list.appendChild(tip);
  } else {
    group.links.forEach((link) => {
      list.appendChild(renderLink(tab, group, link));
    });
  }
  el.appendChild(list);

  return el;
}

function renderLink(tab, group, link) {
  const item = document.createElement("div");
  item.className = "link-item";

  const favicon = document.createElement("img");
  favicon.className = "favicon";
  favicon.src = getFaviconUrl(link.url);
  favicon.onerror = () => {
    favicon.style.visibility = "hidden";
  };
  item.appendChild(favicon);

  const a = document.createElement("a");
  a.href = link.url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = link.name || link.url;
  a.title = link.url;
  item.appendChild(a);

  const actions = document.createElement("div");
  actions.className = "link-actions";

  const editBtn = document.createElement("button");
  editBtn.className = "icon-btn";
  editBtn.textContent = "✎";
  editBtn.title = "编辑";
  editBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openModal({ mode: "edit", tabId: tab.id, groupId: group.id, linkId: link.id });
  });
  actions.appendChild(editBtn);

  const delBtn = document.createElement("button");
  delBtn.className = "icon-btn danger";
  delBtn.textContent = "✕";
  delBtn.title = "删除";
  delBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    group.links = group.links.filter((l) => l.id !== link.id);
    save();
    render();
  });
  actions.appendChild(delBtn);

  item.appendChild(actions);
  return item;
}

function getFaviconUrl(url) {
  try {
    const u = new URL(url);
    return `https://www.google.com/s2/favicons?domain=${u.hostname}&sz=32`;
  } catch {
    return "";
  }
}

// ---------- Modal ----------
function openModal(ctx) {
  modalContext = ctx;
  const mask = document.getElementById("modalMask");
  const title = document.getElementById("modalTitle");
  const nameInput = document.getElementById("modalName");
  const urlInput = document.getElementById("modalUrl");

  if (ctx.mode === "edit") {
    title.textContent = "编辑链接";
    const tab = state.tabs.find((t) => t.id === ctx.tabId);
    const group = tab.groups.find((g) => g.id === ctx.groupId);
    const link = group.links.find((l) => l.id === ctx.linkId);
    nameInput.value = link.name;
    urlInput.value = link.url;
  } else {
    title.textContent = "添加链接";
    nameInput.value = "";
    urlInput.value = "";
  }

  mask.classList.remove("hidden");
  setTimeout(() => urlInput.focus(), 50);
}

function closeModal() {
  document.getElementById("modalMask").classList.add("hidden");
  modalContext = null;
}

function submitModal() {
  if (!modalContext) return;
  const name = document.getElementById("modalName").value.trim();
  let url = document.getElementById("modalUrl").value.trim();
  if (!url) {
    alert("请输入网址");
    return;
  }
  url = normalizeUrl(url);

  const tab = state.tabs.find((t) => t.id === modalContext.tabId);
  const group = tab.groups.find((g) => g.id === modalContext.groupId);

  if (modalContext.mode === "edit") {
    const link = group.links.find((l) => l.id === modalContext.linkId);
    link.name = name || url;
    link.url = url;
  } else {
    group.links.push({ id: genId(), name: name || url, url });
  }
  save();
  closeModal();
  render();
}

function normalizeUrl(url) {
  if (!/^[a-zA-Z]+:\/\//.test(url)) {
    return "https://" + url;
  }
  return url;
}

// ---------- 粘贴 ----------
function isValidUrl(s) {
  if (!s) return false;
  try {
    const u = new URL(/^[a-zA-Z]+:\/\//.test(s) ? s : "https://" + s);
    return !!u.hostname && u.hostname.includes(".");
  } catch {
    return false;
  }
}

document.addEventListener("paste", (e) => {
  if (!selectedGroupId) return;
  // 如果焦点在输入框/编辑区，不拦截
  const ae = document.activeElement;
  if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.isContentEditable)) return;

  const text = (e.clipboardData || window.clipboardData).getData("text").trim();
  if (!text) return;
  // 多行链接逐行处理
  const lines = text.split(/\s+/).filter(Boolean);
  const tab = getActiveTab();
  const group = tab.groups.find((g) => g.id === selectedGroupId);
  if (!group) return;

  let added = 0;
  lines.forEach((line) => {
    if (isValidUrl(line)) {
      const url = normalizeUrl(line);
      group.links.push({ id: genId(), name: url, url });
      added++;
    }
  });
  if (added > 0) {
    e.preventDefault();
    save();
    render();
  }
});

// ---------- 顶部按钮 / Modal 事件 ----------
document.getElementById("addTabBtn").addEventListener("click", () => {
  const name = prompt("新标签名称：", "新标签");
  if (!name) return;
  const id = genId();
  state.tabs.push({ id, name: name.trim(), groups: [] });
  state.activeTabId = id;
  save();
  render();
});

// 设置弹窗
function openSettings() {
  document.querySelectorAll('input[name="storageMode"]').forEach((r) => {
    r.checked = r.value === getMode();
  });
  document.getElementById("settingsMask").classList.remove("hidden");
}
function closeSettings() {
  document.getElementById("settingsMask").classList.add("hidden");
}
document.getElementById("settingsBtn").addEventListener("click", openSettings);
document.getElementById("settingsClose").addEventListener("click", closeSettings);
document.getElementById("settingsMask").addEventListener("click", (e) => {
  if (e.target.id === "settingsMask") closeSettings();
});
document.querySelectorAll('input[name="storageMode"]').forEach((r) => {
  r.addEventListener("change", async (e) => {
    const target = e.target.value;
    if (target === getMode()) return;
    try {
      await storage.migrateTo(target);
      alert(`已切换到 ${target === "sync" ? "Chrome 账号同步" : "仅本机"} 存储。`);
    } catch (err) {
      alert(err.message);
      // 还原选中
      document.querySelectorAll('input[name="storageMode"]').forEach((x) => {
        x.checked = x.value === getMode();
      });
    }
  });
});

document.getElementById("modalOk").addEventListener("click", submitModal);
document.getElementById("modalCancel").addEventListener("click", closeModal);
document.getElementById("modalMask").addEventListener("click", (e) => {
  if (e.target.id === "modalMask") closeModal();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !document.getElementById("modalMask").classList.contains("hidden")) {
    closeModal();
  }
  if (e.key === "Enter" && !document.getElementById("modalMask").classList.contains("hidden")) {
    if (document.activeElement.tagName === "INPUT") submitModal();
  }
});

// 点击空白区域取消选中
document.addEventListener("click", (e) => {
  if (!e.target.closest(".group")) {
    selectedGroupId = null;
    document.querySelectorAll(".group").forEach((g) => g.classList.remove("selected"));
  }
});

// ---------- 启动 ----------
(async function init() {
  await load();
  render();
})();
