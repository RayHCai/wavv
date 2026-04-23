import { useReducer, useCallback } from 'react';

// ─── State ──────────────────────────────────────────────────────────────────────
export interface DialogState {
    uploadDialogOpen: boolean;
    linkDocOpen: boolean;
    editDialogOpen: boolean;
    deleteDialogOpen: boolean;
    rejectDialogOpen: boolean;
    rejectNote: string;
    activityLogOpen: boolean;
    agentPanelOpen: boolean;
}

// ─── Actions (discriminated union) ──────────────────────────────────────────────
type DialogAction =
    | { type: 'OPEN_UPLOAD' }
    | { type: 'CLOSE_UPLOAD' }
    | { type: 'OPEN_LINK_DOC' }
    | { type: 'CLOSE_LINK_DOC' }
    | { type: 'OPEN_EDIT' }
    | { type: 'CLOSE_EDIT' }
    | { type: 'SET_EDIT'; open: boolean }
    | { type: 'OPEN_DELETE' }
    | { type: 'CLOSE_DELETE' }
    | { type: 'SET_DELETE'; open: boolean }
    | { type: 'OPEN_REJECT' }
    | { type: 'CLOSE_REJECT' }
    | { type: 'SET_REJECT_NOTE'; note: string }
    | { type: 'OPEN_ACTIVITY_LOG' }
    | { type: 'CLOSE_ACTIVITY_LOG' }
    | { type: 'SET_ACTIVITY_LOG'; open: boolean }
    | { type: 'OPEN_AGENT_PANEL' }
    | { type: 'CLOSE_AGENT_PANEL' }
    | { type: 'SET_AGENT_PANEL'; open: boolean }
    | { type: 'SET_UPLOAD'; open: boolean }
    | { type: 'SET_LINK_DOC'; open: boolean }
    | { type: 'SET_REJECT'; open: boolean };

const initialState: DialogState = {
    uploadDialogOpen: false,
    linkDocOpen: false,
    editDialogOpen: false,
    deleteDialogOpen: false,
    rejectDialogOpen: false,
    rejectNote: '',
    activityLogOpen: false,
    agentPanelOpen: false,
};

function dialogReducer(state: DialogState, action: DialogAction): DialogState {
    switch (action.type) {
        case 'OPEN_UPLOAD':
            return { ...state, uploadDialogOpen: true };
        case 'CLOSE_UPLOAD':
            return { ...state, uploadDialogOpen: false };
        case 'SET_UPLOAD':
            return { ...state, uploadDialogOpen: action.open };
        case 'OPEN_LINK_DOC':
            return { ...state, linkDocOpen: true };
        case 'CLOSE_LINK_DOC':
            return { ...state, linkDocOpen: false };
        case 'SET_LINK_DOC':
            return { ...state, linkDocOpen: action.open };
        case 'OPEN_EDIT':
            return { ...state, editDialogOpen: true };
        case 'CLOSE_EDIT':
            return { ...state, editDialogOpen: false };
        case 'SET_EDIT':
            return { ...state, editDialogOpen: action.open };
        case 'OPEN_DELETE':
            return { ...state, deleteDialogOpen: true };
        case 'CLOSE_DELETE':
            return { ...state, deleteDialogOpen: false };
        case 'SET_DELETE':
            return { ...state, deleteDialogOpen: action.open };
        case 'OPEN_REJECT':
            return { ...state, rejectDialogOpen: true };
        case 'CLOSE_REJECT':
            // Reset rejectNote when closing reject dialog
            return { ...state, rejectDialogOpen: false, rejectNote: '' };
        case 'SET_REJECT':
            return action.open
                ? { ...state, rejectDialogOpen: true }
                : { ...state, rejectDialogOpen: false, rejectNote: '' };
        case 'SET_REJECT_NOTE':
            return { ...state, rejectNote: action.note };
        case 'OPEN_ACTIVITY_LOG':
            return { ...state, activityLogOpen: true };
        case 'CLOSE_ACTIVITY_LOG':
            return { ...state, activityLogOpen: false };
        case 'SET_ACTIVITY_LOG':
            return { ...state, activityLogOpen: action.open };
        case 'OPEN_AGENT_PANEL':
            return { ...state, agentPanelOpen: true };
        case 'CLOSE_AGENT_PANEL':
            return { ...state, agentPanelOpen: false };
        case 'SET_AGENT_PANEL':
            return { ...state, agentPanelOpen: action.open };
        default:
            return state;
    }
}

