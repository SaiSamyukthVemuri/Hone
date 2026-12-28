import { createRoot } from "react-dom/client";
import "@/app/globals.css";
import "./film.css";
import { AreaExample, VisitsExample } from "@/tests/fixtures/hone-demo";

const charting = document.body.dataset.scene === "areas";

createRoot(document.getElementById("film")!).render(
  <>
    <aside>
      <strong>Hone</strong>
      <h1 id="instruction" />
    </aside>
    <section>
      <h2>{charting ? "Treatment areas" : "Completed visits by date"}</h2>
      {charting ? <AreaExample /> : <VisitsExample />}
    </section>
    <svg id="pointer" width="32" height="39" viewBox="0 0 32 39" aria-hidden="true">
      <path d="M2 2 L28 21 L16 22 L22 34 L16 37 L10 25 L2 33 Z" stroke="white" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  </>,
);
