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
                <CheckCircle2 className="h-4 w-4 text-green-500 mx-auto" />
            ) : (
                <XCircle className="h-4 w-4 text-gray-300 dark:text-gray-600 mx-auto" />
            )}
        </td>
    );
}

export function PermissionsView() {
    return (
        <div className="space-y-6">
            {/* Organization Permissions */}
            <div className="bg-dashboard-surface dark:bg-gray-900 rounded-2xl shadow-[0_1px_3px_rgba(14,17,23,0.04),0_4px_16px_rgba(14,17,23,0.03)] overflow-hidden">
                <div className="px-5 py-4 border-b border-dashboard-border-light dark:border-gray-800">
                    <h3 className="text-[13px] font-semibold text-dashboard-text-primary dark:text-gray-100">
                        Organization Permissions
                    </h3>
                    <p className="text-[11px] text-dashboard-text-muted dark:text-gray-400 mt-0.5">
                        What each organization role can do
                    </p>
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full text-[11px]">
                        <thead>
                            <tr className="border-b border-dashboard-border-light dark:border-gray-800">
                                <th className="px-5 py-3 text-left font-medium text-dashboard-text-muted dark:text-gray-400">
                                    Permission
                                </th>
                                {['ADMIN', 'MEMBER', 'GUEST'].map((role) => (
                                    <th
                                        key={role}
                                        className="px-3 py-3 text-center font-semibold text-dashboard-text-primary dark:text-gray-100"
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
                                    className="border-b border-dashboard-border-light/50 dark:border-gray-800/50 last:border-0"
                                >
                                    <td className="px-5 py-2.5 text-dashboard-text-primary dark:text-gray-200">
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
            <div className="bg-dashboard-surface dark:bg-gray-900 rounded-2xl shadow-[0_1px_3px_rgba(14,17,23,0.04),0_4px_16px_rgba(14,17,23,0.03)] overflow-hidden">
                <div className="px-5 py-4 border-b border-dashboard-border-light dark:border-gray-800">
                    <h3 className="text-[13px] font-semibold text-dashboard-text-primary dark:text-gray-100">
                        Project Permissions
                    </h3>
                    <p className="text-[11px] text-dashboard-text-muted dark:text-gray-400 mt-0.5">
                        What each project role can do
                    </p>
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full text-[11px]">
                        <thead>
                            <tr className="border-b border-dashboard-border-light dark:border-gray-800">
                                <th className="px-5 py-3 text-left font-medium text-dashboard-text-muted dark:text-gray-400">
                                    Permission
                                </th>
                                {['OWNER', 'MEMBER', 'GUEST'].map((role) => (
                                    <th
                                        key={role}
                                        className="px-3 py-3 text-center font-semibold text-dashboard-text-primary dark:text-gray-100"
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
                                    className="border-b border-dashboard-border-light/50 dark:border-gray-800/50 last:border-0"
                                >
                                    <td className="px-5 py-2.5 text-dashboard-text-primary dark:text-gray-200">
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
