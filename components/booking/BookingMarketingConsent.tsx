export function BookingMarketingConsent({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="text-[14px] leading-[1.5]">
      <label className="flex items-start gap-3">
        <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="mt-1 h-4 w-4 flex-none" />
        <span>Optional: help this studio measure ad performance.</span>
      </label>
      <details className="ml-7 mt-1 text-[12px] text-fg-muted">
        <summary className="cursor-pointer">What does this mean?</summary>
        <ul className="mt-1 flex list-disc flex-col gap-1 pl-4">
          <li>The studio may use privacy-safe marketing and analytics tools.</li>
          <li>Hone does not send clinical or treatment details.</li>
          <li>You can book even if you leave this unchecked.</li>
        </ul>
      </details>
    </div>
  );
}
