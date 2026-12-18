import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { SideApp } from "./side/SideApp";
import { ToastProvider } from "./ui";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ToastProvider>
      <SideApp />
    </ToastProvider>
  </StrictMode>,
);
