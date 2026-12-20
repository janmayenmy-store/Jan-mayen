import { asc } from "drizzle-orm";
import { Card, CardBody, CardHeader, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { PERMISSIONS, permissionsFor, ROLES } from "@/lib/auth/rbac";
import { db, schema } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import { UsersAdmin } from "./users-admin";

export const metadata = { title: "Users & roles" };


export default async function UsersPage() {
  const me = await requireUser("users.manage");
  const users = await db()
    .select({ id: schema.users.id, email: schema.users.email, name: schema.users.name, role: schema.users.role, isActive: schema.users.isActive, lastLoginAt: schema.users.lastLoginAt, totpEnabledAt: schema.users.totpEnabledAt })
    .from(schema.users)
    .orderBy(asc(schema.users.name));
  const security = await getSettings("security");
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          title="Users"
          description="New users get a one-time temporary password and must change it at first sign-in. Changing a role signs the user out everywhere. Roles listed under Business rules → Sign-in security must set up two-factor sign-in before they can use the ERP."
        />
        <CardBody>
          <UsersAdmin
            users={users.map(({ totpEnabledAt, ...u }) => ({ ...u, lastLoginAt: u.lastLoginAt?.toISOString() ?? null, twoFactor: !!totpEnabledAt }))}
            roles={ROLES}
            currentUserId={me.id}
            requiredRoles={security.twoFactorRequiredRoles}
          />
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Roles" description="What each role can do. Permissions are enforced on the server for every page and API." />
        <CardBody className="p-0">
          <Table>
            <thead>
              <tr>
                <th>Role</th>
                <th>Purpose</th>
                <th>Permissions</th>
              </tr>
            </thead>
            <tbody>
              {ROLES.map((r) => {
                const perms = [...permissionsFor(r.id)];
                return (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap font-medium">{r.label}</td>
                    <td className="max-w-xs text-graphite">{r.description}</td>
                    <td className="text-[11.5px] text-graphite">{perms.length === PERMISSIONS.length ? "All permissions" : perms.join(", ")}</td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </CardBody>
      </Card>
    </div>
  );
}
