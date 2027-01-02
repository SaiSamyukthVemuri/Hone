"use client";

import { Fragment, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { PendingLink } from "@/components/pending-link";
import { useMountedByClient } from "@/components/motion/mounted-by-client";
import { useChartingView } from "@/components/charting-view-context";
import type { RecordActionResult } from "./actions";
import { PROBE_OPTIONS } from "@/lib/probes";
import {
  DISCARD_PREVIOUS_LIMIT, earlierOpenBatches,
  type OpenDisinfectantBatch,
} from "@/lib/record-keeping/disinfectant-batch-line";

function ProbeClassificationField({
  defaultValue,
}: {
  defaultValue?: string | null;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm">
      <span className="font-medium text-neutral-700 dark:text-neutral-300">
        Probe (optional)
      </span>
      <select
        name="probe_key"
        defaultValue={defaultValue ?? ""}
        data-testid="sterile-probe-key"
        className="w-full min-w-0 max-w-full min-h-[2.75rem] truncate rounded-md border border-neutral-300 bg-white px-3 py-2.5 text-base outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
      >
        <option value="">Not a probe / not classified</option>
        {PROBE_OPTIONS.map((o) => (
          <option key={o.key} value={o.key}>
            {o.displayLabel}
          </option>
        ))}
      </select>
      <span className="text-xs text-neutral-500">
        Link this inventory item to a probe so its lot appears while charting
        that exact probe.
      </span>
    </label>
  );
}

export type OperatorOption = { id: string; name: string };
export type ClientContactOption = {
  id: string;
  name: string;
  phone: string;
  address: string;
};

const OTHER_OPERATOR = "__other__";

type Action = (formData: FormData) => Promise<RecordActionResult>;

export const MANUFACTURER_OPTIONS = ["Protec", "Ballet", "Sterex", "Velona"] as const;
const OTHER_MANUFACTURER = "__other__";

const INPUT_CLS =
  "min-h-11 w-full min-w-0 rounded-md border border-neutral-300 bg-white px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-offset-1 sm:text-sm dark:border-neutral-700 dark:bg-neutral-950";
const LABEL_CLS =
  "text-sm font-medium text-neutral-700 dark:text-neutral-300";

function RecordFields({
  title,
  children,
  onChange,
}: {
  title: string;
  children: React.ReactNode;
  onChange?: React.FormEventHandler<HTMLFieldSetElement>;
}) {
  return (
    <fieldset onChange={onChange} className="min-w-0 rounded-xl border border-neutral-200 px-4 pb-5 pt-3 sm:px-5 dark:border-neutral-800">
      <legend className="px-1 text-base font-semibold">{title}</legend>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}

function AddRecordForm({
  action,
  submitLabel,
  children,
  onAfterSuccess,
  backHref,
}: {
  action: Action;
  submitLabel: string;
  children: React.ReactNode;
  onAfterSuccess?: () => void;
  backHref?: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [resetKey, setResetKey] = useState(0);
  const errorRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [error]);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const fd = new FormData(form);
        setError(null);
        setSaved(false);
        setWarning(null);
        startTransition(async () => {
          const res = await action(fd);
          if (res.ok) {
            form.reset();
            setResetKey((k) => k + 1);
            setSaved(true);
            setWarning(res.warning ?? null);
            onAfterSuccess?.();
            router.refresh();
          } else {
            setError(res.error);
          }
        });
      }}
      className="flex min-w-0 flex-col gap-5"
    >
      <Fragment key={resetKey}>{children}</Fragment>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-neutral-900 px-5 py-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
        >
          {pending ? "Saving…" : submitLabel}
        </button>
        {backHref && !pending && (
          <PendingLink href={backHref} className="inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium underline-offset-4 hover:underline" pendingLabel="Opening logbook…">
            {saved ? "Back to logbook" : "Cancel"}
          </PendingLink>
        )}
        {saved && (
          <span className="text-sm text-green-700 dark:text-green-400" role="status">
            Record saved.
          </span>
        )}
        {error && (
          <span ref={errorRef} className="scroll-my-24 text-sm text-red-600 dark:text-red-400" role="alert">
            {error}
          </span>
        )}
        {warning && (
          <span className="text-sm text-warning-fg" role="alert">
            {warning}
          </span>
        )}
      </div>
    </form>
  );
}

