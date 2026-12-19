import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function LoginPage() {
  if (await getSessionUser()) redirect("/");
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="hidden flex-col justify-between bg-ink p-12 text-paper lg:flex">
        <div className="text-[13px] font-semibold tracking-[0.32em]">JAN MAYEN</div>
        <div>
          <p className="max-w-sm text-[28px] font-light leading-snug tracking-tight">One place to run, measure and grow the business.</p>
          <p className="mt-4 text-[12px] tracking-wide text-paper/50">JAN MAYEN WORKS PLT · Integrated ERP & Business Intelligence</p>
        </div>
      </div>
      <div className="flex items-center justify-center p-6">
        <div className="w-full max-w-[360px]">
          <div className="mb-10 text-[13px] font-semibold tracking-[0.32em] lg:hidden">JAN MAYEN</div>
          <h1 className="text-[24px] font-light tracking-tight">Sign in</h1>
          <p className="mt-1 text-[13px] text-mist">Use the account your administrator created for you.</p>
          <LoginForm />
        </div>
      </div>
    </div>
  );
}
