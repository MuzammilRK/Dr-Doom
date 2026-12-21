import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { AppProvider } from "./state/AppContext";
import { installWebBridge } from "./lib/webBridge";
import "./styles/theme.css";
import "./styles/app.css";
import "./styles/vision.css";
import "./styles/handsfree.css";
import "./styles/automation.css";
import "./styles/polish.css";
import "./styles/vault.css";

// The desktop app has its own engine. A plain browser gets the demo backend.
installWebBridge();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppProvider>
      <App />
    </AppProvider>
  </React.StrictMode>,
);