function Field({
  label,
  name,
  type = "text",
  required = false,
  placeholder,
  wide = false,
  defaultValue,
  hint,
}: {
  label: string;
  name: string;
  type?: string;
  required?: boolean;
  placeholder?: string;
  wide?: boolean;
  defaultValue?: string;
  hint?: string;
}) {
  return (
    <label className={`flex flex-col gap-1 ${wide ? "sm:col-span-2" : ""}`}>
      <span className={LABEL_CLS}>
        {label}
        {required ? "" : " (optional)"}
      </span>
      <input
        type={type}
        name={name}
        required={required}
        placeholder={placeholder}
        defaultValue={defaultValue}
        className={INPUT_CLS}
      />
      {hint && <span className="text-xs text-neutral-500">{hint}</span>}
    </label>
  );
}

function NotesField({
  name = "notes",
  defaultValue,
}: {
  name?: string;
  defaultValue?: string;
}) {
  return (
    <label className="flex flex-col gap-1 sm:col-span-2">
      <span className={LABEL_CLS}>Notes (optional)</span>
      <textarea
        name={name}
        rows={2}
        defaultValue={defaultValue}
        className={INPUT_CLS}
      />
    </label>
  );
}

const PILL_ON =
  "rounded-full bg-neutral-900 px-4 py-2 text-sm font-medium text-white dark:bg-white dark:text-neutral-900";
const PILL_OFF =
  "rounded-full border border-neutral-300 bg-white px-4 py-2 text-sm text-neutral-700 hover:border-neutral-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300";

function OperatorPicker({
  staff,
  currentPractitionerId,
  defaultPractitionerId,
  defaultName,
}: {
  staff: OperatorOption[];
  currentPractitionerId: string;
  defaultPractitionerId?: string | null;
  defaultName?: string;
}) {
  const savedIsStaff =
    !!defaultPractitionerId && staff.some((s) => s.id === defaultPractitionerId);
  const initial = savedIsStaff
    ? (defaultPractitionerId as string)
    : defaultName !== undefined
      ? OTHER_OPERATOR
      : currentPractitionerId;
  const [sel, setSel] = useState(initial);
  const isOther = sel === OTHER_OPERATOR;
  return (
    <>
      <label className="flex flex-col gap-1">
        <span className={LABEL_CLS}>Operator</span>
        <select
          name="operator_practitioner_id"
          value={sel}
          onChange={(e) => setSel(e.target.value)}
          className={INPUT_CLS}
        >
          {staff.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.id === currentPractitionerId ? " (you)" : ""}
            </option>
          ))}
          {!isOther && !staff.some((s) => s.id === sel) && (
            <option value={sel}>
              {(sel === defaultPractitionerId && defaultName) || "No longer in this list"}
            </option>
          )}
          <option value={OTHER_OPERATOR}>Other (type a name)</option>
        </select>
      </label>
      {isOther && (
        <label className="flex flex-col gap-1">
          <span className={LABEL_CLS}>Operator name</span>
          <input
            type="text"
            name="operator_name"
            defaultValue={defaultName}
            placeholder="Name of the operator"
            className={INPUT_CLS}
          />
        </label>
      )}
    </>
  );
}

