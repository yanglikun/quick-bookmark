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
let draggingGroupId = null;
let dragOverGroupId = null;
let dragOverPosition = null;
let pendingGroupDrag = null;
let draggingLinkId = null;
let dragOverLinkId = null;
let dragOverLinkPosition = null;
let dragOverLinkGroupId = null;
let pendingLinkDrag = null;
let suppressNextLinkClickId = null;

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
        console.warn("[quick-bookmark] 保存失败，回退 local：", e.message);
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

  el.addEventListener("pointerdown", (e) => startGroupPointerDrag(e, tab, group.id));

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

  if (state.tabs.length > 1) {
    const moveBtn = document.createElement("button");
    moveBtn.className = "icon-btn";
    moveBtn.textContent = "→";
    moveBtn.title = "移动到其他标签";
    moveBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openMoveGroupMenu(moveBtn, tab, group);
    });
    actions.appendChild(moveBtn);
  }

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

function openMoveGroupMenu(anchorEl, sourceTab, group) {
  closeMoveGroupMenu();

  const menu = document.createElement("div");
  menu.className = "move-menu";
  menu.id = "moveGroupMenu";

  const title = document.createElement("div");
  title.className = "move-menu-title";
  title.textContent = "移动到标签";
  menu.appendChild(title);

  state.tabs
    .filter((t) => t.id !== sourceTab.id)
    .forEach((t) => {
      const item = document.createElement("div");
      item.className = "move-menu-item";
      item.textContent = t.name;
      item.addEventListener("click", async (e) => {
        e.stopPropagation();
        moveGroupToTab(sourceTab, t, group.id);
        closeMoveGroupMenu();
        await save();
        render();
      });
      menu.appendChild(item);
    });

  document.body.appendChild(menu);

  const rect = anchorEl.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  let left = rect.left;
  if (left + menuRect.width > window.innerWidth - 8) {
    left = Math.max(8, window.innerWidth - menuRect.width - 8);
  }
  menu.style.top = `${rect.bottom + 4}px`;
  menu.style.left = `${left}px`;

  setTimeout(() => {
    document.addEventListener("click", closeMoveGroupMenuOnOutside);
    document.addEventListener("keydown", closeMoveGroupMenuOnEsc);
  }, 0);
}

function closeMoveGroupMenu() {
  document.getElementById("moveGroupMenu")?.remove();
  document.removeEventListener("click", closeMoveGroupMenuOnOutside);
  document.removeEventListener("keydown", closeMoveGroupMenuOnEsc);
}

function closeMoveGroupMenuOnOutside(e) {
  if (!e.target.closest("#moveGroupMenu")) closeMoveGroupMenu();
}

function closeMoveGroupMenuOnEsc(e) {
  if (e.key === "Escape") closeMoveGroupMenu();
}

function moveGroupToTab(sourceTab, targetTab, groupId) {
  const idx = sourceTab.groups.findIndex((g) => g.id === groupId);
  if (idx === -1) return;
  const [group] = sourceTab.groups.splice(idx, 1);
  targetTab.groups.push(group);
  if (selectedGroupId === groupId) selectedGroupId = null;
}

function shouldIgnoreGroupDrag(target) {
  return !!target.closest("a, button, input, textarea, [contenteditable='true']");
}

function startGroupPointerDrag(e, tab, groupId) {
  if (e.button !== 0 || shouldIgnoreGroupDrag(e.target)) return;
  pendingGroupDrag = {
    tab,
    groupId,
    startX: e.clientX,
    startY: e.clientY,
    active: false,
  };
  document.addEventListener("pointermove", handleGroupPointerMove);
  document.addEventListener("pointerup", handleGroupPointerUp);
  document.addEventListener("pointercancel", cancelGroupPointerDrag);
}

function handleGroupPointerMove(e) {
  if (!pendingGroupDrag) return;

  const movedX = Math.abs(e.clientX - pendingGroupDrag.startX);
  const movedY = Math.abs(e.clientY - pendingGroupDrag.startY);
  if (!pendingGroupDrag.active && movedX + movedY < 8) return;

  if (!pendingGroupDrag.active) {
    pendingGroupDrag.active = true;
    draggingGroupId = pendingGroupDrag.groupId;
    selectedGroupId = pendingGroupDrag.groupId;
    document.body.classList.add("group-drag-active");
    document
      .querySelector(`.group[data-group-id="${CSS.escape(draggingGroupId)}"]`)
      ?.classList.add("dragging");
  }

  e.preventDefault();
  updateGroupDragTarget(e.clientX, e.clientY);
}

