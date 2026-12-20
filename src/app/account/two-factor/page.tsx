import Link from "next/link";
import { redirect } from "next/navigation";
import { Notice } from "@/components/ui";
import { getSessionUser } from "@/lib/auth/session";
import { formatDate } from "@/lib/dates";
import { twoFactorStatus } from "@/lib/services/two-factor";
import { TwoFactorSetup } from "./two-factor-setup";

export const metadata = { title: "Two-factor sign-in" };
export const dynamic = "force-dynamic";

export default async function TwoFactorPage({ searchParams }: { searchParams: Promise<{ required?: string; recovery?: string }> }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.mustChangePassword) redirect("/account/password?required=1");
  const { required, recovery } = await searchParams;
  const status = await twoFactorStatus(user.id);
  const left = recovery !== undefined ? Number(recovery) : null;
  return (
    <div className="flex min-h-screen items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-[520px] rounded-[32px] bg-paper p-8 sm:p-10">
        <Link href="/" className="mb-8 flex items-center gap-3">
          <span className="jm-gradient grid h-10 w-10 place-items-center rounded-[14px] text-[12px] font-extrabold tracking-wider text-white">JM</span>
          <span className="text-[13px] font-bold tracking-[0.28em]">JAN MAYEN</span>
        </Link>
        <h1 className="text-[28px] font-bold tracking-[-0.02em]">Two-factor sign-in</h1>
        <p className="mt-1 text-[13px] text-mist">
          After your password, the ERP asks for a 6-digit code from an authenticator app on your phone, so a stolen password alone cannot open your account.
        </p>
        <div className="mt-5 space-y-3">
          {(required || user.mustEnrolTwoFactor) && !status.enabled && (
            <Notice tone="caution" title="Required for your role">
              Set up two-factor sign-in to continue using the ERP.
            </Notice>
          )}
          {left !== null && Number.isFinite(left) && status.enabled && (
            <Notice tone={left <= 3 ? "caution" : "info"} title="You signed in with a recovery code">
              That code no longer works. You have {left} recovery {left === 1 ? "code" : "codes"} left.
              {left <= 3 ? " Create new codes below while you still have your authenticator app or a code to hand." : ""}
            </Notice>
          )}
          {status.enabled && (
            <Notice tone="positive" title="Two-factor sign-in is on">
              Since {formatDate(status.enabledAt!.toISOString().slice(0, 10))}. {status.recoveryCodesLeft} unused recovery {status.recoveryCodesLeft === 1 ? "code" : "codes"}.
            </Notice>
          )}
        </div>
        <TwoFactorSetup enabled={status.enabled} required={status.required} />
        <div className="mt-8 flex justify-between text-[12.5px] font-semibold">
          <Link href="/account/password" className="text-mist hover:text-ink">
            Change password
          </Link>
          {status.enabled || !status.required ? (
            <Link href="/" className="text-mist hover:text-ink">
              Back to the ERP →
            </Link>
          ) : null}
        </div>
      </div>
    </div>
  );
}
