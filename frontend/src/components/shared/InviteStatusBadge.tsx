import { CheckCircle2, Clock, XCircle } from 'lucide-react';

export function InviteStatusBadge({ status }: { status: string }) {
    switch (status) {
        case 'pending':
            return (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-medium bg-amber-50 text-amber-600">
                    <Clock className="h-2.5 w-2.5" />
                    Pending
                </span>
            );
        case 'accepted':
            return (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-medium bg-green-50 text-green-600">
                    <CheckCircle2 className="h-2.5 w-2.5" />
                    Accepted
                </span>
            );
        case 'expired':
            return (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-medium bg-red-50 text-red-600">
                    <XCircle className="h-2.5 w-2.5" />
                    Expired
                </span>
            );
        case 'archived':
            return (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-medium bg-gray-50 text-gray-500">
                    Revoked
                </span>
            );
        default:
            return null;
    }
}
