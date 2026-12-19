import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function LoginPage() {
  if (await getSessionUser()) redirect("/");
  return (
    <div className="grid min-h-screen gap-4 p-3 sm:p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="jm-gradient relative hidden flex-col justify-between overflow-hidden rounded-[32px] p-12 text-white lg:flex">
        <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full bg-white/[0.08]" />
        <div aria-hidden className="pointer-events-none absolute -bottom-32 -left-16 h-96 w-96 rounded-full bg-black/[0.08]" />
        <div className="relative flex items-center gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-[14px] bg-white text-[13px] font-extrabold tracking-wider text-accent">JM</span>
          <span className="text-[13px] font-bold tracking-[0.28em]">JAN MAYEN</span>
        </div>
        <div className="relative">
          <p className="max-w-md text-[40px] font-bold leading-[1.1] tracking-[-0.025em]">One place to run, measure and grow the business.</p>
          <p className="mt-5 text-[13px] font-medium">JAN MAYEN WORKS PLT · Integrated ERP &amp; Business Intelligence</p>
        </div>
      </div>
      <div className="flex items-center justify-center rounded-[32px] bg-paper p-6 sm:p-10">
        <div className="w-full max-w-[380px]">
          <div className="mb-10 flex items-center gap-3 lg:hidden">
            <span className="jm-gradient grid h-10 w-10 place-items-center rounded-[14px] text-[12px] font-extrabold tracking-wider text-white">JM</span>
            <span className="text-[13px] font-bold tracking-[0.28em]">JAN MAYEN</span>
          </div>
          <h1 className="text-[34px] font-bold tracking-[-0.025em]">Sign in</h1>
          <p className="mt-1.5 text-[13px] text-mist">Use the account your administrator created for you.</p>
          <LoginForm />
        </div>
      </div>
    </div>
  );
}
