const fs = require("node:fs");
const path = require("node:path");

// Machine-local settings. Never copy login registration or session URLs into
// a monitor backup, and never derive a launch URL from an arbitrary string.
const defaults = {
  closeAction: "tray", startPage: "home", rememberWindow: true,
  restorePet: true, restoreWidget: true, zoom: 100, toolOrder: [], hiddenTools: [],
};
const pages = new Set([
  "home", "app-settings", "overview", "live", "history", "search", "usage",
  "processes", "accounts", "company", "settings", "environment", "space",
  "instructions", "skills", "mcp", "model-test", "references", "migration", "pet",
]);
function valid(key, value) {
  switch (key) {
    case "closeAction": return ["tray", "quit", "ask"].includes(value);
    case "startPage": return ["home", "overview", "last"].includes(value);
    case "zoom": return [90, 100, 110, 125, 150].includes(value);
    case "toolOrder":
    case "hiddenTools":
      return Array.isArray(value) && value.length <= 100 &&
        value.every(v => typeof v === "string" && /^[a-z][a-z0-9-]{0,49}$/.test(v)) &&
        new Set(value).size === value.length;
    default: return typeof defaults[key] === "boolean" && typeof value === "boolean";
  }
}
function validBounds(b) {
  return b && [b.x, b.y, b.width, b.height].every(n => Number.isInteger(n) && Math.abs(n) <= 1_000_000)
    && b.width > 0 && b.height > 0;
}
function windowOptions(saved, screen) {
  const b = saved?.bounds;
  const area = (b ? screen.getDisplayMatching(b) : screen.getPrimaryDisplay()).workArea;
  const minWidth = Math.min(area.width, 900), minHeight = Math.min(area.height, 640);
  const width = Math.min(area.width, Math.max(minWidth, b?.width ?? 1440));
  const height = Math.min(area.height, Math.max(minHeight, b?.height ?? 940));
  return {
    width, height, minWidth, minHeight,
    ...(b && {
      x: Math.min(Math.max(area.x, b.x), area.x + area.width - width),
      y: Math.min(Math.max(area.y, b.y), area.y + area.height - height),
    }),
  };
}
function createAppPreferences(userData, reportError) {
  const file = path.join(userData, "app-preferences.json");
  let prefs = { ...defaults }, lastPage, placement, silentLogin = true;
  if (fs.existsSync(file)) {
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const key of Object.keys(defaults)) {
        if (valid(key, data[key])) prefs[key] = data[key];
      }
      if (pages.has(data.lastPage)) lastPage = data.lastPage;
      if (validBounds(data.placement?.bounds)) placement = data.placement;
      silentLogin = data.silentLogin !== false;
    } catch {
      reportError("APP_PREFERENCES_RECOVERED");
    }
  }
  function write(next, position, page, silent) {
    fs.writeFileSync(file + ".tmp", JSON.stringify({
      ...next, placement: position, lastPage: page, silentLogin: silent,
    }) + "\n");
    fs.renameSync(file + ".tmp", file);
    prefs = next;
    placement = position;
    lastPage = page;
    silentLogin = silent;
  }
  return {
    get: () => prefs,
    getSilentLogin: () => silentLogin,
    setSilentLogin: value => write(prefs, placement, lastPage, value),
    startPage: () => prefs.startPage !== "last" ? prefs.startPage :
      !lastPage || prefs.hiddenTools.includes(lastPage) ? "home" : lastPage,
    windowOptions: screen => windowOptions(prefs.rememberWindow && placement, screen),
    maximized: () => prefs.rememberWindow && placement?.maximized === true,
    update(patch) {
      if (!patch || typeof patch !== "object" || Array.isArray(patch) ||
          !Object.entries(patch).every(([key, v]) => Object.hasOwn(defaults, key) && valid(key, v)))
        throw Error("应用设置无效。");
      const next = { ...prefs, ...patch };
      write(next, next.rememberWindow ? placement : undefined,
        next.startPage === "last" ? lastPage : undefined, silentLogin);
    },
    remember(win) {
      if (!win || win.isDestroyed()) return;
      let page, position;
      if (prefs.startPage === "last") {
        const id = win.webContents.getURL().split("#")[1]?.split("?")[0];
        if (pages.has(id)) page = id;
      }
      if (prefs.rememberWindow) {
        position = { bounds: win.getNormalBounds(), maximized: win.isMaximized() };
      }
      if (page !== lastPage || JSON.stringify(position) !== JSON.stringify(placement))
        write(prefs, position, page, silentLogin);
    },
  };
}

module.exports = { createAppPreferences, windowOptions };
