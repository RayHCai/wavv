import { useReducer } from 'react';
import type { DataType, CustomField, Task } from '@/lib/api';

// ─── State ──────────────────────────────────────────────────────────────────

export interface FieldCreationState {
    isCreatingField: boolean;
    fieldName: string;
    fieldType: DataType;
    showRoleSelection: boolean;
    roleName: string;
    selectedApprovalRole: 'NONE' | 'PREPARER' | 'REVIEWER_1' | 'REVIEWER_2';
    allowMultiple: boolean;
    isSubmitting: boolean;
    fieldToDelete: CustomField | null;
    isDeletingField: boolean;
    templateTask: Task | null;
    templateName: string;
}

const initialState: FieldCreationState = {
    isCreatingField: false,
    fieldName: '',
    fieldType: 'STRING',
    showRoleSelection: false,
    roleName: '',
    selectedApprovalRole: 'NONE',
    allowMultiple: false,
    isSubmitting: false,
    fieldToDelete: null,
    isDeletingField: false,
    templateTask: null,
    templateName: '',
};

// ─── Actions (discriminated union) ──────────────────────────────────────────

export type FieldCreationAction =
    | { type: 'SET_IS_CREATING_FIELD'; payload: boolean }
    | { type: 'SET_FIELD_NAME'; payload: string }
    | { type: 'SET_FIELD_TYPE'; payload: DataType }
    | { type: 'SET_SHOW_ROLE_SELECTION'; payload: boolean }
    | { type: 'SET_ROLE_NAME'; payload: string }
    | {
          type: 'SET_SELECTED_APPROVAL_ROLE';
          payload: 'NONE' | 'PREPARER' | 'REVIEWER_1' | 'REVIEWER_2';
      }
    | { type: 'SET_ALLOW_MULTIPLE'; payload: boolean }
    | { type: 'SET_IS_SUBMITTING'; payload: boolean }
    | { type: 'SET_FIELD_TO_DELETE'; payload: CustomField | null }
    | { type: 'SET_IS_DELETING_FIELD'; payload: boolean }
    | { type: 'SET_TEMPLATE_TASK'; payload: Task | null }
    | { type: 'SET_TEMPLATE_NAME'; payload: string }
    | { type: 'RESET' }
    | { type: 'CANCEL_FIELD_CREATION' }
    | { type: 'CLEAR_TEMPLATE' };

// ─── Reducer ────────────────────────────────────────────────────────────────

function fieldCreationReducer(
    state: FieldCreationState,
    action: FieldCreationAction,
): FieldCreationState {
    switch (action.type) {
        case 'SET_IS_CREATING_FIELD':
            return { ...state, isCreatingField: action.payload };
        case 'SET_FIELD_NAME':
            return { ...state, fieldName: action.payload };
        case 'SET_FIELD_TYPE':
            return { ...state, fieldType: action.payload };
        case 'SET_SHOW_ROLE_SELECTION':
            return { ...state, showRoleSelection: action.payload };
        case 'SET_ROLE_NAME':
            return { ...state, roleName: action.payload };
        case 'SET_SELECTED_APPROVAL_ROLE':
            return { ...state, selectedApprovalRole: action.payload };
        case 'SET_ALLOW_MULTIPLE':
            return { ...state, allowMultiple: action.payload };
        case 'SET_IS_SUBMITTING':
            return { ...state, isSubmitting: action.payload };
        case 'SET_FIELD_TO_DELETE':
            return { ...state, fieldToDelete: action.payload };
        case 'SET_IS_DELETING_FIELD':
            return { ...state, isDeletingField: action.payload };
        case 'SET_TEMPLATE_TASK':
            return { ...state, templateTask: action.payload };
        case 'SET_TEMPLATE_NAME':
            return { ...state, templateName: action.payload };
        case 'RESET':
            return initialState;
        case 'CANCEL_FIELD_CREATION':
            return {
                ...state,
                fieldName: '',
                fieldType: 'STRING',
                roleName: '',
                selectedApprovalRole: 'NONE',
                showRoleSelection: false,
                allowMultiple: false,
                isCreatingField: false,
            };
        case 'CLEAR_TEMPLATE':
            return {
                ...state,
                templateTask: null,
                templateName: '',
            };
        default:
            return state;
    }
}

// ─── Hook ───────────────────────────────────────────────────────────────────

export function useFieldCreation() {
    const [state, dispatch] = useReducer(fieldCreationReducer, initialState);
    return { state, dispatch };
}