async function handleGroupPointerUp(e) {
  removeGroupPointerListeners();

  if (!pendingGroupDrag) return;
  const drag = pendingGroupDrag;
  pendingGroupDrag = null;

  if (!drag.active) return;
  updateGroupDragTarget(e.clientX, e.clientY);

  let changed = false;
  if (dragOverGroupId) {
    const targetIndex = drag.tab.groups.findIndex((g) => g.id === dragOverGroupId);
    const insertIndex = targetIndex + (dragOverPosition === "after" ? 1 : 0);
    changed = moveGroupToIndex(drag.tab, drag.groupId, insertIndex);
  } else if (document.querySelector(".add-group.drag-over")) {
    changed = moveGroupToIndex(drag.tab, drag.groupId, drag.tab.groups.length);
  }

  await finishGroupDrag(changed);
}

function cancelGroupPointerDrag() {
  removeGroupPointerListeners();
  pendingGroupDrag = null;
  finishGroupDrag(false);
}

function removeGroupPointerListeners() {
  document.removeEventListener("pointermove", handleGroupPointerMove);
  document.removeEventListener("pointerup", handleGroupPointerUp);
  document.removeEventListener("pointercancel", cancelGroupPointerDrag);
}

function updateGroupDragTarget(clientX, clientY) {
  clearGroupDragOver();

  const target = document.elementFromPoint(clientX, clientY);
  const addGroup = target?.closest?.(".add-group");
  if (addGroup) {
    addGroup.classList.add("drag-over");
    return;
  }

  const groupEl = target?.closest?.(".group");
  if (!groupEl || groupEl.dataset.groupId === draggingGroupId) return;

  setGroupDragOver(groupEl.dataset.groupId, getDropPosition(groupEl, { clientX, clientY }));
}

function getDropPosition(el, e) {
  const rect = el.getBoundingClientRect();
  return e.clientX > rect.left + rect.width / 2 || e.clientY > rect.top + rect.height / 2 ? "after" : "before";
}

function setGroupDragOver(groupId, position) {
  if (dragOverGroupId === groupId && dragOverPosition === position) return;
  clearGroupDragOver();
  dragOverGroupId = groupId;
  dragOverPosition = position;
  const el = document.querySelector(`.group[data-group-id="${CSS.escape(groupId)}"]`);
  if (el) el.classList.add(position === "after" ? "drag-over-after" : "drag-over-before");
}

function clearGroupDragOver() {
  document.querySelectorAll(".group.drag-over-before, .group.drag-over-after").forEach((el) => {
    el.classList.remove("drag-over-before", "drag-over-after");
  });
  document.querySelectorAll(".add-group.drag-over").forEach((el) => el.classList.remove("drag-over"));
  dragOverGroupId = null;
  dragOverPosition = null;
}

function moveGroupToIndex(tab, groupId, insertIndex) {
  const currentIndex = tab.groups.findIndex((g) => g.id === groupId);
  if (currentIndex === -1) return false;

  const [group] = tab.groups.splice(currentIndex, 1);
  const normalizedIndex = currentIndex < insertIndex ? insertIndex - 1 : insertIndex;
  const nextIndex = Math.max(0, Math.min(normalizedIndex, tab.groups.length));
  tab.groups.splice(nextIndex, 0, group);

  return currentIndex !== nextIndex;
}

async function finishGroupDrag(shouldSave) {
  const draggedId = draggingGroupId;
  clearGroupDragOver();
  draggingGroupId = null;
  document.body.classList.remove("group-drag-active");
  document.querySelectorAll(".group.dragging").forEach((el) => el.classList.remove("dragging"));
  if (draggedId) selectedGroupId = draggedId;
  if (shouldSave) await save();
  render();
}

