from __future__ import annotations

from shared.constants import ToolName
from shared.types import OrgPermissions


class RBACError(PermissionError):
    """Raised when RBAC check fails."""


# Stub permission store (replace with DB / external service)
_ORG_PERMISSIONS: dict[str, OrgPermissions] = {
    'org_demo': OrgPermissions(
        org_id='org_demo',
        allowed_tools=[
            ToolName.FILE_EXCEL,
            ToolName.FILE_WORD,
            ToolName.FILE_PDF,
            ToolName.BASH,
            ToolName.MCP_CLIENT,
        ],
    ),
}


def get_org_permissions(org_id: str) -> OrgPermissions:
    """Return permissions for *org_id* or raise RBACError if unknown."""
    perms = _ORG_PERMISSIONS.get(org_id)
    if perms is None:
        msg = f'Unknown org: {org_id!r}'
        raise RBACError(msg)
    return perms


def validate_task(org_id: str, requested_tools: list[str]) -> None:
    """
    Raise RBACError if the org is not permitted to use any of the
    *requested_tools*.
    """
    perms = get_org_permissions(org_id)

    disallowed = [t for t in requested_tools if t not in perms.allowed_tools]
    if disallowed:
        msg = f'Org {org_id!r} is not permitted to use tools: {disallowed}'
        raise RBACError(msg)
