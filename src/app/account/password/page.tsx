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
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-[380px]">
        <div className="mb-8 text-[13px] font-semibold tracking-[0.32em]">JAN MAYEN</div>
        <h1 className="text-[22px] font-light">Change password</h1>
        <p className="mt-1 text-[13px] text-mist">
          {required || user.mustChangePassword ? "Please set your own password before continuing." : `Signed in as ${user.email}.`} Use at least 12 characters with letters and a number or symbol.
        </p>
        <PasswordForm />
      </div>
    </div>
  );
}
