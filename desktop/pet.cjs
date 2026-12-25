// The desktop pets: one small transparent window per AI, so each can be put
// anywhere, sized and dressed on its own. The other choices apply to all of them.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const ids = ["codex", "claude"];
const baseWidth = 136,
  baseHeight = 188;
const defaults = {
  visible: false,
  pinned: true,
  lively: true,
  talk: "some",
  opacity: 1,
  codex: true,
  claude: true,
  codexScale: 1,
  claudeScale: 1,
  codexSkin: "",
  claudeSkin: "",
};
const flags = ["visible", "pinned", "lively", ...ids],
  skins = ids.map((id) => id + "Skin");
const ranges = { codexScale: [0.6, 2], claudeScale: [0.6, 2], opacity: [0.3, 1] };
const inRange = (key, value) => typeof value === "number" && value >= ranges[key][0] && value <= ranges[key][1];
const talks = [["off", "不说话"], ["some", "偶尔"], ["often", "经常"]];
const validTalk = (value) => talks.some(([talk]) => talk === value);
/** The only links a click may open outside the platform. */
const links = /^(codex:\/\/threads|claude:\/\/claude\.ai\/claude-code-desktop)\/[\w-]+$/;
const validSkin = (value) => typeof value === "string" && value.length <= 300;

function validatePetPreferences(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Invalid pet preferences object");
  const next = { ...defaults };
  for (const key of flags) if (typeof value[key] === "boolean") next[key] = value[key];
  for (const key of skins) if (validSkin(value[key])) next[key] = value[key];
  if (validTalk(value.talk)) next.talk = value.talk;
  for (const key of Object.keys(ranges)) if (inRange(key, value[key])) next[key] = value[key];
  if (!ids.some((id) => next[id])) for (const id of ids) next[id] = true;
  for (const id of ids)
    if (Number.isFinite(value[id + "X"]) && Number.isFinite(value[id + "Feet"])) {
      next[id + "X"] = Math.round(value[id + "X"]);
      next[id + "Feet"] = Math.round(value[id + "Feet"]);
    }
  return next;
}
const widthOf = (id, preferences) => Math.round(baseWidth * preferences[id + "Scale"]);
/** A position is the middle of the feet, so resizing never lifts a pet off its spot. */
function petBounds(id, preferences, screen) {
  const width = widthOf(id, preferences),
    height = Math.round(baseHeight * preferences[id + "Scale"]);
  const x = preferences[id + "X"],
    feet = preferences[id + "Feet"];
  const placed = Number.isFinite(x) && Number.isFinite(feet);
  const area = (placed ? screen.getDisplayNearestPoint({ x, y: feet }) : screen.getPrimaryDisplay()).workArea;
  const right = area.x + area.width,
    floor = area.y + area.height;
  // At first they stand side by side on the taskbar, in the bottom right corner.
  const left = placed ? Math.round(x - width / 2)
    : ids.slice(ids.indexOf(id)).reduce((edge, other) => edge - widthOf(other, preferences), right - 24);
  const top = (placed ? feet : floor) - height;
  return {
    width,
    height,
    x: Math.max(area.x, Math.min(left, right - width)),
    y: Math.max(area.y, Math.min(top, floor - height)),
  };
}

const talkWidth = 250,
  talkHeight = 110;
/** Room for a speech bubble over a pet, or under it at the top of the screen. */
function talkPlace(pet, gap, area) {
  const middle = pet.x + pet.width / 2;
  const x = Math.round(Math.max(area.x, Math.min(middle - talkWidth / 2, area.x + area.width - talkWidth)));
  const above = Math.round(pet.y + gap - talkHeight),
    below = above < area.y;
  return {
    bounds: { x, y: below ? pet.y + pet.height : above, width: talkWidth, height: talkHeight },
    below,
    tail: Math.round(Math.max(22, Math.min(middle - x, talkWidth - 22))),
  };
}

