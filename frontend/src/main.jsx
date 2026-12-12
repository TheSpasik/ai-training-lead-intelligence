/**
 * DISCOVERY: Mount the dashboard and its shared styles in the Vite browser entry point.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Dashboard } from "./features/dashboard/Dashboard.jsx";
import "./styles.css";

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <Dashboard />
  </StrictMode>,
);
