export function ReadingName({ short, children }: { short: boolean; children: string }) {
  if (!short) return children;
  const [mode, ...rest] = children.split(" ");
  return (
    <>
      <span className="sr-only">{mode} </span>
      <span className="inline-block first-letter:uppercase">{rest.join(" ")}</span>
    </>
  );
}
