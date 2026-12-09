import React from "react";
import ReactDOM from "react-dom/client";
import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import "./themes/mayo.css";
import { Theme } from "@astryxdesign/core/theme";
import { mayoTheme } from "./themes/mayo.js";
import App from "./App";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Theme theme={mayoTheme}>
      <App />
    </Theme>
  </React.StrictMode>,
);
