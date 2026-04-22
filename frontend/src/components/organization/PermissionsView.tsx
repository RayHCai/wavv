'use client';

import { CheckCircle2, XCircle } from 'lucide-react';

// Permission definitions matching the backend registry
const ORG_PERMISSIONS = [
    { key: 'org:manage_members', label: 'Manage Members' },
    { key: 'org:manage_settings', label: 'Manage Settings' },
    { key: 'org:manage_billing', label: 'Manage Billing' },
    { key: 'org:view_analytics', label: 'View Analytics' },
    { key: 'org:manage_integrations', label: 'Manage Integrations' },
    { key: 'org:view_members', label: 'View Members' },
];

const PROJECT_PERMISSIONS = [
    { key: 'project:manage_members', label: 'Manage Members' },
    { key: 'project:manage_settings', label: 'Manage Settings' },
    { key: 'project:manage_tasks', label: 'Manage Tasks' },
    { key: 'project:view_tasks', label: 'View Tasks' },
    { key: 'project:manage_documents', label: 'Manage Documents' },
    { key: 'project:view_documents', label: 'View Documents' },
    { key: 'project:manage_approvals', label: 'Manage Approvals' },
    { key: 'project:manage_custom_fields', label: 'Manage Custom Fields' },
];

// Role-to-permission mappings
const ORG_ROLE_MAP: Record<string, string[]> = {
    ADMIN: ORG_PERMISSIONS.map((p) => p.key),
    MEMBER: ['org:view_analytics', 'org:view_members'],
    GUEST: ['org:view_members'],
};

const PROJECT_ROLE_MAP: Record<string, string[]> = {
    OWNER: PROJECT_PERMISSIONS.map((p) => p.key),
    MEMBER: [
        'project:manage_tasks',
        'project:view_tasks',
        'project:view_documents',
        'project:manage_documents',
    ],
    GUEST: ['project:view_tasks', 'project:view_documents'],
};

function PermissionCell({ allowed }: { allowed: boolean }) {
    return (
        <td className="px-3 py-2 text-center">
            {allowed ? (
                <CheckCircle2 className="h-4 w-4 text-[color:var(--accent-teal)] mx-auto" />
            ) : (
                <XCircle className="h-4 w-4 text-[color:var(--border)] mx-auto" />
            )}
        </td>
    );
}

export function PermissionsView() {
    return (
        <div className="space-y-6">
            {/* Organization Permissions */}
            <div className="bg-[var(--surface-raised)] rounded-lg border border-[color:var(--border)] shadow-sm overflow-hidden">
                <div className="px-5 py-4 border-b border-[color:var(--border-light)]">
                    <h3 className="font-serif font-semibold tracking-[-0.02em] text-[13px] text-[color:var(--ink)]">
                        Organization Permissions
                    </h3>
                    <p className="text-[11px] text-[color:var(--ink-muted)] mt-0.5">
                        What each organization role can do
                    </p>
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full text-[11px]">
                        <thead>
                            <tr className="border-b border-[color:var(--border-light)]">
                                <th className="px-5 py-3 text-left text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                    Permission
                                </th>
                                {['ADMIN', 'MEMBER', 'GUEST'].map((role) => (
                                    <th
                                        key={role}
                                        className="px-3 py-3 text-center text-[11px] font-semibold text-[color:var(--ink)]"
                                    >
                                        {role === 'ADMIN'
                                            ? 'Admin'
                                            : role === 'MEMBER'
                                              ? 'Member'
                                              : 'Guest'}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {ORG_PERMISSIONS.map((perm) => (
                                <tr
                                    key={perm.key}
                                    className="border-b border-[color:var(--border-light)]/50 last:border-0"
                                >
                                    <td className="px-5 py-2.5 text-[color:var(--ink)]">
                                        {perm.label}
                                    </td>
                                    {['ADMIN', 'MEMBER', 'GUEST'].map(
                                        (role) => (
                                            <PermissionCell
                                                key={role}
                                                allowed={
                                                    ORG_ROLE_MAP[
                                                        role
                                                    ]?.includes(perm.key) ??
                                                    false
                                                }
                                            />
                                        ),
                                    )}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Project Permissions */}
            <div className="bg-[var(--surface-raised)] rounded-lg border border-[color:var(--border)] shadow-sm overflow-hidden">
                <div className="px-5 py-4 border-b border-[color:var(--border-light)]">
                    <h3 className="font-serif font-semibold tracking-[-0.02em] text-[13px] text-[color:var(--ink)]">
                        Project Permissions
                    </h3>
                    <p className="text-[11px] text-[color:var(--ink-muted)] mt-0.5">
                        What each project role can do
                    </p>
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full text-[11px]">
                        <thead>
                            <tr className="border-b border-[color:var(--border-light)]">
                                <th className="px-5 py-3 text-left text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                    Permission
                                </th>
                                {['OWNER', 'MEMBER', 'GUEST'].map((role) => (
                                    <th
                                        key={role}
                                        className="px-3 py-3 text-center text-[11px] font-semibold text-[color:var(--ink)]"
                                    >
                                        {role === 'OWNER'
                                            ? 'Owner'
                                            : role === 'MEMBER'
                                              ? 'Member'
                                              : 'Guest'}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {PROJECT_PERMISSIONS.map((perm) => (
                                <tr
                                    key={perm.key}
                                    className="border-b border-[color:var(--border-light)]/50 last:border-0"
                                >
                                    <td className="px-5 py-2.5 text-[color:var(--ink)]">
                                        {perm.label}
                                    </td>
                                    {['OWNER', 'MEMBER', 'GUEST'].map(
                                        (role) => (
                                            <PermissionCell
                                                key={role}
                                                allowed={
                                                    PROJECT_ROLE_MAP[
                                                        role
                                                    ]?.includes(perm.key) ??
                                                    false
                                                }
                                            />
                                        ),
                                    )}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
}
