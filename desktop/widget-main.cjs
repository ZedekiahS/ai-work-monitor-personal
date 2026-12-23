// Standalone distribution, same collector and desktop lifecycle as Monitor.
process.env.AIWM_DEFAULT_VIEW = "widget";
// Releases carry the Monitor installer, which would not replace this app.
process.env.AIWM_UPDATE_CHECK = "0";
require("./main.cjs");