function ManufacturerPicker({ defaultValue }: { defaultValue?: string }) {
  const known = (MANUFACTURER_OPTIONS as readonly string[]).includes(
    (defaultValue ?? "").trim(),
  );
  const [sel, setSel] = useState(
    defaultValue && known
      ? defaultValue.trim()
      : defaultValue && defaultValue.trim()
        ? OTHER_MANUFACTURER
        : "",
  );
  const [custom, setCustom] = useState(
    defaultValue && !known ? defaultValue : "",
  );
  const isOther = sel === OTHER_MANUFACTURER;
  const resolved = isOther ? custom.trim() : sel;
  return (
    <>
      <label className="flex flex-col gap-1">
        <span className={LABEL_CLS}>Manufacturer (optional)</span>
        <select
          value={sel}
          onChange={(e) => setSel(e.target.value)}
          className={INPUT_CLS}
        >
          <option value="">Select...</option>
          {MANUFACTURER_OPTIONS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
          <option value={OTHER_MANUFACTURER}>Other (type a name)</option>
        </select>
      </label>
      {isOther && (
        <label className="flex flex-col gap-1">
          <span className={LABEL_CLS}>Manufacturer name</span>
          <input
            type="text"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder="e.g. a manufacturer not in the list"
            className={INPUT_CLS}
          />
        </label>
      )}
      <input type="hidden" name="manufacturer_name" value={resolved} />
    </>
  );
}

function ExposedPersonPicker({
  clients,
  staff,
  defaults,
}: {
  clients: ClientContactOption[];
  staff: OperatorOption[];
  defaults?: { full_name: string; phone: string; address: string };
}) {
  const [kind, setKind] = useState<"client" | "staff" | "other">("other");
  const nameRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);

  function fill(name: string, phone: string, address: string) {
    if (nameRef.current) nameRef.current.value = name;
    if (phoneRef.current) phoneRef.current.value = phone;
    if (addressRef.current) addressRef.current.value = address;
  }

  return (
    <>
      <div className="flex flex-col gap-1 sm:col-span-2">
        <span className={LABEL_CLS}>Exposed person</span>
        <div className="flex flex-wrap gap-2">
          {(["client", "staff", "other"] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              onClick={() => setKind(k)}
              className={kind === k ? PILL_ON : PILL_OFF}
            >
              {k === "client" ? "Client" : k === "staff" ? "Staff / myself" : "Other"}
            </button>
          ))}
        </div>
      </div>

      {kind === "client" && (
        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className={LABEL_CLS}>Select client (same studio)</span>
          <select
            className={INPUT_CLS}
            defaultValue=""
            onChange={(e) => {
              const c = clients.find((x) => x.id === e.target.value);
              if (c) fill(c.name, c.phone, c.address);
            }}
          >
            <option value="" disabled>
              Choose a client…
            </option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {kind === "staff" && (
        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className={LABEL_CLS}>Select staff / myself (same studio)</span>
          <select
            className={INPUT_CLS}
            defaultValue=""
            onChange={(e) => {
              const s = staff.find((x) => x.id === e.target.value);
              if (s) fill(s.name, "", "");
            }}
          >
            <option value="" disabled>
              Choose a person…
            </option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="flex flex-col gap-1">
        <span className={LABEL_CLS}>Exposed person&apos;s full name</span>
        <input
          ref={nameRef}
          type="text"
          name="exposed_person_full_name"
          required
          defaultValue={defaults?.full_name ?? ""}
          className={INPUT_CLS}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className={LABEL_CLS}>Phone (optional)</span>
        <input
          ref={phoneRef}
          type="text"
          name="exposed_person_phone"
          defaultValue={defaults?.phone ?? ""}
          className={INPUT_CLS}
        />
      </label>
      <label className="flex flex-col gap-1 sm:col-span-2">
        <span className={LABEL_CLS}>Address (optional)</span>
        <input
          ref={addressRef}
          type="text"
          name="exposed_person_address"
          defaultValue={defaults?.address ?? ""}
          className={INPUT_CLS}
        />
      </label>
    </>
  );
}

export type SterileCopyLast = {
  date_purchased: string;
  item_description: string;
  manufacturer_name: string;
  amount_purchased: string;
  expiry_date: string | null;
  notes: string | null;
  probe_key: string | null;
};

export function AddSterileItemForm({
  action,
  lastRecord,
}: {
  action: Action;
  lastRecord?: SterileCopyLast | null;
}) {
  const [prefill, setPrefill] = useState<SterileCopyLast | null>(null);
  const [copyKey, setCopyKey] = useState(0);
  const clear = () => {
    setPrefill(null);
    setCopyKey((k) => k + 1);
  };
  return (
    <AddRecordForm
      action={action}
      submitLabel="Add sterile item record"
      backHref="/records?section=sterile"
      onAfterSuccess={clear}
    >
      {lastRecord && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <button
            type="button"
            onClick={() => {
              setPrefill({ ...lastRecord });
              setCopyKey((k) => k + 1);
            }}
            className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:border-neutral-900 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:border-neutral-100 dark:hover:bg-neutral-900"
          >
            Copy last entry
          </button>
          <span className="text-xs text-fg-muted">
            Enter the new lot number from the packaging. The discard date starts blank.
          </span>
        </div>
      )}
      <Fragment key={copyKey}>
        <RecordFields title="Purchase details">
          <Field
            label="Date purchased"
            name="date_purchased"
            type="date"
            required
            defaultValue={prefill?.date_purchased?.slice(0, 10)}
          />
          <Field
            label="Item description"
            name="item_description"
            required
            placeholder="e.g. Ballet F3 stainless probes"
            defaultValue={prefill?.item_description}
          />
          <ProbeClassificationField defaultValue={prefill?.probe_key} />
          <ManufacturerPicker defaultValue={prefill?.manufacturer_name} />
        </RecordFields>
        <RecordFields title="Lot and stock">
          <Field
            label="Amount purchased"
            name="amount_purchased"
            placeholder="e.g. 50"
            defaultValue={prefill?.amount_purchased}
          />
          <Field label="Lot #" name="lot_number" placeholder="e.g. 460941" />
          <Field
            label="Expiry date"
            name="expiry_date"
            type="date"
            defaultValue={prefill?.expiry_date?.slice(0, 10)}
          />
          <Field
            label="Date discarded"
            name="date_discarded"
            type="date"
            hint="Leave blank unless this stock has been thrown away. Setting it removes the item from current inventory; its history is kept."
          />
          <NotesField defaultValue={prefill?.notes ?? undefined} />
        </RecordFields>
      </Fragment>
    </AddRecordForm>
  );
}

export function AddDisinfectantForm({
  action,
  staff,
  currentPractitionerId,
  openBatches = [],
  openBatchesUnavailable = false,
}: {
  action: Action;
  staff: OperatorOption[];
  currentPractitionerId: string;
  openBatches?: ReadonlyArray<OpenDisinfectantBatch>;
  openBatchesUnavailable?: boolean;
}) {
  const [line, setLine] = useState({ disinfectant_name: "", concentration: "", date_prepared: "" });
  const earlier = earlierOpenBatches(openBatches, line);
  const offers = earlier.slice(0, DISCARD_PREVIOUS_LIMIT);
  const unlisted = earlier.length - offers.length;
  return (
    <AddRecordForm
      action={action}
      submitLabel="Add disinfectant record"
      backHref="/records?section=disinfectants"
      onAfterSuccess={() => setLine({ disinfectant_name: "", concentration: "", date_prepared: "" })}
    >
      <RecordFields
        title="Batch preparation"
        onChange={(e) => {
          const t = e.target as HTMLInputElement;
          if (t.name === "disinfectant_name" || t.name === "concentration" || t.name === "date_prepared") {
            setLine((prev) => ({ ...prev, [t.name]: t.value }));
          }
        }}
      >
        <Field label="Date prepared" name="date_prepared" type="date" required />
        <Field
          label="Disinfectant name"
          name="disinfectant_name"
          required
          placeholder="e.g. CaviCide"
        />
        <Field label="Concentration" name="concentration" placeholder="e.g. ready to use / 1:10" />
        <OperatorPicker staff={staff} currentPractitionerId={currentPractitionerId} />
      </RecordFields>
      <RecordFields title="Replacement and disposal">
        <Field label="Discard / replace by" name="discard_due_date" type="date" />
        <Field label="Actual date discarded" name="date_discarded" type="date" />
        {offers.length > 0 && (
          <div data-testid="discard-previous-offer" className="flex flex-col gap-2 rounded-md border border-neutral-200 px-3 py-3 sm:col-span-2 dark:border-neutral-800">
            <p className={LABEL_CLS}>Earlier batch still in use</p>
            {offers.map((b) => (
              <label key={b.id} className="flex min-h-11 items-start gap-3 text-sm">
                <input type="checkbox" name="discard_previous_id" value={b.id} className="mt-0.5 h-5 w-5 shrink-0" />
                <span>
                  Mark the batch prepared {b.date_prepared.slice(0, 10)} as discarded
                  {b.reference && <span className="block text-xs font-medium text-neutral-700 dark:text-neutral-300">{b.reference}</span>}
                  <span className="block text-xs text-neutral-500">
                    It is recorded as discarded on this batch&apos;s date prepared, under your name. Its history is kept.
                  </span>
                </span>
              </label>
            ))}
            {unlisted > 0 && (
              <p className="text-xs text-neutral-500">
                {unlisted} older open {unlisted === 1 ? "batch is" : "batches are"} not listed here. Mark {unlisted === 1 ? "it" : "them"} discarded from the logbook.
              </p>
            )}
          </div>
        )}
        {openBatchesUnavailable && (
          <p role="status" className="text-sm text-neutral-600 sm:col-span-2 dark:text-neutral-400">
            Could not check for earlier open batches just now. You can still save this batch, then mark an earlier one discarded from the logbook.
          </p>
        )}
        <NotesField />
      </RecordFields>
    </AddRecordForm>
  );
}

export function AddExposureIncidentForm({
  action,
  clients,
  staff,
}: {
  action: Action;
  clients: ClientContactOption[];
  staff: OperatorOption[];
}) {
  return (
    <AddRecordForm action={action} submitLabel="Add exposure incident" backHref="/records?section=incidents">
      <RecordFields title="Incident date and exposed person">
        <Field label="Incident date" name="incident_date" type="date" required />
        <ExposedPersonPicker clients={clients} staff={staff} />
      </RecordFields>
      <RecordFields title="Incident details">
        <Field label="Staff involved" name="staff_involved_name" />
        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className={LABEL_CLS}>How the exposure occurred</span>
          <textarea name="exposure_details" rows={3} className={INPUT_CLS} />
        </label>
        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className={LABEL_CLS}>Action taken</span>
          <textarea name="action_taken" rows={3} className={INPUT_CLS} />
        </label>
        <NotesField />
      </RecordFields>
    </AddRecordForm>
  );
}

export function AftercareExplainedToggle({
  sessionId,
  explainedAt,
  action,
}: {
  sessionId: string;
  explainedAt: string | null;
  action: Action;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const explained = !!explainedAt;
  const isNewView = useChartingView() === "new";
  return (
    <span data-aftercare-toggle="" className="inline-flex flex-col items-start gap-1">
    <button
      type="button"
      disabled={pending}
      aria-pressed={explained}
      onClick={() => {
        const fd = new FormData();
        fd.set("session_id", sessionId);
        fd.set("explained", explained ? "false" : "true");
        const marking = !explained;
        setMessage(null);
        startTransition(async () => {
          try {
            const result = await action(fd);
            if (!result.ok) {
              setMessage({ kind: "error", text: "Could not update this aftercare mark. Reload the page to see its current state, then try again." });
              return;
            }
            setMessage({ kind: "ok", text: marking ? "Marked: procedure risks explained and aftercare information provided." : "Mark removed. This procedure no longer shows risks explained and aftercare provided." });
          } catch {
            setMessage({ kind: "error", text: "Could not update this aftercare mark. Check your connection, reload the page to see its current state, then try again." });
            return;
          }
          router.refresh();
        });
      }}
      className={
        explained
          ? "rounded-md border border-green-300 bg-green-50 px-3 py-2 text-xs font-medium text-green-900 hover:bg-green-100 disabled:opacity-50 dark:border-green-800 dark:bg-green-950/30 dark:text-green-200"
          : "rounded-md border border-neutral-300 px-3 py-2 text-xs text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-900"
      }
    >
      {isNewView
        ? "I explained the procedure risks and provided aftercare information."
        : explained
        ? "✓ Risks explained and aftercare provided"
        : "Mark: procedure risks explained and aftercare information provided"}
    </button>
    <span role={message?.kind === "error" ? "alert" : "status"} className="text-xs text-neutral-600 empty:hidden dark:text-neutral-400">{message?.text ?? ""}</span>
    </span>
  );
}

export function PurchaseEditDetails({
  summary,
  children,
}: {
  summary: React.ReactNode;
  children: React.ReactNode;
}) {
  const mountedByClient = useMountedByClient();
  const [showForm, setShowForm] = useState(!mountedByClient);
  const reveal = showForm ? undefined : () => setShowForm(true);

  return (
    <details onClick={reveal} onToggle={reveal}>
      {summary}
      {showForm && children}
    </details>
  );
}

type SterileItemRecord = {
  id: string;
  date_purchased: string;
  item_description: string;
  manufacturer_name: string;
  amount_purchased: string;
  lot_number: string;
  expiry_date: string | null;
  notes: string | null;
  probe_key: string | null;
  date_discarded: string | null;
};

export function EditSterileItemForm({
  record,
  action,
}: {
  record: SterileItemRecord;
  action: Action;
}) {
  return (
    <AddRecordForm action={action} submitLabel="Save changes">
      <input type="hidden" name="record_id" value={record.id} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label="Date purchased"
          name="date_purchased"
          type="date"
          required
          defaultValue={record.date_purchased?.slice(0, 10)}
        />
        <Field
          label="Item description"
          name="item_description"
          required
          defaultValue={record.item_description}
        />
        <ProbeClassificationField defaultValue={record.probe_key} />
        <ManufacturerPicker defaultValue={record.manufacturer_name} />
        <Field
          label="Amount purchased"
          name="amount_purchased"
          defaultValue={record.amount_purchased}
        />
        <Field label="Lot #" name="lot_number" defaultValue={record.lot_number} />
        <Field
          label="Expiry date"
          name="expiry_date"
          type="date"
          defaultValue={record.expiry_date?.slice(0, 10)}
        />
        <Field
          label="Date discarded"
          name="date_discarded"
          type="date"
          defaultValue={record.date_discarded?.slice(0, 10)}
          hint="Set this when the stock has been thrown away: it stops expiry reminders and removes the item from lot suggestions. The record, its lot traceability and any treatment that used it are all kept. Clear the date to undo."
        />
        <NotesField defaultValue={record.notes ?? ""} />
      </div>
    </AddRecordForm>
  );
}

type DisinfectantRecord = {
  id: string;
  date_prepared: string;
  disinfectant_name: string;
  concentration: string;
  discard_due_date: string | null;
  date_discarded: string | null;
  operator_practitioner_id: string | null;
  operator_name: string;
  notes: string | null;
};

export function EditDisinfectantForm({
  record,
  action,
  staff,
  currentPractitionerId,
}: {
  record: DisinfectantRecord;
  action: Action;
  staff: OperatorOption[];
  currentPractitionerId: string;
}) {
  return (
    <AddRecordForm action={action} submitLabel="Save changes">
      <input type="hidden" name="record_id" value={record.id} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label="Date prepared"
          name="date_prepared"
          type="date"
          required
          defaultValue={record.date_prepared?.slice(0, 10)}
        />
        <Field
          label="Disinfectant name"
          name="disinfectant_name"
          required
          defaultValue={record.disinfectant_name}
        />
        <Field
          label="Concentration"
          name="concentration"
          defaultValue={record.concentration}
        />
        <Field
          label="Discard / replace by"
          name="discard_due_date"
          type="date"
          defaultValue={record.discard_due_date?.slice(0, 10)}
        />
        <Field
          label="Actual date discarded"
          name="date_discarded"
          type="date"
          defaultValue={record.date_discarded?.slice(0, 10)}
        />
        <OperatorPicker
          staff={staff}
          currentPractitionerId={currentPractitionerId}
          defaultPractitionerId={record.operator_practitioner_id}
          defaultName={record.operator_name}
        />
        <NotesField defaultValue={record.notes ?? ""} />
      </div>
    </AddRecordForm>
  );
}

type ExposureIncidentRecord = {
  id: string;
  incident_date: string;
  exposed_person_full_name: string;
  exposed_person_address: string;
  exposed_person_phone: string;
  exposure_details: string;
  action_taken: string;
  staff_involved_name: string;
  notes: string | null;
};

export function EditExposureIncidentForm({
  record,
  action,
  clients,
  staff,
}: {
  record: ExposureIncidentRecord;
  action: Action;
  clients: ClientContactOption[];
  staff: OperatorOption[];
}) {
  return (
    <AddRecordForm action={action} submitLabel="Save changes">
      <input type="hidden" name="record_id" value={record.id} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label="Incident date"
          name="incident_date"
          type="date"
          required
          defaultValue={record.incident_date?.slice(0, 10)}
        />
        <ExposedPersonPicker
          clients={clients}
          staff={staff}
          defaults={{
            full_name: record.exposed_person_full_name,
            phone: record.exposed_person_phone,
            address: record.exposed_person_address,
          }}
        />
        <Field
          label="Staff involved"
          name="staff_involved_name"
          defaultValue={record.staff_involved_name}
        />
        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className={LABEL_CLS}>How the exposure occurred</span>
          <textarea
            name="exposure_details"
            rows={3}
            defaultValue={record.exposure_details}
            className={INPUT_CLS}
          />
        </label>
        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className={LABEL_CLS}>Action taken</span>
          <textarea
            name="action_taken"
            rows={3}
            defaultValue={record.action_taken}
            className={INPUT_CLS}
          />
        </label>
        <NotesField defaultValue={record.notes ?? ""} />
      </div>
    </AddRecordForm>
  );
}
