"use client";

import { useState } from "react";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import { StatusPill } from "@/components/ui/status-pill";
import { archiveCategory, createCategory, KIND_LABEL, mergeCategory, moveCategory, canCombine, renameCategory, setConsumable, type CategoryChange, type CategorySet, type ExpenseCategory } from "@/lib/practice-finance/categories";

import type { PracticeFinanceApi } from "./api";
import { Notice } from "./bits";

const categoryRowClass = "flex flex-col gap-2 border-t border-line px-3 py-2.5 first:border-t-0 sm:flex-row sm:items-center";

function RenameCategoryRow({ initialLabel, currentLabel, visible, onRename, onClose }: {
  initialLabel: string;
  currentLabel: string;
  visible: boolean;
  onRename: (label: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [label, setLabel] = useState(initialLabel);
  if (!visible) return null;

  return (
    <li className={categoryRowClass}>
      <form className="flex flex-1 gap-2" onSubmit={async (e) => {
        e.preventDefault();
        if (await onRename(label)) onClose();
      }}>
        <input aria-label={`New name for ${currentLabel}`} value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} className={fieldControlClass()} autoFocus />
        <Button type="submit" size="sm" variant="primary">Save</Button>
        <Button size="sm" onClick={onClose}>Cancel</Button>
      </form>
    </li>
  );
}

export function CategoriesPanel({ api, categories, onSaved }: { api: PracticeFinanceApi; categories: CategorySet; onSaved: (s: CategorySet) => void }) {
  const [set, setSet] = useState<CategorySet>(categories);
  const [msg, setMsg] = useState<{ tone: "info" | "warning"; text: string } | null>(null);
  const [editing, setEditing] = useState<{ key: string; label: string } | null>(null);
  const [classifying, setClassifying] = useState<{ key: string; label: string; consumable: boolean } | null>(null);
  const [merging, setMerging] = useState<{ from: string; into: string } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState(false);

  async function apply(change: CategoryChange, done: string) {
    if (!change.ok) { setMsg({ tone: "warning", text: change.message }); return false; }
    setBusy(true);
    const r = await api.saveCategories(change.set);
    setBusy(false);
    if (!r.ok) { setMsg({ tone: "warning", text: r.message }); return false; }
    setSet(r.set);
    onSaved(r.set);
    setMsg({ tone: "info", text: done });
    return true;
  }

  const isVisible = (c: CategorySet[number]) => c.mergedInto === null && (showArchived || !c.archived);
  const live = set.filter(isVisible);
  const targets = (from: string) => {
    const source = set.find((x) => x.key === from);
    if (!source || set.some((x) => x.mergedInto === from)) return [];
    return set.filter((c) => !c.archived && !c.mergedInto && canCombine(source, c));
  };

  return (
    <div className="flex max-w-[760px] flex-col gap-4">
      <h2 className="font-semibold">Manage categories</h2>
      <p className="text-sm text-fg-muted">Past transactions always keep their category. Archiving hides a category from new transactions. Merging moves it into another category in every report without changing past records.</p>
      <NewCategoryForm
        busy={busy}
        onCreate={(name, kind) => apply(createCategory(set, name, kind), `Added ${name.trim()}.`)}
      />
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} className="h-5 w-5" />Show archived categories</label>
      <ul className="flex flex-col rounded-lg border border-line">
        {set.map((c) => {
          if (editing?.key === c.key) {
            return (
              <RenameCategoryRow
                key={c.key}
                initialLabel={editing.label}
                currentLabel={c.label}
                visible={isVisible(c)}
                onRename={(label) => apply(renameCategory(set, c.key, label), "Renamed.")}
                onClose={() => setEditing(null)}
              />
            );
          }
          if (!isVisible(c)) return null;
          return (
            <li key={c.key} className={categoryRowClass}>
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-sm">
                <b className="font-medium">{c.label}</b>
                {c.kind !== "operating" ? <StatusPill tone="info">{KIND_LABEL[c.kind]}</StatusPill> : null}
                {c.archived ? <StatusPill>Archived</StatusPill> : null}
                {c.kind === "operating" && c.key !== "processing_fees" && !set.some((x) => x.mergedInto === c.key) ? (
                  <label className="flex items-center gap-1 text-xs text-fg-muted"><input type="checkbox" checked={c.consumable} onChange={(e) => setClassifying({ key: c.key, label: c.label, consumable: e.target.checked })} className="h-4 w-4" />Consumable</label>
                ) : null}
              </span>
              <span className="flex flex-wrap gap-1">
                <Button size="sm" variant="quiet" aria-label={`Move ${c.label} up`} disabled={c === live[0]} onClick={() => void apply(moveCategory(set, c.key, -1), "Order saved.")}>Up</Button>
                <Button size="sm" variant="quiet" aria-label={`Move ${c.label} down`} disabled={c === live.at(-1)} onClick={() => void apply(moveCategory(set, c.key, 1), "Order saved.")}>Down</Button>
                <Button size="sm" variant="quiet" aria-label={`Rename ${c.label}`} onClick={() => setEditing({ key: c.key, label: c.label })}>Rename</Button>
                {c.key !== "processing_fees" ? <Button size="sm" variant="quiet" aria-label={`Merge ${c.label}`} disabled={c.archived || targets(c.key).length === 0} onClick={() => setMerging({ from: c.key, into: targets(c.key)[0]!.key })}>Merge</Button> : null}
                {c.key !== "processing_fees" ? <Button size="sm" variant="quiet" aria-label={`${c.archived ? "Restore" : "Archive"} ${c.label}`} onClick={() => void apply(archiveCategory(set, c.key, !c.archived), c.archived ? "Restored." : "Archived. Past expenses keep it.")}>{c.archived ? "Restore" : "Archive"}</Button> : null}
              </span>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={classifying !== null}
        title="Change consumables reporting?"
        description={classifying ? `${classifying.label} will ${classifying.consumable ? "count" : "no longer count"} toward consumables, including previous periods. Transaction amounts will stay the same.` : ""}
        confirmLabel="Update reports"
        pending={busy}
        onCancel={() => setClassifying(null)}
        onConfirm={async () => {
          if (classifying && await apply(setConsumable(set, classifying.key, classifying.consumable), "Saved.")) setClassifying(null);
        }}
      />
      <ConfirmDialog
        open={merging !== null}
        title="Merge this category?"
        description={merging ? `Reports will show ${set.find((x) => x.key === merging.from)?.label} under the category you choose. Past transactions keep their original record, and a merge can't be undone.` : ""}
        confirmLabel="Merge categories"
        pending={busy}
        onCancel={() => setMerging(null)}
        onConfirm={async () => { if (merging && (await apply(mergeCategory(set, merging.from, merging.into), "Merged."))) setMerging(null); }}
      >
        {merging ? (
          <label className="mt-3 flex flex-col gap-1 text-sm">Merge into
            <select value={merging.into} onChange={(e) => setMerging({ ...merging, into: e.target.value })} className={fieldControlClass()}>
              {targets(merging.from).map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select>
          </label>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}

function NewCategoryForm({ busy, onCreate }: {
  busy: boolean;
  onCreate: (name: string, kind: ExpenseCategory["kind"]) => Promise<boolean>;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ExpenseCategory["kind"]>("operating");

  return (
    <form
      className="flex flex-wrap items-end gap-2 rounded-lg border border-line p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await onCreate(name, kind)) setName("");
      }}
    >
      <label className="flex min-w-[200px] flex-1 flex-col gap-1 text-sm">New category<input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className={fieldControlClass()} /></label>
      <label className="flex flex-col gap-1 text-sm">Reports as
        <select value={kind} onChange={(e) => setKind(e.target.value as ExpenseCategory["kind"])} className={fieldControlClass()}>
          {(["operating", "equipment", "deposit", "income"] as const).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </select>
      </label>
      <Button type="submit" variant="primary" pending={busy}>Add category</Button>
    </form>
  );
}
