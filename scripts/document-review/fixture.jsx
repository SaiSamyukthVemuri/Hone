import { createRoot } from "react-dom/client";
import { useState } from "react";
import { DocumentReview } from "@/components/document-review/DocumentReview";

function Fixture() {
  const [view, setView] = useState("machine");
  const [draft, setDraft] = useState({});
  const apply = view === "card" || view === "receipt" ? setDraft : undefined;
  return (
    <>
      <select aria-label="Tool" value={view} onChange={e => { setDraft({}); setView(e.target.value); }}>
        {["card", "machine", "receipt", "insurance"].map(tool => <option key={tool}>{tool}</option>)}
      </select>
      <DocumentReview key={view} kind={view} onApply={apply} />
      <output>{JSON.stringify(draft)}</output>
    </>
  );
}

createRoot(document.querySelector("main")).render(<Fixture />);
