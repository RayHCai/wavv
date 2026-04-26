import { useReducer, useCallback, useMemo } from 'react';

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

type DialogAction =
    | { type: 'SET'; key: keyof DialogState; value: boolean | string }
    | { type: 'CLOSE_REJECT' };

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
        case 'SET':
            return { ...state, [action.key]: action.value };
        case 'CLOSE_REJECT':
            return { ...state, rejectDialogOpen: false, rejectNote: '' };
        default:
            return state;
    }
}

// ─── Helper: builds open/close/set callbacks for a boolean dialog key ────────
function makeDialogActions(
    dispatch: React.Dispatch<DialogAction>,
    key: keyof DialogState,
) {
    return {
        open: () => dispatch({ type: 'SET', key, value: true }),
        close: () => dispatch({ type: 'SET', key, value: false }),
        set: (value: boolean) => dispatch({ type: 'SET', key, value }),
    };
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

    // dispatch from useReducer is referentially stable, so useMemo deps never change
    const upload = useMemo(
        () => makeDialogActions(dispatch, 'uploadDialogOpen'),
        [dispatch],
    );
    const linkDoc = useMemo(
        () => makeDialogActions(dispatch, 'linkDocOpen'),
        [dispatch],
    );
    const edit = useMemo(
        () => makeDialogActions(dispatch, 'editDialogOpen'),
        [dispatch],
    );
    const del = useMemo(
        () => makeDialogActions(dispatch, 'deleteDialogOpen'),
        [dispatch],
    );
    const activityLog = useMemo(
        () => makeDialogActions(dispatch, 'activityLogOpen'),
        [dispatch],
    );
    const agentPanel = useMemo(
        () => makeDialogActions(dispatch, 'agentPanelOpen'),
        [dispatch],
    );

    // Reject has special close behavior: resets rejectNote
    const openReject = useCallback(
        () => dispatch({ type: 'SET', key: 'rejectDialogOpen', value: true }),
        [],
    );
    const closeReject = useCallback(
        () => dispatch({ type: 'CLOSE_REJECT' }),
        [],
    );
    const setRejectOpen = useCallback(
        (open: boolean) =>
            open
                ? dispatch({
                      type: 'SET',
                      key: 'rejectDialogOpen',
                      value: true,
                  })
                : dispatch({ type: 'CLOSE_REJECT' }),
        [],
    );
    const setRejectNote = useCallback(
        (note: string) =>
            dispatch({ type: 'SET', key: 'rejectNote', value: note }),
        [],
    );

    return {
        ...state,
        openUpload: upload.open,
        closeUpload: upload.close,
        setUploadOpen: upload.set,
        openLinkDoc: linkDoc.open,
        closeLinkDoc: linkDoc.close,
        setLinkDocOpen: linkDoc.set,
        openEdit: edit.open,
        closeEdit: edit.close,
        setEditOpen: edit.set,
        openDelete: del.open,
        closeDelete: del.close,
        setDeleteOpen: del.set,
        openReject,
        closeReject,
        setRejectOpen,
        setRejectNote,
        openActivityLog: activityLog.open,
        closeActivityLog: activityLog.close,
        setActivityLogOpen: activityLog.set,
        openAgentPanel: agentPanel.open,
        closeAgentPanel: agentPanel.close,
        setAgentPanelOpen: agentPanel.set,
    };
}