function createPet({
  electron, base, launchToken, userData, skinFolder, icon, monitor, showMonitor, isQuitting, reportError,
}) {
  const { app, BrowserWindow, Menu, ipcMain, screen, shell } = electron;
  const file = path.join(userData, "desktop-pet.json");
  let preferences = { ...defaults };
  if (fs.existsSync(file)) {
    // Read errors are not corrupt JSON; never overwrite an unreadable file.
    const content = fs.readFileSync(file, "utf8");
    try {
      preferences = validatePetPreferences(JSON.parse(content));
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
      fs.renameSync(file, file + ".corrupt-" + randomUUID());
      reportError("PET_PREFERENCES_RECOVERED");
    }
  }
  const windows = new Map();
  let drag = null,
    // The bubble has a window of its own, so that the pets' windows need not be
    // large and block clicks around them.
    bubble = null,
    speaker = null;
  const windowOf = (id) => {
    const window = windows.get(id);
    return window && !window.isDestroyed() ? window : null;
  };
  const petOf = (event) => ids.find((id) => windowOf(id)?.webContents === event.sender);
  const talkWindow = () => (bubble && !bubble.isDestroyed() ? bubble : null);
  const state = () => ({ ...preferences });
  const trusted = (event) => {
    if (!petOf(event) && talkWindow()?.webContents !== event.sender && monitor()?.webContents !== event.sender) return false;
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return false;
    const url = new URL(event.senderFrame.url);
    return url.origin === new URL(base).origin && url.pathname === "/";
  };
  function save(change) {
    const next = validatePetPreferences({ ...preferences, ...change });
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(file + ".tmp", JSON.stringify(next) + "\n");
    fs.renameSync(file + ".tmp", file);
    preferences = next;
    // The tool page and the pets themselves both show these choices.
    for (const target of [...ids.map(windowOf), talkWindow(), monitor()])
      target?.webContents.send("aiwm-pet-state", state());
  }
  function dress(id) {
    const window = windowOf(id);
    if (!window) return;
    window.setBounds(petBounds(id, preferences, screen));
    window.setOpacity(preferences.opacity);
    window.setAlwaysOnTop(preferences.pinned, preferences.pinned ? "screen-saver" : "normal");
  }
  function placeTalk() {
    const window = talkWindow(), pet = speaker && windowOf(speaker.id);
    if (!window || !pet?.isVisible()) return false;
    const bounds = pet.getBounds();
    const { bounds: room, ...place } = talkPlace(
      bounds, speaker.gap * preferences[speaker.id + "Scale"],
      screen.getDisplayNearestPoint({ x: bounds.x + Math.round(bounds.width / 2), y: bounds.y }).workArea,
    );
    window.setBounds(room);
    window.webContents.send("aiwm-pet-talk", place);
    return true;
  }
  function open(bounds, options, preload) {
    const window = new BrowserWindow({
      ...bounds,
      title: "AI 桌宠",
      icon,
      frame: false,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: preferences.pinned,
      skipTaskbar: true,
      transparent: true,
      hasShadow: false,
      show: false,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        ...preload,
      },
      ...options,
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event, url) => {
      if (new URL(url).origin !== new URL(base).origin) event.preventDefault();
    });
    return window;
  }
  async function create(id) {
    const window = open(petBounds(id, preferences, screen));
    windows.set(id, window);
    window.on("close", (event) => {
      if (isQuitting()) return;
      event.preventDefault();
      hide().catch(() => reportError("PET_PREFERENCES_WRITE_FAILED"));
    });
    // Some programs minimize every other window. A pet has no taskbar button to
    // bring it back with, so it returns by itself once they had time to finish.
    let returning = null;
    window.on("minimize", () => {
      clearTimeout(returning);
      returning = setTimeout(() => {
        if (!isQuitting() && windowOf(id)?.isMinimized()) refresh().catch(() => reportError("PET_OPEN_FAILED"));
      }, 4000);
    });
    try {
      await window.loadURL(base + "/?view=pet&pet=" + id + "&launch=" + launchToken);
    } catch (error) {
      // Without this, a later attempt would show the empty window.
      windows.delete(id);
      window.destroy();
      throw error;
    }
  }
  async function applyTalk() {
    if (!preferences.visible || preferences.talk === "off") {
      talkWindow()?.destroy();
      bubble = speaker = null;
      return;
    }
    if (!talkWindow()) {
      // It is hidden most of the time and still has to notice what happens.
      const window = bubble = open({ x: 0, y: 0, width: talkWidth, height: talkHeight }, { focusable: false }, { backgroundThrottling: false });
      window.setIgnoreMouseEvents(true);
      try {
        await window.loadURL(base + "/?view=pet-talk&launch=" + launchToken);
      } catch (error) {
        window.destroy();
        throw error;
      }
    }
    talkWindow()?.setAlwaysOnTop(preferences.pinned, preferences.pinned ? "screen-saver" : "normal");
    placeTalk();
  }
  /** Brings the windows in line with the preferences. */
  async function apply() {
    for (const id of ids) {
      if (!preferences.visible || !preferences[id]) {
        windowOf(id)?.hide();
        continue;
      }
      if (!windowOf(id)) await create(id);
      // The choice may have changed while the page was loading.
      if (!preferences.visible || !preferences[id]) continue;
      // Its place on screen belongs to the restored window, not to the minimized one.
      if (windowOf(id).isMinimized()) windowOf(id).showInactive();
      // Displays may also have changed while the pet was hidden.
      dress(id);
      // A pet turning up must not take the keyboard away from what the user is typing in.
      windowOf(id).showInactive();
    }
    await applyTalk();
    return state();
  }
  // One change at a time, so two quick ones cannot each create a window.
  let queue = Promise.resolve();
  function refresh() {
    const done = queue.then(apply);
    queue = done.catch(() => {});
    return done;
  }
  function change(value) {
    save(value);
    return refresh();
  }
  const show = () => change({ visible: true });
  const hide = async () => {
    drag = null;
    return change({ visible: false });
  };
  /** The task's conversation in the app it runs in, when that app is installed and has a link to it. */
  async function clientLink(pet, session) {
    const response = await fetch(base + "/api/pet/link?" + new URLSearchParams({ pet, session }), {
      headers: { Authorization: "Bearer " + launchToken },
      signal: AbortSignal.timeout(3000),
    });
    const { url } = await response.json();
    // Without an app for it, Windows would offer to look for one in its store.
    return links.test(url) && app.getApplicationNameForProtocol(url) ? url : null;
  }
  async function openTask(pet, session) {
    const url = await clientLink(pet, session).catch(() => null);
    if (url) await shell.openExternal(url);
    else await showMonitor("live?session=" + encodeURIComponent(session));
  }
  function popup(id, tasks, full) {
    const run = (action) => () => {
      Promise.resolve().then(action).catch(() => reportError("PET_COMMAND_FAILED"));
    };
    const items = tasks.map((task) => ({ label: task.label.replace(/&/g, "&&"), click: run(() => openTask(id, task.id)) }));
    if (full) {
      const other = ids.find((x) => x !== id);
      if (items.length) items.push({ type: "separator" });
      items.push(
        { label: "打开 AI Monitor", click: run(() => showMonitor("live")) },
        { label: "桌宠设置", click: run(() => showMonitor("pet")) },
        { type: "separator" },
        {
          label: "始终置顶", type: "checkbox", checked: preferences.pinned,
          click: run(() => change({ pinned: !preferences.pinned })),
        },
        {
          label: "大小",
          submenu: [["小", 0.75], ["标准", 1], ["大", 1.35], ["特大", 1.75]].map(([label, scale]) => ({
            label, type: "radio", checked: preferences[id + "Scale"] === scale, click: run(() => change({ [id + "Scale"]: scale })),
          })),
        },
        {
          label: "说话",
          submenu: talks.map(([talk, label]) => ({
            label, type: "radio", checked: preferences.talk === talk, click: run(() => change({ talk })),
          })),
        },
        { type: "separator" },
        ...(preferences[other] ? [{ label: "只收起这一只", click: run(() => change({ [id]: false })) }] : []),
        { label: "收起桌宠", click: run(hide) },
      );
    }
    Menu.buildFromTemplate(items).popup({ window: windowOf(id) });
  }
  function readTasks(value) {
    if (!Array.isArray(value) || value.length > 50) throw Error("无效的任务列表");
    return value.map(({ id, label }) => {
      if (typeof id !== "string" || id.length > 500 || typeof label !== "string") throw Error("无效的任务列表");
      return { id, label: label.length > 60 ? label.slice(0, 59) + "…" : label };
    });
  }
  async function command(event, action, value) {
    // Only our authenticated local document's main frame may control desktop windows.
    if (!trusted(event)) throw Error("无法从此页面操作桌宠");
    if (["menu", "tasks", "dragStart", "dragMove", "dragEnd"].includes(action)) {
      const id = petOf(event);
      if (!id) throw Error("请直接操作桌宠");
      const window = windowOf(id);
      if (action === "menu" || action === "tasks") popup(id, readTasks(value), action === "menu");
      else if (action === "dragStart") drag = { id, cursor: screen.getCursorScreenPoint(), bounds: window.getBounds() };
      else if (drag?.id === id) {
        const { x, y, width, height } = drag.bounds;
        const point = screen.getCursorScreenPoint();
        const place = {
          [id + "X"]: Math.round(x + width / 2 + point.x - drag.cursor.x),
          [id + "Feet"]: Math.round(y + height + point.y - drag.cursor.y),
        };
        const bounds = petBounds(id, { ...preferences, ...place }, screen);
        window.setBounds(bounds);
        if (speaker?.id === id) placeTalk();
        if (action === "dragEnd") {
          drag = null;
          save({ [id + "X"]: bounds.x + bounds.width / 2, [id + "Feet"]: bounds.y + bounds.height });
          const friend = windowOf(ids.find((other) => other !== id));
          if (friend?.isVisible()) {
            const near = friend.getBounds();
            const across = near.x + near.width / 2 - bounds.x - bounds.width / 2,
              down = near.y + near.height - bounds.y - bounds.height;
            if (Math.hypot(across, down) < (near.width + bounds.width) * 0.6)
              for (const target of [window, friend]) target.webContents.send("aiwm-pet-greet");
          }
        }
      }
      return state();
    }
    if (action === "say" || action === "hush") {
      if (event.sender !== talkWindow()?.webContents) throw Error("只有对话气泡可以说话");
      speaker = null;
      if (action === "say") {
        if (!ids.includes(value?.id) || !(value.gap >= 0 && value.gap <= baseHeight)) throw Error("无效的气泡");
        speaker = { id: value.id, gap: value.gap };
      }
      if (placeTalk()) talkWindow().showInactive();
      else talkWindow().hide();
      return state();
    }
    switch (action) {
      case "state":
        return state();
      case "show":
        return show();
      case "hide":
        return hide();
      case "open":
        if (typeof value !== "string" || value.length > 500) throw Error("无效的任务");
        await openTask(petOf(event), value);
        return state();
      case "folder": {
        fs.mkdirSync(skinFolder, { recursive: true });
        const problem = await shell.openPath(skinFolder);
        if (problem) throw Error("打不开形象文件夹：" + skinFolder);
        return state();
      }
      case "pinned":
      case "lively":
      case "codex":
      case "claude":
        if (typeof value !== "boolean") throw Error("无效的桌宠设置");
        if (!value && ids.includes(action) && !ids.some((id) => id !== action && preferences[id]))
          throw Error("至少保留一只桌宠；不想显示时可以收起。");
        return change({ [action]: value });
      case "codexScale":
      case "claudeScale":
      case "opacity":
        if (!inRange(action, value)) throw Error("无效的桌宠设置");
        return change({ [action]: value });
      case "talk":
        if (!validTalk(value)) throw Error("无效的桌宠设置");
        return change({ talk: value });
      case "codexSkin":
      case "claudeSkin":
        if (!validSkin(value)) throw Error("无效的形象");
        return change({ [action]: value });
      default:
        throw Error("未知的桌宠操作");
    }
  }
  ipcMain.handle("aiwm-pet", command);
  return { show, hide, state };
}
module.exports = { createPet, petBounds, talkPlace, validatePetPreferences };
