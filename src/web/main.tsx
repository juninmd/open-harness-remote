import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { SonidoProvider } from "@juninmd/sonido";
import "./sonido-styles";
import { App } from "./App";
import { ErrorBoundary } from "./app/ErrorBoundary";
import { registerServiceWorker } from "./pwa/register";
import "./styles.css";
import "./tailwind.css";
import "./sonido-overrides.css";
import "./focus.css";
import "./shell.css";
import "./inspector.css";
import "./polish.css";
import "./mobile.css";
import "./phone.css";

createRoot(document.getElementById("root")!).render(<StrictMode><SonidoProvider locale="pt-BR"><ErrorBoundary><App /></ErrorBoundary></SonidoProvider></StrictMode>);

registerServiceWorker();
