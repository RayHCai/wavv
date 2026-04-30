/** Zoom constraints for the document viewer panel */
export const ZOOM = {
    MIN: 0.25,
    MAX: 5,
    STEPS: [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 5],
} as const;

/** File extension groups */
export const SPREADSHEET_EXTENSIONS = ['.xlsx', '.xls', '.csv'] as const;
export const OFFICE_EXTENSIONS = ['.docx', '.doc', '.pptx', '.ppt'] as const;
