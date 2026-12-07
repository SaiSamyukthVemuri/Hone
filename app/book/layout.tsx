import { SafeAnalytics } from "@/app/_components/SafeAnalytics";

export default function BookLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      {children}
      <SafeAnalytics />
    </>
  );
}
