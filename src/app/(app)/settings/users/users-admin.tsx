"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, Field, Input, Select, Table } from "@/components/ui";
import { api } from "@/lib/client-api";

type U = { id: string; email: string; name: string; role: string; isActive: boolean; lastLoginAt: string | null; twoFactor: boolean };

export function UsersAdmin({
  users,
  roles,
  currentUserId,
  requiredRoles,
}: {
  users: U[];
  roles: { id: string; label: string; description: string }[];
  currentUserId: string;
  requiredRoles: string[];
}) {
  const router = useRouter();
  const [form, setForm] = useState({ email: "", name: "", role: roles.find((r) => r.id === "operations")?.id ?? roles[0].id });
  const [message, setMessage] = useState<{ ok: boolean; text: string; secret?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function call(url: string, method: "POST" | "PATCH", body: Record<string, unknown>) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api<{ message: string; temporaryPassword?: string }>(url, { method, body });
      setMessage({ ok: true, text: res.message, secret: res.temporaryPassword });
      router.refresh();
      return true;
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      {message && (
        <div role="status" className={`rounded-[18px] px-4 py-2.5 text-[12.5px] ${message.ok ? "bg-positive-bg text-positive" : "bg-negative-bg text-negative"}`}>
          {message.text}
          {message.secret && (
            <div className="mt-1 text-ink">
              Temporary password: <span className="select-all font-mono">{message.secret}</span> <span className="text-mist">(shown once)</span>
            </div>
          )}
        </div>
      )}
      <form
        className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_200px_auto]"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await call("/api/users", "POST", form)) setForm((f) => ({ ...f, email: "", name: "" }));
        }}
      >
        <Field label="Name">
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
        </Field>
        <Field label="Email">
          <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required autoComplete="off" />
        </Field>
        <Field label="Role">
          <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </Select>
        </Field>
        <Button type="submit" variant="primary" disabled={busy}>
          Add user
        </Button>
      </form>

      <div className="overflow-x-auto rounded-[var(--radius-xl)] bg-paper py-2">
        <Table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Status</th>
              <th>Two-factor</th>
              <th>Last sign-in</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.name}</td>
                <td>{u.email}</td>
                <td>
                  <Select aria-label={`Role for ${u.name}`} value={u.role} disabled={busy || u.id === currentUserId} onChange={(e) => call(`/api/users/${u.id}`, "PATCH", { role: e.target.value })} className="h-8 min-w-[190px] py-0">
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label}
                      </option>
                    ))}
                  </Select>
                </td>
                <td>{u.isActive ? <Badge tone="positive">Active</Badge> : <Badge>Deactivated</Badge>}</td>
                <td>
                  {u.twoFactor ? (
                    <Badge tone="positive">On</Badge>
                  ) : requiredRoles.includes(u.role) ? (
                    <Badge tone="caution">Set up at next sign-in</Badge>
                  ) : (
                    <Badge>Off</Badge>
                  )}
                </td>
                <td className="whitespace-nowrap">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString("en-MY") : "Never"}</td>
                <td className="whitespace-nowrap">
                  {u.id !== currentUserId && (
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => confirm(`Reset the password for ${u.name}? They will be signed out.`) && call(`/api/users/${u.id}`, "PATCH", { resetPassword: true })}>
                        Reset password
                      </Button>
                      {u.twoFactor && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() =>
                            confirm(`Reset two-factor sign-in for ${u.name}? Only do this after checking who is asking, for example in person or by a call to a number you already know. They will be signed out and set it up again.`) &&
                            call(`/api/users/${u.id}`, "PATCH", { resetTwoFactor: true })
                          }
                        >
                          Reset two-factor
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => call(`/api/users/${u.id}`, "PATCH", { isActive: !u.isActive })}>
                        {u.isActive ? "Deactivate" : "Reactivate"}
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </div>
  );
}
