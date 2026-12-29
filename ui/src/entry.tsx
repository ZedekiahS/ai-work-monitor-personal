import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./main";
import "./styles.css";
import "./platform.css";
import "./space-cleanup.css";
import "./project-instructions.css";
import "./skills.css";
import "./mcp.css";
import "./waste.css";
import "./session-search.css";
import "./processes.css";
import "./model-test.css";
import "./environment-migration.css";
import "./widget.css";
import "./pet.css";
import "./update.css";
import "./app-settings.css";
import "./tool-order.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
