import { createApp } from "vue";
import { createPinia } from "pinia";
import "../../app/styles/tokens.css";
import "../../app/styles/base.css";
import "../../app/styles/layout.css";
import "../../app/styles/components.css";
import "./style.css";
import "../../app/styles/pdf.css";
import "../../app/modules/pdf-text.js";
import "../../app/modules/pdf.js";
import "../../app/modules/pdf-view.js";
import App from "./App.vue";
import { useStudy } from "./study";
const root = createApp(App).use(createPinia());
root.config.errorHandler = (e) => {
  console.error(e);
  useStudy().tip(e, "error");
};
window.addEventListener("unhandledrejection", (e) =>
  useStudy().tip(e.reason, "error"),
);
root.mount("#app");
