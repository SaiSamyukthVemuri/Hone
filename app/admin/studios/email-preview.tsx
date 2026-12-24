export function EmailPreview({ title, to, email }: { title: string; to: string; email: { subject: string; html: string } }) {
  return (
    <section>
      <h3 className="text-sm font-semibold">Email preview</h3>
      <dl className="mt-2 text-sm">
        <div className="flex gap-2"><dt className="text-fg-muted">To</dt><dd className="min-w-0 break-words">{to}</dd></div>
        <div className="flex gap-2"><dt className="text-fg-muted">Subject</dt><dd>{email.subject}</dd></div>
      </dl>
      <iframe title={title} sandbox="" srcDoc={email.html} className="mt-3 h-[34rem] w-full rounded-md border border-line bg-surface" />
    </section>
  );
}