// ─── Return type ────────────────────────────────────────────────────────────────
export interface UseDialogStateReturn extends DialogState {
    openUpload: () => void;
    closeUpload: () => void;
    setUploadOpen: (open: boolean) => void;
    openLinkDoc: () => void;
    closeLinkDoc: () => void;
    setLinkDocOpen: (open: boolean) => void;
    openEdit: () => void;
    closeEdit: () => void;
    setEditOpen: (open: boolean) => void;
    openDelete: () => void;
    closeDelete: () => void;
    setDeleteOpen: (open: boolean) => void;
    openReject: () => void;
    closeReject: () => void;
    setRejectOpen: (open: boolean) => void;
    setRejectNote: (note: string) => void;
    openActivityLog: () => void;
    closeActivityLog: () => void;
    setActivityLogOpen: (open: boolean) => void;
    openAgentPanel: () => void;
    closeAgentPanel: () => void;
    setAgentPanelOpen: (open: boolean) => void;
}

// ─── Hook ───────────────────────────────────────────────────────────────────────
export function useDialogState(): UseDialogStateReturn {
    const [state, dispatch] = useReducer(dialogReducer, initialState);

    const openUpload = useCallback(() => dispatch({ type: 'OPEN_UPLOAD' }), []);
    const closeUpload = useCallback(
        () => dispatch({ type: 'CLOSE_UPLOAD' }),
        [],
    );
    const setUploadOpen = useCallback(
        (open: boolean) => dispatch({ type: 'SET_UPLOAD', open }),
        [],
    );

    const openLinkDoc = useCallback(
        () => dispatch({ type: 'OPEN_LINK_DOC' }),
        [],
    );
    const closeLinkDoc = useCallback(
        () => dispatch({ type: 'CLOSE_LINK_DOC' }),
        [],
    );
    const setLinkDocOpen = useCallback(
        (open: boolean) => dispatch({ type: 'SET_LINK_DOC', open }),
        [],
    );

    const openEdit = useCallback(() => dispatch({ type: 'OPEN_EDIT' }), []);
    const closeEdit = useCallback(() => dispatch({ type: 'CLOSE_EDIT' }), []);
    const setEditOpen = useCallback(
        (open: boolean) => dispatch({ type: 'SET_EDIT', open }),
        [],
    );

    const openDelete = useCallback(() => dispatch({ type: 'OPEN_DELETE' }), []);
    const closeDelete = useCallback(
        () => dispatch({ type: 'CLOSE_DELETE' }),
        [],
    );
    const setDeleteOpen = useCallback(
        (open: boolean) => dispatch({ type: 'SET_DELETE', open }),
        [],
    );

    const openReject = useCallback(() => dispatch({ type: 'OPEN_REJECT' }), []);
    const closeReject = useCallback(
        () => dispatch({ type: 'CLOSE_REJECT' }),
        [],
    );
    const setRejectOpen = useCallback(
        (open: boolean) => dispatch({ type: 'SET_REJECT', open }),
        [],
    );
    const setRejectNote = useCallback(
        (note: string) => dispatch({ type: 'SET_REJECT_NOTE', note }),
        [],
    );

    const openActivityLog = useCallback(
        () => dispatch({ type: 'OPEN_ACTIVITY_LOG' }),
        [],
    );
    const closeActivityLog = useCallback(
        () => dispatch({ type: 'CLOSE_ACTIVITY_LOG' }),
        [],
    );
    const setActivityLogOpen = useCallback(
        (open: boolean) => dispatch({ type: 'SET_ACTIVITY_LOG', open }),
        [],
    );

    const openAgentPanel = useCallback(
        () => dispatch({ type: 'OPEN_AGENT_PANEL' }),
        [],
    );
    const closeAgentPanel = useCallback(
        () => dispatch({ type: 'CLOSE_AGENT_PANEL' }),
        [],
    );
    const setAgentPanelOpen = useCallback(
        (open: boolean) => dispatch({ type: 'SET_AGENT_PANEL', open }),
        [],
    );

    return {
        ...state,
        openUpload,
        closeUpload,
        setUploadOpen,
        openLinkDoc,
        closeLinkDoc,
        setLinkDocOpen,
        openEdit,
        closeEdit,
        setEditOpen,
        openDelete,
        closeDelete,
        setDeleteOpen,
        openReject,
        closeReject,
        setRejectOpen,
        setRejectNote,
        openActivityLog,
        closeActivityLog,
        setActivityLogOpen,
        openAgentPanel,
        closeAgentPanel,
        setAgentPanelOpen,
    };
}