function renderLink(tab, group, link) {
  const item = document.createElement("div");
  item.className = "link-item";
  item.dataset.linkId = link.id;

  item.addEventListener("pointerdown", (e) => startLinkPointerDrag(e, group, link.id));
  item.addEventListener("dragstart", (e) => e.preventDefault());
  item.addEventListener("click", (e) => {
    if (!item.dataset.dragged) return;
    e.preventDefault();
    e.stopPropagation();
    delete item.dataset.dragged;
  });

  const favicon = document.createElement("img");
  favicon.className = "favicon";
  favicon.src = getFaviconUrl(link.url);
  favicon.draggable = false;
  favicon.onerror = () => {
    favicon.style.visibility = "hidden";
  };
  item.appendChild(favicon);

  const a = document.createElement("a");
  a.href = link.url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.draggable = false;
  a.textContent = link.name || link.url;
  a.title = link.url;
  a.addEventListener("click", (e) => {
    if (suppressNextLinkClickId !== link.id) return;
    e.preventDefault();
    e.stopPropagation();
    suppressNextLinkClickId = null;
  });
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

function shouldIgnoreLinkDrag(target) {
  return !!target.closest("button, input, textarea, [contenteditable='true']");
}

function startLinkPointerDrag(e, group, linkId) {
  if (e.button !== 0 || shouldIgnoreLinkDrag(e.target)) return;
  e.stopPropagation();
  pendingLinkDrag = {
    group,
    linkId,
    startX: e.clientX,
    startY: e.clientY,
    active: false,
  };
  document.addEventListener("pointermove", handleLinkPointerMove);
  document.addEventListener("pointerup", handleLinkPointerUp);
  document.addEventListener("pointercancel", cancelLinkPointerDrag);
}

function handleLinkPointerMove(e) {
  if (!pendingLinkDrag) return;

  const movedX = Math.abs(e.clientX - pendingLinkDrag.startX);
  const movedY = Math.abs(e.clientY - pendingLinkDrag.startY);
  if (!pendingLinkDrag.active && movedX + movedY < 8) return;

  if (!pendingLinkDrag.active) {
    pendingLinkDrag.active = true;
    draggingLinkId = pendingLinkDrag.linkId;
    document.body.classList.add("link-drag-active");
    document
      .querySelector(`.link-item[data-link-id="${CSS.escape(draggingLinkId)}"]`)
      ?.classList.add("dragging");
  }

  e.preventDefault();
  updateLinkDragTarget(e.clientX, e.clientY);
}

async function handleLinkPointerUp(e) {
  removeLinkPointerListeners();

  if (!pendingLinkDrag) return;
  const drag = pendingLinkDrag;
  pendingLinkDrag = null;

  if (!drag.active) return;
  updateLinkDragTarget(e.clientX, e.clientY);

  let changed = false;
  if (dragOverLinkGroupId) {
    const tab = getActiveTab();
    const targetGroup = tab?.groups.find((g) => g.id === dragOverLinkGroupId);
    if (targetGroup) {
      let insertIndex;
      if (dragOverLinkId) {
        const targetIndex = targetGroup.links.findIndex((l) => l.id === dragOverLinkId);
        insertIndex = targetIndex + (dragOverLinkPosition === "after" ? 1 : 0);
      } else {
        insertIndex = targetGroup.links.length;
      }
      changed = moveLinkBetweenGroups(drag.group, targetGroup, drag.linkId, insertIndex);
    }
  }

  await finishLinkDrag(changed, drag.linkId);
}

function cancelLinkPointerDrag() {
  removeLinkPointerListeners();
  pendingLinkDrag = null;
  finishLinkDrag(false);
}

function removeLinkPointerListeners() {
  document.removeEventListener("pointermove", handleLinkPointerMove);
  document.removeEventListener("pointerup", handleLinkPointerUp);
  document.removeEventListener("pointercancel", cancelLinkPointerDrag);
}

function updateLinkDragTarget(clientX, clientY) {
  clearLinkDragOver();

  const targetEl = document.elementFromPoint(clientX, clientY);
  if (!targetEl) return;

  // 找目标 link-list：直接命中，或命中分组卡时取它的 link-list
  let targetList = targetEl.closest?.(".link-list");
  if (!targetList) {
    const groupEl = targetEl.closest?.(".group");
    if (groupEl) targetList = groupEl.querySelector(".link-list");
  }
  if (!targetList) return;

  const targetGroupEl = targetList.closest(".group");
  if (!targetGroupEl) return;
  const targetGroupId = targetGroupEl.dataset.groupId;

  const linkItems = [...targetList.querySelectorAll(".link-item")].filter(
    (el) => el.dataset.linkId !== draggingLinkId
  );

  // 空列表：整组高亮，落到末尾
  if (linkItems.length === 0) {
    setLinkDragOverEmpty(targetGroupId, targetList);
    return;
  }

  const firstItem = linkItems[0];
  const lastItem = linkItems[linkItems.length - 1];
  if (clientY < firstItem.getBoundingClientRect().top) {
    setLinkDragOver(targetGroupId, firstItem.dataset.linkId, "before");
    return;
  }

  for (const linkEl of linkItems) {
    const rect = linkEl.getBoundingClientRect();
    if (clientY <= rect.top + rect.height / 2) {
      setLinkDragOver(targetGroupId, linkEl.dataset.linkId, "before");
      return;
    }
  }

  setLinkDragOver(targetGroupId, lastItem.dataset.linkId, "after");
}

function setLinkDragOver(groupId, linkId, position) {
  if (
    dragOverLinkGroupId === groupId &&
    dragOverLinkId === linkId &&
    dragOverLinkPosition === position
  )
    return;
  clearLinkDragOver();
  dragOverLinkGroupId = groupId;
  dragOverLinkId = linkId;
  dragOverLinkPosition = position;
  const el = document.querySelector(`.link-item[data-link-id="${CSS.escape(linkId)}"]`);
  if (el) el.classList.add(position === "after" ? "drag-over-after" : "drag-over-before");
}

function setLinkDragOverEmpty(groupId, listEl) {
  if (dragOverLinkGroupId === groupId && !dragOverLinkId) return;
  clearLinkDragOver();
  dragOverLinkGroupId = groupId;
  dragOverLinkId = null;
  dragOverLinkPosition = null;
  listEl.classList.add("drag-over-empty");
}

function clearLinkDragOver() {
  document.querySelectorAll(".link-item.drag-over-before, .link-item.drag-over-after").forEach((el) => {
    el.classList.remove("drag-over-before", "drag-over-after");
  });
  document.querySelectorAll(".link-list.drag-over-empty").forEach((el) => {
    el.classList.remove("drag-over-empty");
  });
  dragOverLinkGroupId = null;
  dragOverLinkId = null;
  dragOverLinkPosition = null;
}

function moveLinkBetweenGroups(sourceGroup, targetGroup, linkId, insertIndex) {
  const currentIndex = sourceGroup.links.findIndex((l) => l.id === linkId);
  if (currentIndex === -1) return false;

  const [link] = sourceGroup.links.splice(currentIndex, 1);

  if (sourceGroup === targetGroup) {
    const normalized = currentIndex < insertIndex ? insertIndex - 1 : insertIndex;
    const nextIndex = Math.max(0, Math.min(normalized, targetGroup.links.length));
    targetGroup.links.splice(nextIndex, 0, link);
    return currentIndex !== nextIndex;
  }

  const nextIndex = Math.max(0, Math.min(insertIndex, targetGroup.links.length));
  targetGroup.links.splice(nextIndex, 0, link);
  return true;
}

async function finishLinkDrag(shouldSave, linkIdToSuppress = null) {
  const draggedId = draggingLinkId;
  clearLinkDragOver();
  draggingLinkId = null;
  document.body.classList.remove("link-drag-active");
  document.querySelectorAll(".link-item.dragging").forEach((el) => {
    el.classList.remove("dragging");
    if (draggedId && el.dataset.linkId === draggedId) el.dataset.dragged = "true";
  });
  if (linkIdToSuppress) {
    suppressNextLinkClickId = linkIdToSuppress;
    setTimeout(() => {
      if (suppressNextLinkClickId === linkIdToSuppress) suppressNextLinkClickId = null;
    }, 0);
  }
  if (shouldSave) await save();
  render();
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
document.getElementById("exportBtn").addEventListener("click", exportData);
document.getElementById("importBtn").addEventListener("click", () => {
  document.getElementById("importFile").click();
});
document.getElementById("importFile").addEventListener("change", handleImportFile);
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

// ---------- 导入 / 导出 ----------
function exportData() {
  const payload = {
    type: "quick-bookmark-backup",
    version: 1,
    exportedAt: new Date().toISOString(),
    data: state,
  };
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `quick-bookmark-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function handleImportFile(e) {
  const file = e.target.files?.[0];
  e.target.value = ""; // 允许下次选同一文件
  if (!file) return;

  let payload;
  try {
    const text = await file.text();
    payload = JSON.parse(text);
  } catch (err) {
    alert("文件解析失败：不是合法的 JSON。");
    return;
  }

  // 兼容两种格式：1) 带壳 { type, version, data }  2) 裸 { activeTabId, tabs }
  const incoming = payload?.data && payload?.tabs == null ? payload.data : payload;
  if (!incoming || !Array.isArray(incoming.tabs)) {
    alert("文件格式不正确：缺少 tabs 数组。");
    return;
  }

  const tabCount = incoming.tabs.length;
  const groupCount = incoming.tabs.reduce((s, t) => s + (t.groups?.length || 0), 0);
  const linkCount = incoming.tabs.reduce(
    (s, t) => s + (t.groups?.reduce((g, gp) => g + (gp.links?.length || 0), 0) || 0),
    0
  );

  const choice = prompt(
    `检测到 ${tabCount} 个标签 / ${groupCount} 个分组 / ${linkCount} 个链接。\n\n输入：\n  merge — 合并到当前数据（按标签名匹配，分组与链接追加）\n  replace — 完全覆盖当前所有数据\n  取消或留空 — 不导入`,
    "merge"
  );
  if (!choice) return;
  const mode = choice.trim().toLowerCase();
  if (mode !== "merge" && mode !== "replace") {
    alert(`未知模式：${choice}`);
    return;
  }

  if (mode === "replace") {
    if (!confirm("⚠️ 将覆盖当前全部数据，无法撤销。确定继续？")) return;
    state = normalizeImported(incoming);
  } else {
    state = mergeImported(state, incoming);
  }

  await save();
  render();
  closeSettings();
  alert(`✅ 导入完成（${mode}）`);
}

function normalizeImported(data) {
  // 给所有 id 一份保险：缺失或重复时重新生成
  const seen = new Set();
  const ensureId = (obj) => {
    if (!obj.id || seen.has(obj.id)) obj.id = genId();
    seen.add(obj.id);
  };
  const tabs = (data.tabs || []).map((t) => {
    const tab = { id: t.id, name: t.name || "未命名", groups: [] };
    ensureId(tab);
    tab.groups = (t.groups || []).map((g) => {
      const group = { id: g.id, name: g.name || "未命名分组", links: [] };
      ensureId(group);
      group.links = (g.links || [])
        .filter((l) => l && typeof l.url === "string")
        .map((l) => {
          const link = { id: l.id, name: l.name || l.url, url: l.url };
          ensureId(link);
          return link;
        });
      return group;
    });
    return tab;
  });
  if (tabs.length === 0) return defaultData();
  const activeTabId =
    tabs.find((t) => t.id === data.activeTabId)?.id || tabs[0].id;
  return { activeTabId, tabs };
}

function mergeImported(current, incoming) {
  const normalized = normalizeImported(incoming);
  const merged = {
    activeTabId: current.activeTabId,
    tabs: current.tabs.map((t) => ({
      id: t.id,
      name: t.name,
      groups: t.groups.map((g) => ({ id: g.id, name: g.name, links: g.links.slice() })),
    })),
  };

  normalized.tabs.forEach((srcTab) => {
    let dstTab = merged.tabs.find((t) => t.name === srcTab.name);
    if (!dstTab) {
      dstTab = { id: genId(), name: srcTab.name, groups: [] };
      merged.tabs.push(dstTab);
    }
    srcTab.groups.forEach((srcGroup) => {
      let dstGroup = dstTab.groups.find((g) => g.name === srcGroup.name);
      if (!dstGroup) {
        dstGroup = { id: genId(), name: srcGroup.name, links: [] };
        dstTab.groups.push(dstGroup);
      }
      srcGroup.links.forEach((srcLink) => {
        const exists = dstGroup.links.some(
          (l) => l.url === srcLink.url && (l.name || "") === (srcLink.name || "")
        );
        if (!exists) {
          dstGroup.links.push({ id: genId(), name: srcLink.name, url: srcLink.url });
        }
      });
    });
  });

  return merged;
}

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
