// src/main.jsx
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.jsx";
import ResetPassword from "./ResetPassword.jsx";
import "./index.css";

document.documentElement.classList.add('dark');

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}

const path = window.location.pathname;
const Root = path === "/reset" ? ResetPassword : App;

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <Root />   {/* <-- was <App /> */}
  </React.StrictMode>
);
