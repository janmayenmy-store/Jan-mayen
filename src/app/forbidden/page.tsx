import Link from "next/link";
import { buttonClass } from "@/components/ui";

export const metadata = { title: "No access" };

export default async function Forbidden({ searchParams }: { searchParams: Promise<{ need?: string }> }) {
  const { need } = await searchParams;
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="max-w-md text-center">
        <div className="mx-auto mb-4 h-px w-10 bg-ink" />
        <h1 className="text-[22px] font-light">You don&apos;t have access to this page</h1>
        <p className="mt-2 text-[13px] text-graphite">
          Your role does not include {need ? <code className="rounded bg-fog px-1">{need}</code> : "this permission"}. Ask a Super Administrator if you need it.
        </p>
        <Link href="/" className={buttonClass("secondary", "md", "mt-6")}>
          Back to overview
        </Link>
      </div>
    </div>
  );
}
