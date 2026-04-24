/**
 * Human-readable display names for agent tools.
 *
 * Built-in tools are mapped here directly. MCP tools fall back to a
 * `displayName` provided by the backend, or auto-generate from the
 * snake_case tool name.
 */

/** Hard-coded map of built-in (agent-native) tool names → display labels. */
export const TOOL_DISPLAY_NAMES: Record<string, string> = {
    // Core execution tools
    bash: 'Bash',
    python3: 'Python',

    // File tools
    download_file: 'Download File',
    file_excel_read: 'Read Excel',
    file_excel_write: 'Write Excel',
    file_word_read: 'Read Word',
    file_word_write: 'Write Word',
    file_pdf_read: 'Read PDF',
    excel_inspect: 'Excel Inspect',
    excel_read_range: 'Excel Read Range',

    // Web tools
    web_search: 'Web Search',
    web_fetch: 'Web Fetch',
    site_traverse: 'Site Crawl',
    http_call: 'HTTP Request',

    // Internal / meta tools
    scratch_pad: 'Scratch Pad',
    search_conversation_history: 'Search History',
    request_human_input: 'Ask User',
    lookup_skill: 'Lookup Skill',
    upload_document: 'Upload Document',

    // Sub-agent tools
    spawn_sub_agent: 'Sub-Agent',
    spawn_sub_agents: 'Sub-Agents',
};

/**
 * Resolve a human-readable display name for a tool.
 *
 * Priority:
 * 1. Hard-coded map (built-in tools)
 * 2. Backend-provided `displayName` (MCP tools send this in the event)
 * 3. Auto-generated from snake_case (strip `mcp_` prefix, title-case words)
 */
export function getToolDisplayName(
    toolName: string,
    backendDisplayName?: string,
): string {
    // 1. Built-in lookup
    const mapped = TOOL_DISPLAY_NAMES[toolName];
    if (mapped) return mapped;

    // 2. Backend-provided display name
    if (backendDisplayName) return backendDisplayName;

    // 3. Auto-generate: strip mcp_ prefix, title-case
    let raw = toolName;
    if (raw.startsWith('mcp_')) raw = raw.slice(4);
    return raw
        .split('_')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
}
