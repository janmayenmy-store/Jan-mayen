import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { PasswordForm } from "./password-form";

export const metadata = { title: "Change password" };
export const dynamic = "force-dynamic";

export default async function PasswordPage({ searchParams }: { searchParams: Promise<{ required?: string }> }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const { required } = await searchParams;
  return (
    <div className="flex min-h-screen items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-[440px] rounded-[32px] bg-paper p-8 sm:p-10">
        <Link href="/" className="mb-8 flex items-center gap-3">
          <span className="jm-gradient grid h-10 w-10 place-items-center rounded-[14px] text-[12px] font-extrabold tracking-wider text-white">JM</span>
          <span className="text-[13px] font-bold tracking-[0.28em]">JAN MAYEN</span>
        </Link>
        <h1 className="text-[28px] font-bold tracking-[-0.02em]">Change password</h1>
        <p className="mt-1 text-[13px] text-mist">
          {required || user.mustChangePassword ? "Please set your own password before continuing." : `Signed in as ${user.email}.`} Use at least 12 characters with letters and a number or symbol.
        </p>
        <PasswordForm />
        {!user.mustChangePassword && (
          <div className="mt-8 flex justify-between text-[12.5px] font-semibold">
            <Link href="/account/two-factor" className="text-mist hover:text-ink">
              Two-factor sign-in {user.twoFactorEnabled ? "(on)" : "(off)"}
            </Link>
            <Link href="/" className="text-mist hover:text-ink">
              Back to the ERP →
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
